import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito, soGestor } from '../../http/erros.js';
import { textoObrigatorio, umDe, uuidValido, areaValida } from '../cadastro/validar.js';
import { safraValida, linhaDeMovimentacao, lancarNoContexto } from '../comercial/service.js';
import { proximoNumero } from '../comercial/repository.js';
import { TIPOS } from '../importacao/service.js';
import * as imp from '../importacao/repository.js';
import { numero, texto } from '../importacao/planilha.js';

// Geração de Demanda e pós-venda. GD é visão dos lançamentos: classifica o que
// já foi vendido/bonificado e acompanha as áreas demonstrativas. Nada daqui
// cria venda nem soma volume de novo — exceto a solução de RNC, que é uma
// bonificação lançada no livro como qualquer outra.

export const STATUS_GD = ['identificada', 'planejada', 'acesso_necessario', 'em_abordagem', 'em_negociacao', 'confirmada',
  'pedido_lancado', 'entregue', 'plantada', 'em_acompanhamento', 'colhida', 'avaliada', 'concluida',
  'cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada', 'pendente_informacao'];
const NO_CAMPO = new Set(['plantada', 'em_acompanhamento', 'colhida', 'avaliada', 'concluida']);
const FORA = new Set(['cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada']);
const CONFIRMADAS = new Set(['confirmada', 'pedido_lancado', 'entregue', ...NO_CAMPO]);
const NEGOCIACAO = new Set(['em_abordagem', 'em_negociacao']);
const corDoStatus = (s) => (CONFIRMADAS.has(s) ? 'confirmada' : NEGOCIACAO.has(s) ? 'negociacao' : FORA.has(s) ? 'fora' : 'planejada');
const n = (v) => (v === null || v === undefined ? null : Number(v));
const r2 = (v) => Math.round(v * 100) / 100;
const safraAnterior = (s) => `${String(Number(s.slice(0, 2)) - 1).padStart(2, '0')}/${s.slice(0, 2)}`;

/* ----------------------------------------------------------- classificação */

async function dadosGd(cx, s) {
  const { rows: grupos } = await cx.query(`
    select m.produtor_id, p.nome as produtor, upper(m.cultivar) as cultivar,
           sum(m.sacas) as total, sum(m.sacas) filter (where m.tipo = 'gd') as marcada,
           sum(m.sacas) filter (where m.tipo = 'bonificacao') as bonificado,
           min(m.canal_id::text) as canal_id
      from movimentacao m join produtor p on p.id = m.produtor_id
     where m.safra = $1 and m.cancelada_em is null and m.tipo in ('venda', 'gd', 'bonificacao')
       and coalesce(m.motivo_bonif, '') <> 'RNC' and m.origem_volume <> 'estoque_canal'
     group by 1, 2, 3`, [s]);
  const { rows: areas } = await cx.query(`
    select a.*, p.nome as produtor, c.nome as canal from gd_area a join produtor p on p.id = a.produtor_id
      left join parceiro c on c.id = a.canal_id where a.safra = $1 order by p.nome, a.cultivar`, [s]);
  const { rows: decisoes } = await cx.query('select * from gd_decisao where safra = $1', [s]);
  const { rows: cortes } = await cx.query('select cultivar, sacas from gd_corte where safra = $1', [s]);
  const { rows: [{ v: corte }] } = await cx.query(`select app.regra($1, 'gd_corte_sc') as v`, [s]);
  return { grupos, areas, decisoes, cortes: new Map(cortes.map((c) => [c.cultivar, Number(c.sacas)])), corte: Number(corte ?? 100) };
}

/** A classe de cada cliente + híbrido: corte, planejada, marcada, confirmada em campo, pendente ou fora. */
export function classificar({ grupos, areas, decisoes, cortes, corte }) {
  const chave = (p, c) => `${p}:${c}`;
  const areasDe = new Map();
  for (const a of areas) {
    if (FORA.has(a.status)) continue;
    const k = chave(a.produtor_id, a.cultivar);
    if (!areasDe.has(k)) areasDe.set(k, []);
    areasDe.get(k).push(a);
  }
  const dec = new Map(decisoes.map((d) => [chave(d.produtor_id, d.cultivar), d]));
  return grupos.map((g) => {
    const k = chave(g.produtor_id, g.cultivar);
    const total = Number(g.total);
    const lim = cortes.get(g.cultivar) ?? corte;
    const as = areasDe.get(k) ?? [];
    const d = dec.get(k);
    let classe;
    if (d?.decisao === 'nao_e_gd') classe = 'nao_e_gd';
    else if (as.some((a) => NO_CAMPO.has(a.status))) classe = 'confirmada_campo';
    else if (as.length) classe = 'planejada';
    else if (d?.decisao === 'e_gd' || Number(g.marcada ?? 0) > 0) classe = 'marcada';
    else if (total <= lim) classe = 'corte';
    else classe = 'pendente';
    return {
      produtorId: g.produtor_id, produtor: g.produtor, cultivar: g.cultivar, total, bonificado: n(g.bonificado) ?? 0, corte: lim,
      classe, ehGd: !['nao_e_gd', 'pendente'].includes(classe), decisao: d ? { decisao: d.decisao, motivo: d.motivo, em: d.em } : null,
      areas: as.map((a) => a.id),
    };
  });
}

