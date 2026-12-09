import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito } from '../../http/erros.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida, linhaDeMovimentacao, lancarNoContexto, ajustes } from '../comercial/service.js';
import { registrarHistorico } from '../comercial/repository.js';
import { criarNoContexto } from '../agenda/service.js';
import { listarPedidos } from '../oficial/service.js';
import { listar as listarImportacoes } from '../importacao/service.js';
import { lerPorRegras, clienteDe, resumir } from './leitor-regras.js';
import { provedorComercial } from './provedor.js';
import * as midia from '../midia/service.js';

// Registro e Aprovações.
//
// O Registro é o texto livre do dia ("visitei o Ademir, vendi 300 sc FS695,
// amanhã ligar para o Pereira"). Quem lê — regras ou IA — devolve propostas;
// nada é lançado sem alguém aprovar. Aprovar aceita correção dos dados lidos.

const TIPOS = ['venda', 'gd', 'tarefa', 'visita', 'perdido'];
const ehGestor = (ctx) => !ctx.usuario || ctx.papel === 'gestor';

export function estado() {
  const p = provedorComercial();
  return { ligado: p.ligado, provedor: p.nome ?? null, motivo: p.motivo ?? null, leitor: p.ligado ? 'ia' : 'regras' };
}

async function contextoDeLeitura(cx) {
  const { rows: clientes } = await cx.query(`
    select p.id, p.nome, coalesce(array_agg(a.apelido) filter (where a.apelido is not null), '{}') apelidos
      from produtor p left join produtor_apelido a on a.produtor_id = p.id
     group by p.id, p.nome`);
  const { rows: cs } = await cx.query(`
    select nome from produto where categoria = 'semente' and ativo
    union select distinct cultivar from negocio where cultivar is not null
    union select distinct cultivar from movimentacao`);
  return { clientes, cultivares: cs.map((c) => c.nome).filter(Boolean) };
}

/** Converte a saída do provedor para o mesmo formato do leitor por regras. */
function daIA(acoes, { clientes }) {
  return acoes.filter((a) => TIPOS.includes(a.tipo)).map((a) => {
    const cli = a.cliente ? clienteDe(a.cliente, clientes) : null;
    const base = { produtorId: cli?.id ?? null, produtor: cli?.nome ?? null, clienteCitado: a.cliente ?? null };
    const dados = a.tipo === 'venda' || a.tipo === 'gd' ? { ...base, cultivar: a.cultivar?.toUpperCase() ?? null, sacas: a.sacas ?? null, data: a.data ?? null }
      : a.tipo === 'tarefa' ? { ...base, titulo: (a.titulo || a.trecho).slice(0, 200), tipo: a.tipoTarefa ?? 'tarefa', venceEm: a.data ?? null, prioridade: 'importante' }
        : a.tipo === 'perdido' ? { ...base, motivo: (a.motivo || a.trecho).slice(0, 300) }
          : { ...base, observacao: a.trecho.slice(0, 500) };
    const p = { tipo: a.tipo, trecho: a.trecho, dados, confianca: Math.max(0, Math.min(1, Number(a.confianca) || 0)) };
    return { ...p, resumo: resumir(p) };
  });
}

const fmtProposta = (p) => ({
  id: p.id, registroId: p.registro_id, safra: p.safra, tipo: p.tipo, dados: p.dados, resumo: p.resumo, trecho: p.trecho,
  confianca: p.confianca === null ? null : Number(p.confianca), leitor: p.leitor, status: p.status, motivo: p.motivo,
  resultado: p.resultado, criadoEm: p.criado_em, decididoEm: p.decidido_em, por: p.por ?? null,
});