const ROTULO_CLASSE = { corte: 'Pelo corte', planejada: 'Planejada (ficha de área)', marcada: 'Marcada', confirmada_campo: 'Confirmada em campo', pendente: 'Pendente', nao_e_gd: 'Não é GD' };

export function visao(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const dados = await dadosGd(cx, s);
    const linhas = classificar(dados);
    const soma = (f) => r2(linhas.filter(f).reduce((t, l) => t + l.total, 0));
    return {
      safra: s, corte: dados.corte,
      totais: {
        realizado: soma((l) => l.ehGd), pendente: soma((l) => l.classe === 'pendente'),
        porClasse: Object.fromEntries(Object.keys(ROTULO_CLASSE).map((c) => [c, soma((l) => l.classe === c)])),
      },
      linhas: linhas.map((l) => ({ ...l, classeNome: ROTULO_CLASSE[l.classe] })),
      nota: `GD automática: vendas + GD + bonificação ativas, sem RNC, até ${dados.corte} sc por cliente + safra + híbrido. Acima disso, só com área demonstrativa; senão fica pendente.`,
    };
  });
}

export function decidir(ctx, corpo = {}) {
  const s = safraValida(corpo.safra);
  const produtorId = uuidValido(corpo.produtorId, 'produtorId');
  const cultivar = textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase();
  const decisao = umDe(corpo.decisao, ['e_gd', 'nao_e_gd', 'desfazer'], 'decisao');
  const motivo = corpo.motivo ? textoObrigatorio(corpo.motivo, 'motivo', 300) : null;
  return comContexto(ctx, async (cx) => {
    if (decisao === 'desfazer') {
      await cx.query('delete from gd_decisao where produtor_id = $1 and safra = $2 and cultivar = $3', [produtorId, s, cultivar]);
    } else {
      await cx.query(`insert into gd_decisao (tenant_id, produtor_id, safra, cultivar, decisao, motivo, por_usuario)
                      values (app.tenant_atual(), $1, $2, $3, $4, $5, app.usuario_atual())
                      on conflict (tenant_id, produtor_id, safra, cultivar) do update set decisao = excluded.decisao, motivo = excluded.motivo,
                        por_usuario = excluded.por_usuario, em = now()`, [produtorId, s, cultivar, decisao, motivo]);
    }
    return { ok: true };
  });
}

export function mudarCorte(ctx, corpo = {}) {
  soGestor(ctx, 'só o gestor muda o corte da GD');
  const s = safraValida(corpo.safra);
  const cultivar = textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase();
  const sacas = corpo.sacas === null ? null : Number(corpo.sacas);
  if (sacas !== null && (!Number.isFinite(sacas) || sacas < 0)) throw new ErroDeUso('sacas inválido', 'sacas');
  return comContexto(ctx, async (cx) => {
    if (sacas === null) await cx.query('delete from gd_corte where safra = $1 and cultivar = $2', [s, cultivar]);
    else await cx.query(`insert into gd_corte (tenant_id, safra, cultivar, sacas) values (app.tenant_atual(), $1, $2, $3)
                         on conflict (tenant_id, safra, cultivar) do update set sacas = excluded.sacas`, [s, cultivar, sacas]);
    return { ok: true };
  });
}

/* --------------------------------------------------------------------- áreas */

const CAMPOS_AREA = {
  fazenda: (v) => (v ? textoObrigatorio(v, 'fazenda', 120) : null), talhao: (v) => (v ? textoObrigatorio(v, 'talhao', 60) : null),
  ciclo: (v) => umDe(v, ['safra', 'safrinha'], 'ciclo', 'safra'), volumeSc: (v) => areaOuZero(v, 'volumeSc'), areaHa: (v) => areaOuZero(v, 'areaHa'),
  canalId: (v) => (v ? uuidValido(v, 'canalId') : null), campanha: (v) => (v ? textoObrigatorio(v, 'campanha', 80) : null),
  modalidade: (v) => umDe(v, ['comercial', 'subsidiada', 'bonificada'], 'modalidade', 'comercial'),
  concorrente: (v) => (v ? textoObrigatorio(v, 'concorrente', 80) : null), objetivo: (v) => (v ? textoObrigatorio(v, 'objetivo', 300) : null),
  status: (v) => umDe(v, STATUS_GD, 'status', 'planejada'), plantio: (v) => (v ? dataOk(v, 'plantio') : null),
  natureza: (v) => umDe(v, ['planejamento', 'realizado'], 'natureza', 'planejamento'), observacao: (v) => (v ? textoObrigatorio(v, 'observacao', 500) : null),
};
const COLUNA = { volumeSc: 'volume_sc', areaHa: 'area_ha', canalId: 'canal_id' };
function areaOuZero(v, campo) {
  if (v === undefined || v === null || v === '') return null;
  const x = Number(v);
  if (!Number.isFinite(x) || x < 0) throw new ErroDeUso(`${campo} inválido`, campo);
  return x;
}
function dataOk(v, campo) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ErroDeUso(`${campo} deve ser AAAA-MM-DD`, campo);
  return String(v);
}

function formatarArea(a) {
  return {
    id: a.id, produtorId: a.produtor_id, produtor: a.produtor, safra: a.safra, cultivar: a.cultivar, fazenda: a.fazenda, talhao: a.talhao,
    ciclo: a.ciclo, volumeSc: n(a.volume_sc), areaHa: n(a.area_ha), canalId: a.canal_id, canal: a.canal, campanha: a.campanha,
    modalidade: a.modalidade, concorrente: a.concorrente, objetivo: a.objetivo, status: a.status, cor: corDoStatus(a.status), plantio: a.plantio,
    natureza: a.natureza, observacao: a.observacao, versao: a.versao, atualizadoEm: a.atualizado_em,
  };
}

export function listarAreas(ctx, { safra, produtorId } = {}) {
  const s = safraValida(safra);
  if (produtorId) uuidValido(produtorId, 'produtorId');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`
      select a.*, p.nome as produtor, c.nome as canal from gd_area a join produtor p on p.id = a.produtor_id
        left join parceiro c on c.id = a.canal_id where a.safra = $1 and ($2::uuid is null or a.produtor_id = $2) order by p.nome, a.cultivar`, [s, produtorId ?? null]);
    return rows.map(formatarArea);
  });
}

export function criarArea(ctx, corpo = {}) {
  const s = safraValida(corpo.safra);
  const produtorId = uuidValido(corpo.produtorId, 'produtorId');
  const cultivar = textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase();
  const v = Object.fromEntries(Object.entries(CAMPOS_AREA).map(([k, f]) => [k, f(corpo[k])]));
  return comContexto(ctx, async (cx) => {
    const { rows: ok } = await cx.query('select 1 from produtor_vinculo where produtor_id = $1', [produtorId]);
    if (!ok.length) throw new ErroDeUso('produtor não está na carteira desta empresa', 'produtorId');
    const { rows } = await cx.query(`
      insert into gd_area (tenant_id, produtor_id, safra, cultivar, fazenda, talhao, ciclo, volume_sc, area_ha, canal_id, campanha,
                           modalidade, concorrente, objetivo, status, plantio, natureza, observacao)
      values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) returning id`,
    [produtorId, s, cultivar, v.fazenda, v.talhao, v.ciclo, v.volumeSc, v.areaHa, v.canalId, v.campanha, v.modalidade, v.concorrente,
      v.objetivo, v.status, v.plantio, v.natureza, v.observacao]);
    await cx.query(`insert into gd_area_historico (tenant_id, area_id, campo, para, por_usuario) values (app.tenant_atual(), $1, 'status', $2, app.usuario_atual())`, [rows[0].id, v.status]);
    return { id: rows[0].id };
  });
}