/** Lê o texto e devolve { propostas, leitor, aviso }. */
async function lerTexto(cx, texto) {
  const p = provedorComercial();
  const leitura = await contextoDeLeitura(cx);
  let propostas, leitor = 'regras', aviso = null;
  if (p.ligado && p.ler) {
    try {
      propostas = daIA(await p.ler(texto, { cultivares: leitura.cultivares }), leitura);
      leitor = 'ia';
    } catch (e) {
      aviso = `IA indisponível (${String(e.message).slice(0, 120)}): lido por regras`;
    }
  }
  propostas ??= lerPorRegras(texto, leitura);
  if (!propostas.length) aviso ??= 'nada reconhecido: escreva quem, o quê e quanto (ex.: "vendi 300 sc FS695 ao Ademir")';
  return { propostas, leitor, aviso };
}

async function gravarPropostas(cx, registroId, safra, propostas, leitor) {
  const salvas = [];
  for (const x of propostas) {
    const { rows } = await cx.query(`
      insert into proposta (tenant_id, registro_id, safra, tipo, dados, resumo, trecho, confianca, leitor, criado_por)
      values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, app.usuario_atual()) returning *`,
    [registroId, safra, x.tipo, x.dados, x.resumo, x.trecho ?? null, x.confianca ?? null, leitor]);
    salvas.push(fmtProposta(rows[0]));
  }
  return salvas;
}

const fmtRegistro = (r) => ({ id: r.id, texto: r.texto, leitor: r.leitor, aviso: r.aviso, origem: r.origem, situacao: r.situacao, midiaId: r.midia_id, arquivo: r.arquivo, criadoEm: r.criado_em });

async function registrarNoContexto(cx, { texto, safra, origem = 'texto', midiaId = null, arquivo = null, avisoExtra = null }) {
  const { propostas, leitor, aviso } = await lerTexto(cx, texto);
  const av = [avisoExtra, aviso].filter(Boolean).join(' · ') || null;
  const { rows: [r] } = await cx.query(`
    insert into registro (tenant_id, safra, texto, leitor, aviso, origem, midia_id, arquivo, criado_por)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, app.usuario_atual()) returning *`,
  [safra, texto, leitor, av, origem, midiaId, arquivo]);
  return { registro: fmtRegistro(r), propostas: await gravarPropostas(cx, r.id, safra, propostas, leitor) };
}

/** Lê o texto, grava o registro e as propostas pendentes. */
export async function registrar(ctx, corpo = {}) {
  const texto = textoObrigatorio(corpo.texto, 'texto', 8000);
  const safra = safraValida(corpo.safra);
  return comContexto(ctx, (cx) => registrarNoContexto(cx, { texto, safra }));
}

/**
 * Nota de voz. Com IA ligada, transcreve e propõe na hora. Sem IA, o áudio
 * fica guardado aguardando transcrição — nada se perde, e a pessoa pode
 * transcrever à mão.
 */
export async function registrarAudio(ctx, bytes, { mime, safra } = {}) {
  const s = safraValida(safra);
  if (!bytes?.length) throw new ErroDeUso('áudio vazio', 'audio');
  if (!String(mime ?? '').startsWith('audio/')) throw new ErroDeUso('mande um arquivo de áudio', 'mime');
  let midiaId = null, semArmazem = null;
  try { midiaId = (await midia.guardarDaSessao(ctx, { mime, bytes })).id; } catch (e) { if (e.status === 400) throw e; semArmazem = 'o áudio não pôde ser guardado'; }
  const p = provedorComercial();
  let texto = null, falhaIA = null;
  if (p.ligado && p.transcrever) {
    try { texto = (await p.transcrever(bytes, mime))?.trim() || null; } catch (e) { falhaIA = String(e.message).slice(0, 120); }
  }
  if (texto) return comContexto(ctx, (cx) => registrarNoContexto(cx, { texto, safra: s, origem: 'audio', midiaId, avisoExtra: semArmazem }));
  if (!midiaId) {
    const e = new ErroDeUso(`${semArmazem}${falhaIA ? ` e a transcrição falhou (${falhaIA})` : ' e a IA está desligada'}: escreva o registro em texto`);
    e.status = 503;
    throw e;
  }
  return comContexto(ctx, async (cx) => {
    const { rows: [r] } = await cx.query(`
      insert into registro (tenant_id, safra, texto, leitor, aviso, origem, midia_id, situacao, criado_por)
      values (app.tenant_atual(), $1, null, 'nenhum', $2, 'audio', $3, 'aguardando_transcricao', app.usuario_atual()) returning *`,
    [s, falhaIA ? `transcrição falhou (${falhaIA}): aguardando` : 'IA desligada: áudio guardado, aguardando transcrição', midiaId]);
    return { registro: fmtRegistro(r), propostas: [] };
  });
}