/** Mudança com versão: quem grava manda a versão que leu, e a mudança atrasada vira conflito. */
export function atualizarArea(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const mudancas = Object.entries(CAMPOS_AREA).filter(([k]) => Object.hasOwn(corpo, k)).map(([k, f]) => [k, f(corpo[k])]);
  if (!mudancas.length) throw new ErroDeUso('nada para mudar');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select * from gd_area where id = $1 for update', [id]);
    const a = rows[0];
    if (!a) throw new NaoEncontrado('área de GD');
    if (corpo.versao !== undefined && Number(corpo.versao) !== a.versao) throw new Conflito('a área mudou desde que você abriu', formatarArea(a));
    for (const [k, v] of mudancas) {
      const col = COLUNA[k] ?? k;
      const antes = a[col] === null || a[col] === undefined ? null : String(a[col]);
      const depois = v === null ? null : String(v);
      if (antes === depois || (antes !== null && depois !== null && Number(antes) === Number(depois) && !Number.isNaN(Number(antes)))) continue;
      await cx.query(`update gd_area set ${col} = $2 where id = $1`, [id, v]);
      await cx.query(`insert into gd_area_historico (tenant_id, area_id, campo, de, para, por_usuario) values (app.tenant_atual(), $1, $2, $3, $4, app.usuario_atual())`, [id, k, antes, depois]);
    }
    await cx.query('update gd_area set versao = versao + 1, atualizado_em = now() where id = $1', [id]);
    const { rows: d } = await cx.query('select a.*, p.nome as produtor from gd_area a join produtor p on p.id = a.produtor_id where a.id = $1', [id]);
    return formatarArea(d[0]);
  });
}

export function fichaArea(ctx, id) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select a.*, p.nome as produtor, c.nome as canal from gd_area a join produtor p on p.id = a.produtor_id left join parceiro c on c.id = a.canal_id where a.id = $1', [id]);
    if (!rows.length) throw new NaoEncontrado('área de GD');
    const { rows: h } = await cx.query('select h.*, u.nome as por from gd_area_historico h left join usuario u on u.id = h.por_usuario where h.area_id = $1 order by h.em desc', [id]);
    const { rows: av } = await cx.query('select v.*, u.nome as por from gd_avaliacao v left join usuario u on u.id = v.por_usuario where v.area_id = $1 order by v.data', [id]);
    return {
      ...formatarArea(rows[0]),
      historico: h.map((x) => ({ campo: x.campo, de: x.de, para: x.para, por: x.por, em: x.em })),
      avaliacoes: av.map((x) => ({ id: x.id, fase: x.fase, data: x.data, nota: x.nota, produtividade: n(x.produtividade_sc_ha), testemunha: n(x.testemunha_sc_ha),
        ganho: x.produtividade_sc_ha !== null && x.testemunha_sc_ha !== null ? r2(Number(x.produtividade_sc_ha) - Number(x.testemunha_sc_ha)) : null, observacao: x.observacao, por: x.por })),
    };
  });
}

export function avaliar(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const fase = umDe(corpo.fase, ['emergencia', 'vegetativo', 'florescimento', 'enchimento', 'colheita'], 'fase');
  const nota = corpo.nota === undefined || corpo.nota === null || corpo.nota === '' ? null : Number(corpo.nota);
  if (nota !== null && (!Number.isInteger(nota) || nota < 1 || nota > 5)) throw new ErroDeUso('nota de 1 a 5', 'nota');
  const prod = areaOuZero(corpo.produtividade, 'produtividade');
  const test = areaOuZero(corpo.testemunha, 'testemunha');
  const data = corpo.data ? dataOk(corpo.data, 'data') : null;
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select status from gd_area where id = $1', [id]);
    if (!rows.length) throw new NaoEncontrado('área de GD');
    await cx.query(`insert into gd_avaliacao (tenant_id, area_id, fase, data, nota, produtividade_sc_ha, testemunha_sc_ha, observacao, por_usuario)
                    values (app.tenant_atual(), $1, $2, coalesce($3::date, current_date), $4, $5, $6, $7, app.usuario_atual())`,
    [id, fase, data, nota, prod, test, corpo.observacao ? String(corpo.observacao).slice(0, 500) : null]);
    // Avaliação de campo empurra o status para frente, nunca para trás.
    const novo = fase === 'colheita' ? (prod !== null ? 'avaliada' : 'colhida') : 'em_acompanhamento';
    const ordem = (s) => STATUS_GD.indexOf(s);
    if (!FORA.has(rows[0].status) && ordem(novo) > ordem(rows[0].status)) {
      await cx.query('update gd_area set status = $2, versao = versao + 1, atualizado_em = now() where id = $1', [id, novo]);
      await cx.query(`insert into gd_area_historico (tenant_id, area_id, campo, de, para, por_usuario) values (app.tenant_atual(), $1, 'status', $2, $3, app.usuario_atual())`, [id, rows[0].status, novo]);
    }
    return { ok: true, status: ordem(novo) > ordem(rows[0].status) ? novo : rows[0].status };
  });
}

/* ------------------------------------------------- painel, matriz e radar */

export function painel(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const dados = await dadosGd(cx, s);
    const linhas = classificar(dados);
    const { rows: clientes } = await cx.query('select * from app.clientes_comerciais($1)', [s]);
    const comGd = new Set([...linhas.filter((l) => l.ehGd).map((l) => l.produtorId), ...dados.areas.filter((a) => !FORA.has(a.status)).map((a) => a.produtor_id)]);
    const ativas = dados.areas.filter((a) => !FORA.has(a.status));
    const planejado = r2(ativas.reduce((t, a) => t + Number(a.volume_sc ?? 0), 0));
    const realizado = r2(linhas.filter((l) => l.ehGd).reduce((t, l) => t + l.total, 0));
    const porHibrido = new Map();
    for (const a of ativas) porHibrido.set(a.cultivar, r2((porHibrido.get(a.cultivar) ?? 0) + Number(a.volume_sc ?? 0)));
    const p12 = clientes.filter((c) => ['P1', 'P2'].includes(c.prioridade));
    return {
      safra: s,
      cartoes: {
        p1p2SemGd: p12.filter((c) => !comGd.has(c.produtor_id)).map((c) => ({ produtorId: c.produtor_id, nome: c.nome, prioridade: c.prioridade, areaHa: n(c.area_ha) })),
        naoAcessados: clientes.filter((c) => c.relacionamento === 'sem_acesso' && Number(c.area_ha ?? 0) >= 300).map((c) => ({ produtorId: c.produtor_id, nome: c.nome, areaHa: n(c.area_ha) })),
        expansao: clientes.filter((c) => c.share !== null && Number(c.share) < 30 && Number(c.area_ha ?? 0) > 0).map((c) => ({ produtorId: c.produtor_id, nome: c.nome, share: n(c.share) })),
        planejadas: ativas.filter((a) => corDoStatus(a.status) === 'planejada').length,
        emNegociacao: ativas.filter((a) => corDoStatus(a.status) === 'negociacao').length,
        confirmadas: ativas.filter((a) => corDoStatus(a.status) === 'confirmada').length,
      },
      planejado, realizado, restante: r2(Math.max(planejado - realizado, 0)),
      planejadoPorHibrido: [...porHibrido.entries()].map(([cultivar, sacas]) => ({ cultivar, sacas })).sort((a, b) => b.sacas - a.sacas),
    };
  });
}

export function matriz(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const dados = await dadosGd(cx, s);
    const linhas = classificar(dados).filter((l) => l.ehGd);
    const celulas = new Map();
    const add = (pid, nome, cult, vol, cor) => {
      const k = `${pid}:${cult}`;
      const c = celulas.get(k) ?? { produtorId: pid, produtor: nome, cultivar: cult, planejado: 0, realizado: 0, cor: 'sem' };
      if (cor === 'realizado') c.realizado = r2(c.realizado + vol);
      else { c.planejado = r2(c.planejado + vol); if (c.cor === 'sem' || (cor === 'confirmada') || (cor === 'negociacao' && c.cor === 'planejada')) c.cor = cor; }
      celulas.set(k, c);
    };
    for (const a of dados.areas) if (!FORA.has(a.status)) add(a.produtor_id, a.produtor, a.cultivar, Number(a.volume_sc ?? 0), corDoStatus(a.status));
    for (const l of linhas) add(l.produtorId, l.produtor, l.cultivar, l.total, 'realizado');
    const lista = [...celulas.values()];
    for (const c of lista) if (c.cor === 'sem' && c.realizado > 0) c.cor = 'confirmada';
    const clientes = [...new Map(lista.map((c) => [c.produtorId, c.produtor])).entries()].map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome));
    const hibridos = [...new Set(lista.map((c) => c.cultivar))].sort();
    return { safra: s, clientes, hibridos, celulas: lista };
  });
}