/** Transcrição à mão de um áudio pendente: vira texto e é lido como qualquer registro. */
export function transcreverAMao(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const texto = textoObrigatorio(corpo.texto, 'texto', 8000);
  return comContexto(ctx, async (cx) => {
    const { rows: [r] } = await cx.query('select * from registro where id = $1 for update', [id]);
    if (!r || (!ehGestor(ctx) && r.criado_por !== ctx.usuario)) throw new NaoEncontrado('registro');
    if (r.situacao !== 'aguardando_transcricao') throw new Conflito('registro já lido');
    const { propostas, leitor, aviso } = await lerTexto(cx, texto);
    const { rows: [n] } = await cx.query(`update registro set texto = $2, leitor = $3, aviso = $4, situacao = 'lido' where id = $1 returning *`, [id, texto, leitor, aviso]);
    return { registro: fmtRegistro(n), propostas: await gravarPropostas(cx, id, r.safra, propostas, leitor) };
  });
}

/** Com a IA ligada, transcreve os áudios que ficaram esperando. */
export async function lerPendentes(ctx) {
  const p = provedorComercial();
  if (!p.ligado || !p.transcrever) throw new Conflito(`IA desligada: ${p.motivo ?? 'sem transcrição'}`);
  const pend = await comContexto(ctx, async (cx) => (await cx.query(`
    select id, midia_id from registro where situacao = 'aguardando_transcricao' and ($1::uuid is null or criado_por = $1) order by criado_em limit 50`,
  [ehGestor(ctx) ? null : ctx.usuario])).rows);
  const feitos = [], falhas = [];
  for (const r of pend) {
    try {
      const m = await midia.baixar(ctx, r.midia_id);
      const texto = (await p.transcrever(m.bytes, m.mime))?.trim();
      if (!texto) throw new Error('transcrição vazia');
      feitos.push(await transcreverAMao(ctx, r.id, { texto }));
    } catch (e) { falhas.push({ id: r.id, erro: String(e.message).slice(0, 160) }); }
  }
  return { lidos: feitos.length, falhas, pendentes: pend.length };
}

/**
 * Arquivo de transcrição (exportado do Plaud ou outro gravador): .txt, .md,
 * .srt ou .vtt. Tira numeração, marcas de tempo e rótulo de quem fala, e lê.
 */
export function limparTranscricao(bruto) {
  return String(bruto ?? '').replace(/\r/g, '')
    .split('\n')
    .filter((l) => !/^\s*\d+\s*$/.test(l) && !/^WEBVTT/.test(l) && !/-->/.test(l))
    .map((l) => l.replace(/^\s*\[?\d{1,2}:\d{2}(:\d{2})?([.,]\d+)?\]?\s*/, '').replace(/^\s*(Speaker|Falante|Locutor|Orador)\s*\d*\s*:\s*/i, '').replace(/^#+\s*/, '').trim())
    .filter(Boolean)
    .join('\n');
}

export async function registrarArquivo(ctx, buf, { safra, nome } = {}) {
  const s = safraValida(safra);
  const texto = limparTranscricao(Buffer.isBuffer(buf) ? buf.toString('utf8') : buf).slice(0, 8000);
  if (!texto) throw new ErroDeUso('arquivo sem texto', 'arquivo');
  return comContexto(ctx, (cx) => registrarNoContexto(cx, { texto, safra: s, origem: 'arquivo', arquivo: nome ? String(nome).slice(0, 120) : null }));
}

export function listarRegistros(ctx, { safra } = {}) {
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`
      select r.*, u.nome por from registro r left join usuario u on u.id = r.criado_por
       where ($1::text is null or r.safra = $1) and ($2::uuid is null or r.criado_por = $2)
       order by r.criado_em desc limit 30`, [safra ?? null, ehGestor(ctx) ? null : ctx.usuario]);
    const ids = rows.map((r) => r.id);
    const { rows: ps } = ids.length ? await cx.query('select * from proposta where registro_id = any($1) order by criado_em', [ids]) : { rows: [] };
    return rows.map((r) => ({
      ...fmtRegistro(r), por: r.por,
      propostas: ps.filter((p) => p.registro_id === r.id).map(fmtProposta),
    }));
  });
}