/** Digitar volume na célula: cria a área planejada ou ajusta a que existe. Zero cancela a planejada. */
export function gravarCelula(ctx, corpo = {}) {
  const s = safraValida(corpo.safra);
  const produtorId = uuidValido(corpo.produtorId, 'produtorId');
  const cultivar = textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase();
  const volume = areaOuZero(corpo.volume, 'volume') ?? 0;
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`select id, status, volume_sc from gd_area where produtor_id = $1 and safra = $2 and cultivar = $3
                                      and status not in ('cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada') order by criado_em`, [produtorId, s, cultivar]);
    if (rows.length > 1) throw new Conflito('mais de uma área para este cliente + híbrido: ajuste na ficha', { areas: rows.map((r) => r.id) });
    if (!rows.length) {
      if (volume === 0) return { ok: true };
      const { rows: ok } = await cx.query('select 1 from produtor_vinculo where produtor_id = $1', [produtorId]);
      if (!ok.length) throw new ErroDeUso('produtor não está na carteira desta empresa', 'produtorId');
      const { rows: c } = await cx.query(`insert into gd_area (tenant_id, produtor_id, safra, cultivar, volume_sc, status)
                                           values (app.tenant_atual(), $1, $2, $3, $4, 'planejada') returning id`, [produtorId, s, cultivar, volume]);
      await cx.query(`insert into gd_area_historico (tenant_id, area_id, campo, para, por_usuario) values (app.tenant_atual(), $1, 'status', 'planejada', app.usuario_atual())`, [c[0].id]);
      return { ok: true, id: c[0].id };
    }
    const a = rows[0];
    if (volume === 0 && ['identificada', 'planejada'].includes(a.status)) {
      await cx.query(`update gd_area set status = 'cancelada', versao = versao + 1, atualizado_em = now() where id = $1`, [a.id]);
      await cx.query(`insert into gd_area_historico (tenant_id, area_id, campo, de, para, por_usuario) values (app.tenant_atual(), $1, 'status', $2, 'cancelada', app.usuario_atual())`, [a.id, a.status]);
      return { ok: true, id: a.id, cancelada: true };
    }
    await cx.query('update gd_area set volume_sc = $2, versao = versao + 1, atualizado_em = now() where id = $1', [a.id, volume]);
    await cx.query(`insert into gd_area_historico (tenant_id, area_id, campo, de, para, por_usuario) values (app.tenant_atual(), $1, 'volumeSc', $2, $3, app.usuario_atual())`, [a.id, a.volume_sc, String(volume)]);
    return { ok: true, id: a.id };
  });
}

/** Até 15 sugestões, cada uma com motivo e objetivo. Não cria nada. */
export function radar(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const { rows: clientes } = await cx.query('select * from app.clientes_comerciais($1)', [s]);
    const { rows: areas } = await cx.query(`select distinct produtor_id from gd_area where safra = $1 and status not in ('cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada')`, [s]);
    const comArea = new Set(areas.map((a) => a.produtor_id));
    const anterior = classificar(await dadosGd(cx, safraAnterior(s))).filter((l) => l.ehGd);
    const { rows: fortes } = await cx.query(`select produtor_id, marca, participacao from cliente_concorrente where safra = $1 and participacao >= 50`, [s]);
    const forte = new Map(fortes.map((f) => [f.produtor_id, f]));
    const out = [];
    const ja = new Set();
    const add = (c, motivo, objetivo, peso) => { if (!ja.has(c.produtor_id)) { ja.add(c.produtor_id); out.push({ produtorId: c.produtor_id, nome: c.nome, prioridade: c.prioridade, motivo, objetivo, peso }); } };
    for (const c of clientes) {
      if (comArea.has(c.produtor_id)) continue;
      const p12 = ['P1', 'P2'].includes(c.prioridade);
      if (p12 && Number(c.area_ha ?? 0) >= 1000 && Number(c.vendido ?? 0) === 0) add(c, `${c.prioridade} com ${Number(c.area_ha)} ha sem Forseed`, 'abrir a conta com área demonstrativa', 4);
    }
    for (const c of clientes) {
      if (comArea.has(c.produtor_id)) continue;
      const f = forte.get(c.produtor_id);
      if (c.share !== null && Number(c.share) < 20 && f) add(c, `share de ${Number(c.share)}% e ${f.marca} com ${Number(f.participacao)}%`, `mostrar o híbrido contra ${f.marca} no talhão dele`, 3);
    }
    const porId = new Map(clientes.map((c) => [c.produtor_id, c]));
    for (const l of anterior) {
      const c = porId.get(l.produtorId);
      if (c && !comArea.has(c.produtor_id)) add(c, `teve GD de ${l.cultivar} em ${safraAnterior(s)} e não tem planejamento nesta safra`, 'medir a recompra e repetir a área', 2);
    }
    const limite = Date.now() - 60 * 864e5;
    for (const c of clientes) {
      if (!['P1', 'P2'].includes(c.prioridade) || comArea.has(c.produtor_id)) continue;
      if (!c.ultima_visita || new Date(c.ultima_visita).getTime() < limite) add(c, `${c.prioridade} sem contato há mais de 60 dias`, 'retomar o contato e levantar a área', 1);
    }
    return { safra: s, sugestoes: out.sort((a, b) => b.peso - a.peso).slice(0, 15).map(({ peso, ...x }) => x) };
  });
}

/* -------------------------------------------------------------------- RNC */

const STATUS_RNC = ['aberta', 'em_analise', 'contestada', 'resolvida', 'improcedente'];