export function listarPropostas(ctx, { status = 'pendente', safra } = {}) {
  const st = umDe(status, ['pendente', 'aprovada', 'rejeitada', 'todas'], 'status');
  return comContexto(ctx, async (cx) => (await cx.query(`
    select p.*, u.nome por from proposta p left join usuario u on u.id = p.criado_por
     where ($1 = 'todas' or p.status = $1) and ($2::text is null or p.safra = $2) and ($3::uuid is null or p.criado_por = $3)
     order by p.criado_em desc limit 200`, [st, safra ?? null, ehGestor(ctx) ? null : ctx.usuario])).rows.map(fmtProposta));
}

async function pendente(cx, ctx, id) {
  uuidValido(id, 'id');
  const { rows: [p] } = await cx.query('select * from proposta where id = $1 for update', [id]);
  if (!p || (!ehGestor(ctx) && p.criado_por !== ctx.usuario)) throw new NaoEncontrado('proposta');
  if (p.status !== 'pendente') throw new Conflito(`proposta já ${p.status}`, fmtProposta(p));
  return p;
}

async function aplicar(cx, ctx, p, d) {
  const exigeCliente = () => { if (!d.produtorId) throw new ErroDeUso('escolha o cliente', 'produtorId'); return uuidValido(d.produtorId, 'produtorId'); };
  if (p.tipo === 'venda' || p.tipo === 'gd') {
    const m = linhaDeMovimentacao({
      tipo: p.tipo, produtorId: exigeCliente(), safra: p.safra, cultivar: d.cultivar, sacas: d.sacas, data: d.data ?? null,
      precoSc: d.precoSc ?? null, canalId: d.canalId || null, negocioId: d.negocioId || null, confirmarDuplicada: d.confirmarDuplicada,
      observacao: p.trecho ? `Registro: ${p.trecho}`.slice(0, 500) : null, clienteId: `proposta:${p.id}`,
    });
    const r = await lancarNoContexto(cx, m, []);
    return { movimentacao: r.movimentacao.codigo, movimentacaoId: r.movimentacao.id, sugestoes: r.sugestoes?.length ?? 0 };
  }
  if (p.tipo === 'tarefa') {
    const venceEm = d.venceEm || null;
    if (venceEm && !/^\d{4}-\d{2}-\d{2}$/.test(venceEm)) throw new ErroDeUso('data inválida', 'venceEm');
    const c = {
      titulo: textoObrigatorio(d.titulo, 'titulo', 200), tipo: umDe(d.tipo, ['tarefa', 'visita', 'ligacao', 'reuniao'], 'tipo', 'tarefa'),
      prioridade: umDe(d.prioridade, ['urgente', 'importante', 'circunstancial'], 'prioridade', 'importante'),
      produtor_id: d.produtorId ? uuidValido(d.produtorId, 'produtorId') : null, vence_em: venceEm, status: venceEm ? 'agendado' : 'a_fazer',
    };
    const r = await criarNoContexto(cx, ctx, c, { origem: 'ia', clienteId: `proposta:${p.id}` });
    return { tarefa: r.tarefa.codigo, tarefaId: r.tarefa.id };
  }
  if (p.tipo === 'visita') {
    const { rows } = await cx.query('insert into visita (tenant_id, produtor_id, usuario_id, observacao) values (app.tenant_atual(), $1, $2, $3) returning id',
      [exigeCliente(), ctx.usuario ?? null, String(d.observacao ?? p.trecho ?? '').slice(0, 500) || null]);
    return { visitaId: rows[0].id };
  }
  // perdido
  const motivo = textoObrigatorio(d.motivo, 'motivo', 300);
  let negocioId = d.negocioId ? uuidValido(d.negocioId, 'negocioId') : null;
  if (!negocioId) {
    const { rows } = await cx.query(`select n.id, n.codigo from negocio n join estagio_negocio e on e.codigo = n.estagio
                                     where n.produtor_id = $1 and n.safra = $2 and e.aberto`, [exigeCliente(), p.safra]);
    if (!rows.length) throw new ErroDeUso('o cliente não tem negócio aberto nesta safra', 'negocioId');
    if (rows.length > 1) throw new ErroDeUso(`escolha o negócio: ${rows.map((x) => x.codigo).join(', ')}`, 'negocioId');
    negocioId = rows[0].id;
  }
  const { rows: [n] } = await cx.query('select n.estagio, n.codigo, e.aberto from negocio n join estagio_negocio e on e.codigo = n.estagio where n.id = $1', [negocioId]);
  if (!n) throw new NaoEncontrado('negócio');
  if (!n.aberto) throw new Conflito(`negócio ${n.codigo} já está ${n.estagio}`);
  await cx.query(`update negocio set estagio = 'perdido', motivo = $2 where id = $1`, [negocioId, motivo]);
  await registrarHistorico(cx, negocioId, { campo: 'estagio', de: n.estagio, para: 'perdido', origem: 'registro', observacao: motivo });
  return { negocio: n.codigo, negocioId };
}

/** Aprova, com os dados corrigidos se vierem. Se aplicar falha, fica pendente. */
export function aprovar(ctx, id, corpo = {}) {
  return comContexto(ctx, async (cx) => {
    const p = await pendente(cx, ctx, id);
    const d = { ...p.dados, ...(corpo.dados && typeof corpo.dados === 'object' ? corpo.dados : {}) };
    if (d.produtorId && d.produtorId !== p.dados.produtorId) {
      const { rows } = await cx.query('select nome from produtor where id = $1', [uuidValido(d.produtorId, 'produtorId')]);
      d.produtor = rows[0]?.nome ?? null;
    }
    const resultado = await aplicar(cx, ctx, p, d);
    const { rows } = await cx.query(`
      update proposta set status = 'aprovada', dados = $2, resumo = $3, resultado = $4, decidido_por = app.usuario_atual(), decidido_em = now()
       where id = $1 returning *`, [id, d, resumir({ tipo: p.tipo, dados: d }), resultado]);
    return fmtProposta(rows[0]);
  });
}

export function rejeitar(ctx, id, corpo = {}) {
  return comContexto(ctx, async (cx) => {
    await pendente(cx, ctx, id);
    const { rows } = await cx.query(`
      update proposta set status = 'rejeitada', motivo = $2, decidido_por = app.usuario_atual(), decidido_em = now() where id = $1 returning *`,
    [id, corpo.motivo ? String(corpo.motivo).slice(0, 300) : null]);
    return fmtProposta(rows[0]);
  });
}

/** A fila de tudo que espera alguém dizer sim: propostas, importações, conciliações, ajustes. */
export async function aprovacoes(ctx, { safra } = {}) {
  const s = safraValida(safra);
  const [propostas, imps, semCliente, aj] = await Promise.all([
    listarPropostas(ctx, { status: 'pendente', safra: s }),
    ehGestor(ctx) ? listarImportacoes(ctx) : [],
    ehGestor(ctx) ? listarPedidos(ctx, { safra: s, semCliente: true }) : [],
    ajustes(ctx, { safra: s }),
  ]);
  const importacoes = imps.filter((i) => i.estado === 'previa');
  return {
    safra: s, ia: estado(), propostas, importacoes,
    pedidosSemCliente: semCliente.length, ajustes: aj.quantos,
    total: propostas.length + importacoes.length + semCliente.length + aj.quantos,
  };
}