function formatarRnc(r) {
  return {
    id: r.id, codigo: r.codigo, produtorId: r.produtor_id, produtor: r.produtor, safra: r.safra, cultivar: r.cultivar, lote: r.lote, pedido: r.pedido,
    ocorrido: r.ocorrido, volumeSc: n(r.volume_sc), status: r.status, contestacao: r.contestacao, solucao: r.solucao, solucaoDetalhe: r.solucao_detalhe,
    movimentacaoId: r.movimentacao_id, movimentacao: r.mov_codigo ?? null, criadoEm: r.criado_em, resolvidaEm: r.resolvida_em, por: r.por,
  };
}
const RNC_SQL = `select r.*, p.nome as produtor, m.codigo as mov_codigo, u.nome as por from rnc r join produtor p on p.id = r.produtor_id
                  left join movimentacao m on m.id = r.movimentacao_id left join usuario u on u.id = r.por_usuario`;

export function listarRnc(ctx, { safra } = {}) {
  const s = safra ? safraValida(safra) : null;
  return comContexto(ctx, async (cx) => (await cx.query(`${RNC_SQL} where ($1::text is null or r.safra = $1) order by r.criado_em desc`, [s])).rows.map(formatarRnc));
}

export function abrirRnc(ctx, corpo = {}) {
  const r = {
    produtorId: uuidValido(corpo.produtorId, 'produtorId'), safra: safraValida(corpo.safra),
    cultivar: textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase(), lote: corpo.lote ? String(corpo.lote).slice(0, 60) : null,
    pedido: corpo.pedido ? String(corpo.pedido).slice(0, 60) : null, ocorrido: textoObrigatorio(corpo.ocorrido, 'ocorrido', 2000),
    volumeSc: areaOuZero(corpo.volumeSc, 'volumeSc'),
  };
  return comContexto(ctx, async (cx) => {
    const { rows: ok } = await cx.query('select 1 from produtor_vinculo where produtor_id = $1', [r.produtorId]);
    if (!ok.length) throw new ErroDeUso('produtor não está na carteira desta empresa', 'produtorId');
    const codigo = `RNC-${String(await proximoNumero(cx, 'RNC')).padStart(3, '0')}`;
    const { rows } = await cx.query(`insert into rnc (tenant_id, codigo, produtor_id, safra, cultivar, lote, pedido, ocorrido, volume_sc, por_usuario)
                                     values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, app.usuario_atual()) returning id`,
    [codigo, r.produtorId, r.safra, r.cultivar, r.lote, r.pedido, r.ocorrido, r.volumeSc]);
    return formatarRnc((await cx.query(`${RNC_SQL} where r.id = $1`, [rows[0].id])).rows[0]);
  });
}

/**
 * Andar com a RNC. Resolver com bonificação lança a bonificação RNC no livro
 * (tipo bonificação, motivo RNC: soma no bonificado, fica fora da GD).
 */
export function atualizarRnc(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const status = corpo.status ? umDe(corpo.status, STATUS_RNC, 'status') : null;
  const contestacao = corpo.contestacao ? textoObrigatorio(corpo.contestacao, 'contestacao', 2000) : null;
  const solucao = corpo.solucao ? umDe(corpo.solucao, ['bonificacao', 'sem_solucao', 'outra'], 'solucao') : null;
  if (status === 'resolvida' && !solucao) throw new ErroDeUso('diga a solução', 'solucao');
  if (status === 'contestada' && !contestacao) throw new ErroDeUso('registre a contestação técnica', 'contestacao');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select * from rnc where id = $1 for update', [id]);
    const r = rows[0];
    if (!r) throw new NaoEncontrado('RNC');
    if (['resolvida', 'improcedente'].includes(r.status) && status && status !== r.status) throw new Conflito('RNC encerrada não reabre: abra outra', formatarRnc(r));
    let movimentacaoId = r.movimentacao_id;
    if (status === 'resolvida' && solucao === 'bonificacao' && !movimentacaoId) {
      const sacas = areaOuZero(corpo.sacas ?? r.volume_sc, 'sacas');
      if (!sacas) throw new ErroDeUso('quantas sacas de bonificação?', 'sacas');
      const m = linhaDeMovimentacao({ tipo: 'bonificacao', rnc: true, produtorId: r.produtor_id, safra: r.safra, cultivar: corpo.cultivar ?? r.cultivar,
        sacas, canalId: corpo.canalId, observacao: `${r.codigo}: ${r.ocorrido}`.slice(0, 500), clienteId: `rnc:${r.id}`, naoBaixarEstoque: true });
      const res = await lancarNoContexto(cx, m);
      movimentacaoId = res.movimentacao.id;
    }
    await cx.query(`update rnc set status = coalesce($2, status), contestacao = coalesce($3, contestacao), solucao = coalesce($4, solucao),
                    solucao_detalhe = coalesce($5, solucao_detalhe), movimentacao_id = $6,
                    resolvida_em = case when $2 in ('resolvida', 'improcedente') then now() else resolvida_em end where id = $1`,
    [id, status, contestacao, solucao, corpo.solucaoDetalhe ? String(corpo.solucaoDetalhe).slice(0, 500) : null, movimentacaoId]);
    return formatarRnc((await cx.query(`${RNC_SQL} where r.id = $1`, [id])).rows[0]);
  });
}

/* ------------------------------------------- importação da planilha de GD */

TIPOS.gd = {
  nome: 'Áreas de Geração de Demanda',
  precisaSafra: true,
  sinonimos: {
    cliente: ['cliente', 'produtor', 'nome'], fazenda: ['fazenda', 'propriedade'], talhao: ['talhao'], cultivar: ['hibrido', 'cultivar', 'produto'],
    volumeSc: ['volume', 'sacas', 'volume sc', 'qtd'], areaHa: ['area', 'area ha', 'hectares'], campanha: ['campanha'],
    modalidade: ['modalidade'], status: ['status', 'etapa'], natureza: ['natureza'],
  },
  async preparar(cx, registros) {
    const clientes = await imp.nomesDeClientes(cx);
    const { semelhanca } = await import('../comercial/service.js');
    const vistos = new Set();
    return registros.map((r) => {
      const d = r.dado;
      const dado = {
        cliente: texto(d.cliente), fazenda: texto(d.fazenda), talhao: texto(d.talhao), cultivar: texto(d.cultivar)?.toUpperCase() ?? null,
        volumeSc: numero(d.volumeSc), areaHa: numero(d.areaHa), campanha: texto(d.campanha),
        modalidade: ['comercial', 'subsidiada', 'bonificada'].find((m) => String(texto(d.modalidade) ?? '').toLowerCase().startsWith(m.slice(0, 5))) ?? 'comercial',
        status: STATUS_GD.find((s) => s.replace(/_/g, ' ') === String(texto(d.status) ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')) ?? 'planejada',
        natureza: String(texto(d.natureza) ?? '').toLowerCase().startsWith('real') ? 'realizado' : 'planejamento',
      };
      const base = { numero: r.numero, bruto: r.bruto, dado, chave: `${dado.cliente}:${dado.cultivar}:${dado.fazenda}:${dado.talhao}` };
      if (!dado.cliente || !dado.cultivar) return { ...base, acao: 'ignorar', motivo: 'linha sem cliente ou híbrido' };
      if (vistos.has(base.chave)) return { ...base, acao: 'ignorar', motivo: 'linha repetida no arquivo' };
      vistos.add(base.chave);
      const mel = clientes.map((c) => ({ id: c.id, nome: c.nome, score: Math.max(semelhanca(dado.cliente, c.nome), ...c.apelidos.map((a) => semelhanca(dado.cliente, a))) }))
        .filter((c) => c.score >= 0.4).sort((a, b) => b.score - a.score).slice(0, 3);
      if (mel[0]?.score >= 0.75) return { ...base, produtorId: mel[0].id, acao: 'criar' };
      return { ...base, acao: 'conflito', motivo: `"${dado.cliente}" não casa com certeza`, sugestoes: mel };
    });
  },
  async aplicar(cx, i, linhas) {
    let areas = 0, iguais = 0;
    for (const l of linhas) {
      if (!l.produtor_id || l.acao === 'ignorar') continue;
      const d = l.dado;
      // Sem duplicar: a mesma área (cliente + híbrido + fazenda + talhão) já existente fica.
      const { rows: ja } = await cx.query(`select id from gd_area where produtor_id = $1 and safra = $2 and cultivar = $3
                                            and coalesce(fazenda, '') = coalesce($4, '') and coalesce(talhao, '') = coalesce($5, '')`, [l.produtor_id, i.safra, d.cultivar, d.fazenda, d.talhao]);
      if (ja.length) { iguais++; continue; }
      const { rows } = await cx.query(`insert into gd_area (tenant_id, produtor_id, safra, cultivar, fazenda, talhao, volume_sc, area_ha, campanha, modalidade, status, natureza)
                                       values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
      [l.produtor_id, i.safra, d.cultivar, d.fazenda, d.talhao, d.volumeSc, d.areaHa, d.campanha, d.modalidade, d.status, d.natureza]);
      await imp.efeito(cx, i.id, 'gd_area', rows[0].id, 'insert', null);
      areas++;
    }
    return { areas, jaExistiam: iguais };
  },
};

export { ROTULO_CLASSE, classificar as classificarGd, dadosGd };
