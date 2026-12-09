import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, soGestor } from '../../http/erros.js';
import * as repo from './repository.js';
import * as estoque from '../estoque/repository.js';
import { randomUUID } from 'node:crypto';
import { textoObrigatorio, umDe, uuidValido, areaValida } from '../cadastro/validar.js';

// O núcleo comercial do CRM de franquia: negócio, livro de movimentações,
// Gestão de carteira e Ajustes de CRM.
//
// Três regras atravessam o módulo inteiro:
//   1. Movimentação só se acrescenta. Errar é cancelar com motivo e lançar outra.
//   2. Negócio não fecha sem venda vinculada.
//   3. Na dúvida, o sistema sugere e a pessoa confirma — o lançamento devolve
//      sugestões, nunca vincula sozinho a um negócio que não foi indicado.

const TIPOS_PARCEIRO = ['canal', 'assessoria', 'pool'];
const TIPOS_MOV = ['venda', 'gd', 'bonificacao', 'sellout'];
const VOLUME_DO_NEGOCIO = ['venda', 'gd', 'bonificacao'];
const ENCERRADOS = ['fechado', 'perdido', 'suspenso'];

const numeroOuNulo = (v, campo) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ErroDeUso(`${campo} inválido`, campo);
  return n;
};
const dataOuNula = (v, campo) => {
  if (v === undefined || v === null || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ErroDeUso(`${campo} deve ser AAAA-MM-DD`, campo);
  return String(v);
};
const probabilidadeValida = (v) => {
  const n = numeroOuNulo(v, 'probabilidade');
  if (n !== null && (n > 100 || !Number.isInteger(n))) {
    throw new ErroDeUso('probabilidade deve ser um inteiro de 0 a 100', 'probabilidade');
  }
  return n;
};
// Compara o que veio do banco (numeric chega como texto) com o que veio do corpo.
const normal = (v) => {
  if (v === null || v === undefined || v === '') return null;
  return Number.isFinite(Number(v)) ? String(Number(v)) : String(v);
};
const num = (v) => (v === null || v === undefined ? null : Number(v));

function formatarNegocio(n) {
  if (!n) return n;
  const volume = num(n.volume);
  return {
    id: n.id, codigo: n.codigo, produtorId: n.produtor_id, produtor: n.produtor,
    safra: n.safra, cultivar: n.cultivar, canalId: n.canal_id, canal: n.canal,
    estagio: n.estagio, estagioNome: n.estagio_nome, aberto: n.aberto,
    probabilidade: n.prob_efetiva, probabilidadeInformada: n.probabilidade !== null,
    volPotencial: num(n.vol_potencial), volProvavel: num(n.vol_provavel), volume,
    ponderado: volume === null ? null : Math.round(volume * n.prob_efetiva) / 100,
    vinculadoSc: Number(n.vinculado_sc), fecharAte: n.fechar_ate, vencido: !!n.vencido,
    motivo: n.motivo, saldoDe: n.saldo_de, fechadoEm: n.fechado_em, criadoEm: n.criado_em,
    // O "comercial" do CRM sai do estágio, não é campo à parte.
    comercial: n.estagio === 'fechado' ? 'Fechado' : ['perdido', 'suspenso'].includes(n.estagio) ? 'Cancelado' : 'Em negociação',
  };
}

function formatarMov(m) {
  if (!m) return m;
  return {
    id: m.id, codigo: m.codigo, tipo: m.tipo, motivoBonif: m.motivo_bonif,
    produtorId: m.produtor_id, produtor: m.produtor, negocioId: m.negocio_id,
    negocio: m.negocio_codigo, safra: m.safra, cultivar: m.cultivar, sacas: Number(m.sacas),
    canalId: m.canal_id, canal: m.canal, precoSc: num(m.preco_sc), vencimento: m.vencimento,
    data: m.data, observacao: m.observacao, substituiId: m.substitui_id,
    canceladaEm: m.cancelada_em, motivoCancelamento: m.motivo_cancelamento,
    origemVolume: m.origem_volume, vendedorRevendaId: m.vendedor_revenda_id, lancamentoId: m.lancamento_id,
    vendedores: m.vendedores ?? [],
  };
}

/* -------------------------------------------------------------- parceiros */

export function criarParceiro(ctx, corpo = {}) {
  const p = {
    tipo: umDe(corpo.tipo, TIPOS_PARCEIRO, 'tipo'),
    nome: textoObrigatorio(corpo.nome, 'nome', 80),
    generico: corpo.generico === true,
  };
  return comContexto(ctx, (cx) => repo.criarParceiro(cx, p));
}

export function listarParceiros(ctx, { tipo } = {}) {
  if (tipo) umDe(tipo, TIPOS_PARCEIRO, 'tipo');
  return comContexto(ctx, (cx) => repo.listarParceiros(cx, tipo));
}

/* --------------------------------------------------------------- negócios */

export function estagios(ctx) {
  return comContexto(ctx, (cx) => repo.estagios(cx));
}

async function validarCanal(cx, canalId) {
  if (!canalId) return null;
  uuidValido(canalId, 'canalId');
  const c = await repo.parceiro(cx, canalId);
  if (!c || c.tipo !== 'canal') throw new ErroDeUso('canal não encontrado', 'canalId');
  return canalId;
}

async function codigoNegocio(cx) {
  const ano = new Date().getFullYear();
  const n = await repo.proximoNumero(cx, `NEG-${ano}`);
  return `NEG-${ano}-${String(n).padStart(4, '0')}`;
}

export function abrirNegocio(ctx, corpo = {}) {
  const n = {
    produtorId: uuidValido(corpo.produtorId, 'produtorId'),
    safra: textoObrigatorio(corpo.safra, 'safra', 10),
    cultivar: corpo.cultivar ? textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase() : null,
    estagio: String(corpo.estagio ?? 'identificada'),
    probabilidade: probabilidadeValida(corpo.probabilidade),
    volPotencial: numeroOuNulo(corpo.volPotencial, 'volPotencial'),
    volProvavel: numeroOuNulo(corpo.volProvavel, 'volProvavel'),
    fecharAte: dataOuNula(corpo.fecharAte, 'fecharAte'),
  };
  if (ENCERRADOS.includes(n.estagio)) {
    throw new ErroDeUso('o negócio nasce aberto: para fechar, lance a venda dentro dele', 'estagio');
  }

  return comContexto(ctx, async (cx) => {
    const validos = (await repo.estagios(cx)).map((e) => e.codigo);
    umDe(n.estagio, validos, 'estagio');
    if (!(await repo.produtorNaCarteira(cx, n.produtorId))) {
      throw new ErroDeUso('produtor não está na carteira desta empresa', 'produtorId');
    }
    n.canalId = await validarCanal(cx, corpo.canalId);
    n.codigo = await codigoNegocio(cx);
    const id = await repo.abrirNegocio(cx, n);
    await repo.registrarHistorico(cx, id, { campo: 'estagio', para: n.estagio, observacao: 'negócio aberto' });
    return formatarNegocio(await repo.negocio(cx, id));
  });
}

/**
 * Edição rápida: estágio, volume, probabilidade, data para fechar.
 *
 * Cada campo que muda vira uma linha de de/para. Fechar sem venda vinculada é
 * recusado — é a regra que impede o funil de dizer "fechado" sobre um volume
 * que ninguém lançou.
 */
export function atualizarNegocio(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const pedidas = {};
  if ('estagio' in corpo) pedidas.estagio = String(corpo.estagio);
  if ('probabilidade' in corpo) pedidas.probabilidade = probabilidadeValida(corpo.probabilidade);
  if ('volPotencial' in corpo) pedidas.volPotencial = numeroOuNulo(corpo.volPotencial, 'volPotencial');
  if ('volProvavel' in corpo) pedidas.volProvavel = numeroOuNulo(corpo.volProvavel, 'volProvavel');
  if ('fecharAte' in corpo) pedidas.fecharAte = dataOuNula(corpo.fecharAte, 'fecharAte');
  if ('cultivar' in corpo) pedidas.cultivar = corpo.cultivar ? String(corpo.cultivar).trim().toUpperCase() : null;
  if ('motivo' in corpo) pedidas.motivo = corpo.motivo ? textoObrigatorio(corpo.motivo, 'motivo', 300) : null;
  const origem = corpo.origem ? textoObrigatorio(corpo.origem, 'origem', 40) : 'manual';

  return comContexto(ctx, async (cx) => {
    const atual = await repo.negocio(cx, id);
    if (!atual) throw new NaoEncontrado('negócio');

    if (pedidas.estagio) {
      umDe(pedidas.estagio, (await repo.estagios(cx)).map((e) => e.codigo), 'estagio');
      if (pedidas.estagio === 'fechado' && Number(atual.vinculado_sc) === 0) {
        throw new ErroDeUso('negócio não fecha sem venda: vincule ou lance a venda dele', 'estagio');
      }
      if (['perdido', 'suspenso'].includes(pedidas.estagio) && !(pedidas.motivo ?? atual.motivo)) {
        throw new ErroDeUso(`${pedidas.estagio} exige motivo`, 'motivo');
      }
    }
    if ('canalId' in corpo) pedidas.canalId = await validarCanal(cx, corpo.canalId);

    const coluna = {
      estagio: 'estagio', probabilidade: 'probabilidade', volPotencial: 'vol_potencial',
      volProvavel: 'vol_provavel', fecharAte: 'fechar_ate', cultivar: 'cultivar',
      motivo: 'motivo', canalId: 'canal_id',
    };
    const mudancas = {};
    for (const [chave, valor] of Object.entries(pedidas)) {
      if (normal(atual[coluna[chave]]) !== normal(valor)) mudancas[chave] = valor;
    }
    if (!Object.keys(mudancas).length) return formatarNegocio(atual);

    await repo.atualizarNegocio(cx, id, mudancas);
    for (const [chave, valor] of Object.entries(mudancas)) {
      await repo.registrarHistorico(cx, id, {
        campo: coluna[chave], de: atual[coluna[chave]], para: valor, origem,
      });
    }
    return formatarNegocio(await repo.negocio(cx, id));
  });
}

export function listarNegocios(ctx, { safra, produtorId, aberto, segmentoId } = {}) {
  if (produtorId) uuidValido(produtorId, 'produtorId');
  if (segmentoId) uuidValido(segmentoId, 'segmentoId');
  const ab = aberto === undefined ? null : aberto === 'true' || aberto === true;
  return comContexto(ctx, async (cx) => {
    let linhas = (await repo.listarNegocios(cx, { safra, produtorId, aberto: ab })).map(formatarNegocio);
    // Filtro por segmento do portfólio: os híbridos do segmento.
    if (segmentoId) {
      const { rows } = await cx.query('select cultivares from segmento where id = $1', [segmentoId]);
      const hs = new Set(rows[0]?.cultivares ?? []);
      linhas = linhas.filter((n) => n.cultivar && hs.has(n.cultivar));
    }
    const abertos = linhas.filter((n) => n.aberto);
    return {
      linhas,
      indicadores: {
        abertos: abertos.length,
        volumeEmJogo: abertos.reduce((s, n) => s + (n.volume ?? 0), 0),
        ponderado: Math.round(abertos.reduce((s, n) => s + (n.ponderado ?? 0), 0) * 100) / 100,
        vencidos: abertos.filter((n) => n.vencido).length,
        semData: abertos.filter((n) => !n.fecharAte).length,
      },
    };
  });
}

export function buscarNegocio(ctx, id) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const n = await repo.negocio(cx, id);
    if (!n) throw new NaoEncontrado('negócio');
    return {
      ...formatarNegocio(n),
      movimentacoes: (await repo.listarMovimentacoes(cx, { negocioId: id, canceladas: true })).map(formatarMov),
      historico: await repo.historico(cx, id),
    };
  });
}

/** Fecha o negócio pelo volume vinculado, se ainda estiver aberto. */
async function fecharPelaVenda(cx, n, origem) {
  if (!n.aberto) return;
  await repo.atualizarNegocio(cx, n.id, { estagio: 'fechado' });
  await repo.registrarHistorico(cx, n.id, { campo: 'estagio', de: n.estagio, para: 'fechado', origem });
}

/**
 * Vincular: os lançamentos passam para o negócio, e o negócio fecha.
 *
 * - Lançamento de outro cliente só entra com `corrigirCliente`: a original é
 *   cancelada ("cliente corrigido") e uma nova, idêntica, nasce no cliente do
 *   negócio apontando para ela. O livro não se reescreve nem para acertar nome.
 * - O negócio de onde a venda saiu, se ficar vazio e estiver fechado, vai para
 *   Suspenso com o motivo.
 * - Venda menor que o negócio: com `manterSaldo`, a diferença vira um negócio
 *   de saldo, aberto no mesmo estágio em que este estava.
 */
export function vincular(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const ids = Array.isArray(corpo.movimentacaoIds) ? corpo.movimentacaoIds : [];
  if (!ids.length) throw new ErroDeUso('informe as movimentações', 'movimentacaoIds');
  ids.forEach((m) => uuidValido(m, 'movimentacaoIds'));

  return comContexto(ctx, async (cx) => {
    const n = await repo.negocio(cx, id);
    if (!n) throw new NaoEncontrado('negócio');
    const origens = new Set();

    for (const movId of ids) {
      const m = await repo.movimentacao(cx, movId);
      if (!m) throw new NaoEncontrado('movimentação');
      if (m.cancelada_em) throw new ErroDeUso(`${m.codigo} está cancelada`);
      if (!VOLUME_DO_NEGOCIO.includes(m.tipo)) throw new ErroDeUso(`${m.codigo} é ${m.tipo}, não entra em negócio`);
      if (m.safra !== n.safra) throw new ErroDeUso(`${m.codigo} é de outra safra`);

      if (m.produtor_id !== n.produtor_id) {
        if (!corpo.corrigirCliente) {
          throw new ErroDeUso(`${m.codigo} está em ${m.produtor}: confirme a correção de cliente`, 'corrigirCliente');
        }
        await repo.cancelar(cx, m.id, `cliente corrigido para ${n.produtor} (${n.codigo})`);
        await repo.lancar(cx, {
          codigo: `MOV-${String(await repo.proximoNumero(cx, 'MOV')).padStart(4, '0')}`,
          clienteId: null, tipo: m.tipo, motivoBonif: m.motivo_bonif, produtorId: n.produtor_id,
          negocioId: n.id, safra: m.safra, cultivar: m.cultivar, sacas: m.sacas, canalId: m.canal_id,
          precoSc: m.preco_sc, vencimento: m.vencimento, data: m.data,
          observacao: m.observacao, substituiId: m.id, origemVolume: m.origem_volume,
          vendedorRevendaId: m.vendedor_revenda_id, lancamentoId: m.lancamento_id,
        });
      } else {
        await repo.vincular(cx, m.id, n.id);
      }
      if (m.negocio_id && m.negocio_id !== n.id) origens.add(m.negocio_id);
      await repo.registrarHistorico(cx, n.id, {
        campo: 'venda', para: `${m.codigo} · ${Number(m.sacas)} sc ${m.cultivar}`, origem: 'vinculo',
      });
    }

    await fecharPelaVenda(cx, n, 'vinculo');

    for (const origemId of origens) {
      const o = await repo.negocio(cx, origemId);
      if (o && Number(o.vinculado_sc) === 0 && o.estagio === 'fechado') {
        await repo.atualizarNegocio(cx, o.id, { estagio: 'suspenso', motivo: `venda movida para ${n.codigo}` });
        await repo.registrarHistorico(cx, o.id, {
          campo: 'estagio', de: 'fechado', para: 'suspenso', origem: 'vinculo',
          observacao: `venda movida para ${n.codigo}`,
        });
      }
    }

    const depois = await repo.negocio(cx, id);
    const falta = num(depois.volume) === null ? 0 : Number(depois.volume) - Number(depois.vinculado_sc);
    let saldo = null;
    if (falta > 0 && corpo.manterSaldo && !(await repo.temSaldo(cx, id))) {
      saldo = await abrirSaldo(cx, depois, n.estagio, falta);
    }
    return { negocio: formatarNegocio(depois), saldo: saldo && formatarNegocio(saldo), faltaSc: Math.max(falta, 0) };
  });
}

async function abrirSaldo(cx, n, estagio, sacas) {
  const sid = await repo.abrirNegocio(cx, {
    codigo: await codigoNegocio(cx), produtorId: n.produtor_id, safra: n.safra,
    cultivar: n.cultivar, canalId: n.canal_id, estagio: ENCERRADOS.includes(estagio) ? 'negociacao' : estagio,
    probabilidade: n.probabilidade, volPotencial: sacas, volProvavel: null,
    fecharAte: n.fechar_ate, saldoDe: n.id,
  });
  await repo.registrarHistorico(cx, sid, {
    campo: 'estagio', para: estagio, origem: 'saldo', observacao: `saldo de ${n.codigo}`,
  });
  return repo.negocio(cx, sid);
}

/** "Manter saldo como oportunidade" pelos Ajustes, depois do fechamento. */
export function manterSaldo(ctx, id) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const n = await repo.negocio(cx, id);
    if (!n) throw new NaoEncontrado('negócio');
    if (await repo.temSaldo(cx, id)) throw new ErroDeUso('este negócio já tem saldo aberto');
    const falta = Number(n.volume ?? 0) - Number(n.vinculado_sc);
    if (falta <= 0) throw new ErroDeUso('não há saldo: a venda cobre o negócio');
    return formatarNegocio(await abrirSaldo(cx, n, 'negociacao', falta));
  });
}

/* ----------------------------------------------------------- movimentações */

/**
 * Lança venda, GD, bonificação ou sell-out.
 *
 *  - `clienteId` repetido devolve o lançamento que já existe (`repetida`).
 *  - Igual a outro (cliente, híbrido, sacas, tipo, até 3 dias) é recusado com
 *    409 até vir `confirmarDuplicada` — o "clique em Lançar de novo".
 *  - Dentro de um negócio: o negócio fecha sozinho.
 *  - Fora: a resposta traz as sugestões (mesmo cliente / outro cliente), e
 *    nada é vinculado sem a pessoa dizer.
 */
const ORIGENS = ['nova', 'estoque_canal', 'estoque_proprio'];

export function linhaDeMovimentacao(corpo, cabecalho = {}) {
  const fonte = { ...cabecalho, ...corpo };
  const m = {
    clienteId: fonte.clienteId ? textoObrigatorio(fonte.clienteId, 'clienteId', 80) : null,
    tipo: umDe(fonte.tipo, TIPOS_MOV, 'tipo'),
    produtorId: uuidValido(fonte.produtorId, 'produtorId'),
    safra: textoObrigatorio(fonte.safra, 'safra', 10),
    cultivar: textoObrigatorio(fonte.cultivar, 'cultivar', 60).toUpperCase(),
    sacas: areaValida(fonte.sacas, 'sacas'),
    precoSc: numeroOuNulo(fonte.precoSc, 'precoSc'),
    vencimento: dataOuNula(fonte.vencimento, 'vencimento'),
    data: dataOuNula(fonte.data, 'data'),
    observacao: fonte.observacao ? textoObrigatorio(fonte.observacao, 'observacao', 500) : null,
    negocioId: fonte.negocioId ? uuidValido(fonte.negocioId, 'negocioId') : null,
    origemVolume: umDe(fonte.origemVolume, ORIGENS, 'origemVolume', 'nova'),
    vendedorRevendaId: fonte.vendedorRevendaId ? uuidValido(fonte.vendedorRevendaId, 'vendedorRevendaId') : null,
    lancamentoId: fonte.lancamentoId ?? null,
    canalBruto: fonte.canalId,
    confirmarDuplicada: !!fonte.confirmarDuplicada,
    naoBaixarEstoque: !!fonte.naoBaixarEstoque,
  };
  if (m.sacas === null) throw new ErroDeUso('sacas é obrigatório', 'sacas');
  // RNC é bonificação: o tipo próprio deixaria de somar no bonificado.
  m.motivoBonif = fonte.rnc ? 'RNC' : (fonte.motivoBonif ? textoObrigatorio(fonte.motivoBonif, 'motivoBonif', 40) : null);
  if (m.motivoBonif && m.tipo !== 'bonificacao') {
    throw new ErroDeUso('motivo de bonificação só vale para bonificação (RNC é bonificação)', 'motivoBonif');
  }
  if (m.tipo === 'sellout' && m.negocioId) {
    throw new ErroDeUso('sell-out é estoque do canal já vendido: não fecha negócio', 'negocioId');
  }
  return m;
}

// Vendedores da franquia numa venda conjunta. A soma não passa de 100%; sem
// ninguém marcado a venda é do titular, e estar na carteira do promotor não
// transfere a venda.
function vendedoresValidos(lista) {
  if (!lista || !lista.length) return [];
  if (!Array.isArray(lista)) throw new ErroDeUso('vendedores deve ser uma lista', 'vendedores');
  const vs = lista.map((v, i) => {
    const pct = Number(v.participacao);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) throw new ErroDeUso(`participação do vendedor ${i + 1} deve ser de 0 a 100`, 'vendedores');
    return { usuarioId: uuidValido(v.usuarioId, 'vendedores'), participacao: pct };
  });
  const soma = vs.reduce((t, v) => t + v.participacao, 0);
  if (soma > 100.001) throw new ErroDeUso('a participação dos vendedores passa de 100%', 'vendedores');
  if (new Set(vs.map((v) => v.usuarioId)).size !== vs.length) throw new ErroDeUso('vendedor repetido', 'vendedores');
  return vs;
}

// Semelhança de nomes por trigramas, sem acento: 0 a 1. Serve para dar
// confiança à sugestão de "venda em outro nome".
export function semelhanca(a, b) {
  const norm = (t) => ` ${String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const tri = (t) => { const s = new Set(); for (let i = 0; i < t.length - 2; i++) s.add(t.slice(i, i + 3)); return s; };
  const x = tri(norm(a)), y = tri(norm(b));
  if (!x.size || !y.size) return 0;
  let comum = 0; for (const t of x) if (y.has(t)) comum++;
  return Math.round((comum / (x.size + y.size - comum)) * 100) / 100;
}

export async function lancarNoContexto(cx, m, vendedores = []) {
  if (m.clienteId) {
    const ja = await repo.porClienteId(cx, m.clienteId);
    if (ja) return { movimentacao: formatarMov(ja), repetida: true, sugestoes: [] };
  }
  if (!(await repo.produtorNaCarteira(cx, m.produtorId))) {
    throw new ErroDeUso('produtor não está na carteira desta empresa', 'produtorId');
  }
  m.canalId = await validarCanal(cx, m.canalBruto);
  if (m.origemVolume === 'estoque_canal' && !m.canalId) {
    throw new ErroDeUso('diga de qual canal sai o estoque', 'canalId');
  }

  let n = null;
  if (m.negocioId) {
    n = await repo.negocio(cx, m.negocioId);
    if (!n) throw new NaoEncontrado('negócio');
    if (n.produtor_id !== m.produtorId) throw new ErroDeUso('o negócio é de outro cliente', 'negocioId');
    if (n.safra !== m.safra) throw new ErroDeUso('o negócio é de outra safra', 'negocioId');
  }

  if (!m.confirmarDuplicada) {
    const iguais = (await repo.duplicadas(cx, m)).filter((i) => !m.lancamentoId || i.lancamento_id !== m.lancamentoId);
    if (iguais.length) {
      const e = new ErroDeUso(`já existe lançamento igual (${iguais.map((i) => i.codigo).join(', ')}): confirme para lançar de novo`, 'confirmarDuplicada');
      e.status = 409;
      throw e;
    }
  }

  // Venda num canal com estoque registrado do mesmo híbrido sai desse estoque
  // (sell-out), do mais antigo para o mais novo. Se não cobre tudo, só o
  // excedente é venda nova — em outra movimentação do mesmo lançamento.
  let fifo = [];
  let excedente = null;
  if (m.canalId && ['venda', 'gd'].includes(m.tipo) && m.origemVolume !== 'estoque_proprio' && !m.naoBaixarEstoque) {
    fifo = await estoque.entradasComSaldo(cx, m.canalId, m.safra, m.cultivar);
    const disponivel = fifo.reduce((t, e) => t + e.saldo, 0);
    if (disponivel > 0) {
      const coberto = Math.min(disponivel, m.sacas);
      m.lancamentoId ??= randomUUID();
      if (coberto < m.sacas) {
        excedente = { ...m, sacas: Math.round((m.sacas - coberto) * 100) / 100, origemVolume: 'nova', clienteId: m.clienteId ? `${m.clienteId}:excedente` : null };
      }
      m.sacas = coberto;
      m.origemVolume = 'estoque_canal';
    }
  }

  m.codigo = `MOV-${String(await repo.proximoNumero(cx, 'MOV')).padStart(4, '0')}`;
  const id = await repo.lancar(cx, m);
  if (!id) return { movimentacao: formatarMov(await repo.porClienteId(cx, m.clienteId)), repetida: true, sugestoes: [] };
  for (const v of vendedores) await repo.gravarVendedor(cx, id, v);
  let resta = m.origemVolume === 'estoque_canal' ? m.sacas : 0;
  for (const e of fifo) {
    if (resta <= 0) break;
    const q = Math.min(e.saldo, resta);
    await estoque.baixar(cx, e.id, id, q);
    resta -= q;
  }
  let movExcedente = null;
  if (excedente) {
    excedente.codigo = `MOV-${String(await repo.proximoNumero(cx, 'MOV')).padStart(4, '0')}`;
    const idx = await repo.lancar(cx, excedente);
    for (const v of vendedores) await repo.gravarVendedor(cx, idx, v);
    movExcedente = formatarMov(await repo.movimentacao(cx, idx));
  }
  const mov = await repo.movimentacao(cx, id);
  const estoqueCanal = fifo.length ? { saiuDoEstoque: Number(mov.sacas), vendaNova: excedente ? excedente.sacas : 0, excedente: movExcedente } : undefined;

  if (n) {
    await repo.registrarHistorico(cx, n.id, {
      campo: 'venda', para: `${mov.codigo} · ${Number(mov.sacas)} sc ${mov.cultivar}`, origem: 'lancamento',
    });
    await fecharPelaVenda(cx, n, 'lancamento');
    const depois = await repo.negocio(cx, n.id);
    const falta = Number(depois.volume ?? 0) - Number(depois.vinculado_sc);
    return {
      movimentacao: formatarMov(mov), repetida: false, sugestoes: [], estoqueCanal,
      negocio: formatarNegocio(depois),
      // A pergunta do CRM: o restante continua aberto? Responde-se em /manter-saldo.
      saldoEmAberto: falta > 0 ? falta : 0,
    };
  }

  const sugestoes = [];
  if (VOLUME_DO_NEGOCIO.includes(m.tipo)) {
    for (const c of await repo.negociosCompativeis(cx, m.produtorId, m.safra, m.cultivar)) {
      if ((c.nao_relacionar ?? []).includes(mov.id)) continue;
      sugestoes.push({ tipo: 'mesmo_cliente', acao: 'vincular_e_fechar', negocio: formatarNegocio(c) });
    }
    if (mov.canal_id) {
      const tol = Number(await repo.regra(cx, m.safra, 'cruzamento_tolerancia')) || 0.1;
      for (const c of await repo.negociosDeOutroCliente(cx, mov, tol)) {
        const confianca = semelhanca(mov.produtor, c.produtor);
        // Na venda direta, canal + volume casa com meio mundo: o nome parecido é obrigatório.
        if (c.canal_generico && confianca < 0.4) continue;
        sugestoes.push({ tipo: 'outro_cliente', acao: 'corrigir_cliente_e_fechar', confianca: confianca >= 0.4 ? 'alta' : 'media', semelhancaNome: confianca, negocio: formatarNegocio(c) });
      }
    }
  }
  return { movimentacao: formatarMov(mov), repetida: false, sugestoes, estoqueCanal };
}

/**
 * Lança venda, GD, bonificação ou sell-out.
 *
 *  - `clienteId` repetido devolve o lançamento que já existe (`repetida`).
 *  - Igual a outro (cliente, híbrido, sacas, tipo, até 3 dias) é recusado com
 *    409 até vir `confirmarDuplicada` — o "clique em Lançar de novo".
 *  - Dentro de um negócio: o negócio fecha sozinho.
 *  - Fora: a resposta traz as sugestões (mesmo cliente / outro cliente), e
 *    nada é vinculado sem a pessoa dizer.
 */
export function lancar(ctx, corpo = {}) {
  const m = linhaDeMovimentacao(corpo);
  const vendedores = vendedoresValidos(corpo.vendedores);
  return comContexto(ctx, (cx) => lancarNoContexto(cx, m, vendedores));
}

/**
 * O formulário "Lançar venda" inteiro: cabeçalho (cliente, canal, vendedor da
 * revenda, safra, data, origem do volume, vendedores da franquia) e várias
 * linhas de produto, numa transação só. Se uma linha falha, nenhuma entra.
 */
export function lancarFormulario(ctx, corpo = {}) {
  const linhas = corpo.linhas;
  if (!Array.isArray(linhas) || !linhas.length) throw new ErroDeUso('inclua ao menos uma linha de produto', 'linhas');
  if (linhas.length > 30) throw new ErroDeUso('no máximo 30 linhas por lançamento', 'linhas');
  const cab = {
    produtorId: corpo.produtorId, safra: corpo.safra, data: corpo.data, canalId: corpo.canalId,
    vendedorRevendaId: corpo.vendedorRevendaId, origemVolume: corpo.origemVolume,
    confirmarDuplicada: corpo.confirmarDuplicada, vencimento: corpo.vencimento,
  };
  const vendedores = vendedoresValidos(corpo.vendedores);
  const base = corpo.clienteId ? textoObrigatorio(corpo.clienteId, 'clienteId', 70) : null;
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select gen_random_uuid() as id');
    const lancamentoId = rows[0].id;
    const saida = [];
    for (const [i, l] of linhas.entries()) {
      let m;
      try { m = linhaDeMovimentacao(l, { ...cab, lancamentoId, clienteId: base ? `${base}:${i}` : null }); } catch (e) {
        e.message = `linha ${i + 1}: ${e.message}`; throw e;
      }
      saida.push(await lancarNoContexto(cx, m, vendedores));
    }
    const movs = saida.map((s) => s.movimentacao);
    const valor = movs.reduce((t, mv) => t + (mv.precoSc ?? 0) * mv.sacas, 0);
    return {
      lancamentoId: movs[0]?.lancamentoId ?? lancamentoId,
      linhas: saida,
      totalSacas: movs.reduce((t, mv) => t + mv.sacas, 0),
      totalValor: movs.every((mv) => mv.precoSc === null) ? null : Math.round(valor * 100) / 100,
      semPreco: movs.filter((mv) => mv.precoSc === null).length,
    };
  });
}

/* ---------------------------------------------------- pedido manual (celular) */

const STATUS_PEDIDO = ['inserido', 'aguardando', 'parcial', 'faturado'];
const formatarPedidoManual = (p) => p && ({
  id: p.id, codigo: p.codigo, produtorId: p.produtor_id, produtor: p.produtor, negocioId: p.negocio_id,
  safra: p.safra, cultivar: p.cultivar, sacas: Number(p.sacas), faturadoSc: Number(p.faturado_sc),
  status: p.status, canalId: p.canal_id, motivo: p.motivo, criadoEm: p.criado_em, atualizadoEm: p.atualizado_em,
});

export function lancarPedido(ctx, corpo = {}) {
  const p = {
    clienteId: corpo.clienteId ? textoObrigatorio(corpo.clienteId, 'clienteId', 80) : null,
    produtorId: uuidValido(corpo.produtorId, 'produtorId'),
    safra: textoObrigatorio(corpo.safra, 'safra', 10),
    cultivar: textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase(),
    sacas: areaValida(corpo.sacas, 'sacas'),
    status: umDe(corpo.status, STATUS_PEDIDO, 'status', 'inserido'),
    negocioId: corpo.negocioId ? uuidValido(corpo.negocioId, 'negocioId') : null,
  };
  if (!p.sacas) throw new ErroDeUso('sacas é obrigatório', 'sacas');
  return comContexto(ctx, async (cx) => {
    if (p.clienteId) { const ja = await repo.pedidoManualPorCliente(cx, p.clienteId); if (ja) return { pedido: formatarPedidoManual(ja), repetido: true }; }
    if (!(await repo.produtorNaCarteira(cx, p.produtorId))) throw new ErroDeUso('produtor não está na carteira desta empresa', 'produtorId');
    p.canalId = await validarCanal(cx, corpo.canalId);
    if (p.negocioId) {
      const n = await repo.negocio(cx, p.negocioId);
      if (!n || n.produtor_id !== p.produtorId) throw new ErroDeUso('o negócio é de outro cliente', 'negocioId');
    }
    p.codigo = `PM-${String(await repo.proximoNumero(cx, 'PM')).padStart(4, '0')}`;
    const novo = await repo.lancarPedidoManual(cx, p);
    return { pedido: formatarPedidoManual(novo), repetido: false };
  });
}

export function atualizarPedido(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const atual = await repo.pedidoManual(cx, id);
    if (!atual) throw new NaoEncontrado('pedido');
    if (atual.status === 'cancelado') throw new ErroDeUso('pedido cancelado não muda');
    const status = corpo.status === undefined ? atual.status : umDe(corpo.status, [...STATUS_PEDIDO, 'cancelado'], 'status');
    const motivo = status === 'cancelado' ? textoObrigatorio(corpo.motivo, 'motivo', 300) : atual.motivo;
    const sacas = corpo.sacas === undefined ? Number(atual.sacas) : areaValida(corpo.sacas, 'sacas');
    const faturado = corpo.faturadoSc === undefined ? (status === 'faturado' ? sacas : Number(atual.faturado_sc)) : numeroOuNulo(corpo.faturadoSc, 'faturadoSc');
    if (faturado > sacas) throw new ErroDeUso('faturado maior que o pedido', 'faturadoSc');
    return formatarPedidoManual(await repo.atualizarPedidoManual(cx, id, { status, motivo, sacas, faturado }));
  });
}

export function listarPedidos(ctx, { safra, produtorId } = {}) {
  if (produtorId) uuidValido(produtorId, 'produtorId');
  return comContexto(ctx, async (cx) => (await repo.listarPedidosManuais(cx, safra ?? null, produtorId ?? null)).map(formatarPedidoManual));
}

export function compativeis(ctx, { produtorId, safra, cultivar } = {}) {
  uuidValido(produtorId, 'produtorId');
  return comContexto(ctx, async (cx) => (await repo.negociosCompativeis(cx, produtorId, textoObrigatorio(safra, 'safra', 10), String(cultivar ?? ''))).map(formatarNegocio));
}

export function naoRelacionar(ctx, negocioId, corpo = {}) {
  uuidValido(negocioId, 'id');
  const movId = uuidValido(corpo.movimentacaoId, 'movimentacaoId');
  return comContexto(ctx, async (cx) => {
    if (!(await repo.negocio(cx, negocioId))) throw new NaoEncontrado('negócio');
    await repo.naoRelacionar(cx, negocioId, movId);
    await repo.registrarHistorico(cx, negocioId, { campo: 'nao_relacionar', para: movId, origem: 'manual' });
    return { ok: true };
  });
}

export function cancelar(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const motivo = textoObrigatorio(corpo.motivo, 'motivo', 300);
  return comContexto(ctx, async (cx) => {
    const m = await repo.movimentacao(cx, id);
    if (!m) throw new NaoEncontrado('movimentação');
    if (m.cancelada_em) throw new ErroDeUso('já está cancelada');
    await repo.cancelar(cx, id, motivo);
    return formatarMov(await repo.movimentacao(cx, id));
  });
}

export function listarMovimentacoes(ctx, { safra, produtorId, canceladas } = {}) {
  if (produtorId) uuidValido(produtorId, 'produtorId');
  return comContexto(ctx, async (cx) =>
    (await repo.listarMovimentacoes(cx, { safra, produtorId, canceladas: canceladas === 'true' }))
      .map(formatarMov));
}

/* ------------------------------------------------------ Gestão de carteira */

const pct = (parte, total) => (total > 0 ? Math.round((parte / total) * 1000) / 10 : null);

/**
 * Total › Vendido › Bonificado › Em carteira › Faturado › Sem pedido › A faturar,
 * cada coluna com o % do total do cliente. O filtro por híbrido recalcula os
 * totais só com o que sobrou — número filtrado não carrega o que saiu.
 */
export function carteira(ctx, { safra, cultivar, situacao } = {}) {
  const s = textoObrigatorio(safra, 'safra', 10);
  const sit = situacao ? umDe(situacao, ['sem_pedido', 'a_faturar'], 'situacao') : null;
  return comContexto(ctx, async (cx) => {
    let linhas = (await repo.carteira(cx, s)).map((l) => ({
      produtorId: l.produtor_id, produtor: l.produtor, cultivar: l.cultivar,
      total: Number(l.total), vendido: Number(l.vendido), bonificado: Number(l.bonificado),
      pedido: Number(l.pedido), faturado: Number(l.faturado),
      semPedido: Number(l.sem_pedido), aFaturar: Number(l.a_faturar),
      sellout: Number(l.sellout), gdAutomatica: l.gd_automatica, fontePedido: l.fonte_pedido,
    }));
    if (cultivar) linhas = linhas.filter((l) => l.cultivar === String(cultivar).toUpperCase());
    if (sit === 'sem_pedido') linhas = linhas.filter((l) => l.semPedido > 0);
    if (sit === 'a_faturar') linhas = linhas.filter((l) => l.aFaturar > 0);

    const COLUNAS = ['total', 'vendido', 'bonificado', 'pedido', 'faturado', 'semPedido', 'aFaturar', 'sellout'];
    const soma = (ls) => Object.fromEntries(COLUNAS.map((c) => [c, ls.reduce((t, l) => t + l[c], 0)]));
    const comPct = (t) => ({
      ...t,
      pct: Object.fromEntries(COLUNAS.filter((c) => c !== 'total' && c !== 'sellout')
        .map((c) => [c, pct(t[c], t.total)])),
    });

    const porProdutor = new Map();
    for (const l of linhas) {
      if (!porProdutor.has(l.produtorId)) porProdutor.set(l.produtorId, { produtorId: l.produtorId, produtor: l.produtor, produtos: [] });
      porProdutor.get(l.produtorId).produtos.push(l);
    }
    const clientes = [...porProdutor.values()].map((c) => ({ ...c, ...comPct(soma(c.produtos)) }));

    const porCultivar = new Map();
    for (const l of linhas) {
      if (!porCultivar.has(l.cultivar)) porCultivar.set(l.cultivar, []);
      porCultivar.get(l.cultivar).push(l);
    }
    const hibridos = [...porCultivar.entries()].map(([c, ls]) => ({ cultivar: c, ...comPct(soma(ls)) }));

    return {
      safra: s,
      totais: comPct(soma(linhas)),
      clientes,
      hibridos,
      nota: 'Total = vendido + bonificado. Sell-out é estoque do canal já vendido e fica fora do total. '
        + 'Pedido e faturado: onde há pedido oficial da companhia para o cliente + híbrido, vale o oficial; onde não há, vale o pedido lançado aqui.',
    };
  });
}

/* ---------------------------------------------------------- Ajustes de CRM */

export function ajustes(ctx, { safra } = {}) {
  const s = textoObrigatorio(safra, 'safra', 10);
  return comContexto(ctx, async (cx) => {
    const fora = await repo.descartados(cx);
    const itens = [];
    const add = (regra, chave, item) => { if (!fora.has(`${regra}:${chave}`)) itens.push({ regra, chave, ...item }); };

    for (const r of await repo.ajusteVendaSemNegocio(cx, s)) {
      add('venda_sem_negocio', `${r.mov_id}:${r.negocio_id}`, {
        descricao: `${r.mov_codigo} (${Number(r.sacas)} sc ${r.cultivar}) de ${r.produtor} foi lançada fora do negócio ${r.negocio_codigo}, que está aberto`,
        movimentacaoId: r.mov_id, negocioId: r.negocio_id,
        acoes: ['vincular_e_fechar', 'nao_e_a_mesma'],
      });
    }
    // Os dois casos específicos primeiro: quem cai neles não repete no genérico.
    const especificos = new Set();
    for (const r of await repo.ajusteFechadoVendaEmOutroNegocio(cx, s)) {
      especificos.add(r.negocio_id);
      add('fechado_venda_em_outro_negocio', `${r.negocio_id}:${r.mov_id}`, {
        descricao: `${r.negocio_codigo} de ${r.produtor} está fechado sem venda, mas ${r.mov_codigo} (${Number(r.sacas)} sc ${r.cultivar}) está no ${r.outro_codigo}`,
        negocioId: r.negocio_id, movimentacaoId: r.mov_id,
        acoes: ['encerrar_duplicado', 'juntar_aqui', 'reabrir'],
      });
    }
    const tol = Number(await repo.regra(cx, s, 'cruzamento_tolerancia')) || 0.1;
    for (const r of await repo.ajusteFechadoVendaOutroNome(cx, s, tol)) {
      const sem = semelhanca(r.produtor, r.outro_produtor);
      if (r.generico && sem < 0.4) continue;
      especificos.add(r.negocio_id);
      add('fechado_venda_outro_nome', `${r.negocio_id}:${r.mov_id}`, {
        descricao: `${r.negocio_codigo} de ${r.produtor} está fechado sem venda, e ${r.mov_codigo} (${Number(r.sacas)} sc ${r.cultivar}) foi lançada em ${r.outro_produtor}${sem >= 0.4 ? ' — nome parecido' : ''}`,
        negocioId: r.negocio_id, movimentacaoId: r.mov_id, confianca: sem >= 0.4 ? 'alta' : 'media',
        acoes: ['corrigir_cliente', 'nao_e_esta', 'reabrir'],
      });
    }
    for (const r of await repo.ajusteFechadoSemVenda(cx, s)) {
      if (especificos.has(r.negocio_id)) continue;
      add('fechado_sem_venda', r.negocio_id, {
        descricao: r.teve_venda
          ? `${r.negocio_codigo} de ${r.produtor} está fechado, mas a venda foi cancelada`
          : `${r.negocio_codigo} de ${r.produtor} está fechado sem venda registrada`,
        negocioId: r.negocio_id,
        acoes: r.teve_venda ? ['reabrir', 'marcar_perdido', 'registrar_venda'] : ['registrar_venda', 'reabrir'],
      });
    }
    for (const r of await repo.ajusteVendaMenor(cx, s)) {
      add('venda_menor', r.id, {
        descricao: `${r.codigo} de ${r.produtor}: venda de ${Number(r.vinculado_sc)} sc num negócio de ${Number(r.volume)} sc`,
        negocioId: r.id, faltaSc: Number(r.volume) - Number(r.vinculado_sc),
        acoes: ['manter_saldo', 'encerrar_restante'],
      });
    }
    for (const r of await repo.ajusteDuplicadas(cx, s)) {
      add('duplicada', `${r.a_id}:${r.b_id}`, {
        descricao: `${r.a_codigo} e ${r.b_codigo}: ${r.produtor}, ${Number(r.sacas)} sc ${r.cultivar} (${r.tipo}) — possivelmente duplicada`,
        movimentacaoIds: [r.a_id, r.b_id],
        acoes: ['cancelar_uma', 'nao_e_duplicada'],
      });
    }
    for (const r of await repo.ajustePedidoComNegocioAberto(cx, s)) {
      add('pedido_com_negocio_aberto', `${r.negocio_id}:${r.pedido}`, {
        descricao: `${r.produtor} tem pedido ${r.pedido} de ${r.cultivar}, e o negócio ${r.negocio_codigo} segue aberto`,
        negocioId: r.negocio_id,
        acoes: ['registrar_venda', 'nao_e_a_mesma'],
      });
    }
    for (const r of await repo.ajusteFaturadoComNegocioAberto(cx, s)) {
      add('faturado_com_negocio_aberto', `${r.negocio_id}:${r.numero_sap}`, {
        descricao: `A companhia já faturou ${Number(r.faturado)} sc de ${r.cultivar} para ${r.produtor} (pedido ${r.numero_sap}), e o negócio ${r.negocio_codigo} segue aberto`,
        negocioId: r.negocio_id,
        acoes: ['registrar_venda', 'nao_e_a_mesma'],
      });
    }
    for (const r of await repo.ajusteCreditoSemPedido(cx, s)) {
      add('credito_sem_pedido', r.credito_id, {
        descricao: `${r.produtor} tem crédito ${r.etapa} e nenhum pedido na safra`,
        produtorId: r.produtor_id,
        acoes: ['lancar_pedido'],
      });
    }
    for (const r of await repo.ajustePedidoOficialSemCliente(cx, s)) {
      add('pedido_oficial_sem_cliente', r.id, {
        descricao: `Pedido oficial ${r.numero_sap} (${Number(r.sacas)} sc${r.comprador ? `, comprador ${r.comprador}` : ''}${r.canal ? `, canal ${r.canal}` : ''}) não tem cliente`,
        pedidoCiaId: r.id,
        acoes: ['conciliar'],
      });
    }
    return { safra: s, quantos: itens.length, itens };
  });
}

export function descartarAjuste(ctx, corpo = {}) {
  const regra = textoObrigatorio(corpo.regra, 'regra', 40);
  const chave = textoObrigatorio(corpo.chave, 'chave', 200);
  const motivo = corpo.motivo ? textoObrigatorio(corpo.motivo, 'motivo', 300) : null;
  return comContexto(ctx, async (cx) => { await repo.descartar(cx, regra, chave, motivo); return { ok: true }; });
}

/* ------------------------------------------------------- regras da safra */

export const safraValida = (v, campo = 'safra') => {
  const s = String(v ?? '').trim();
  if (!/^\d{2}\/\d{2}$/.test(s)) throw new ErroDeUso('safra deve ser no formato 26/27', campo);
  return s;
};

export function regras(ctx, safra) {
  const s = safraValida(safra);
  return comContexto(ctx, (cx) => repo.regras(cx, s));
}

// Mudança de regra vale daqui para frente: grava uma linha nova, a anterior
// fica no histórico. Só o gestor muda.
export async function mudarRegra(ctx, safra, chave, corpo = {}) {
  soGestor(ctx, 'só o gestor muda as regras da safra');
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const padrao = await repo.existeRegra(cx, chave);
    if (!padrao) throw new NaoEncontrado('regra');
    const valor = corpo.valor;
    // Padrão vazio (meta ainda não definida, por exemplo) aceita número ou vazio.
    if (padrao.valor === null) {
      if (valor !== null && (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0)) throw new ErroDeUso('valor deve ser um número ou vazio', 'valor');
    } else if (valor === undefined || valor === null || typeof valor !== typeof padrao.valor) {
      throw new ErroDeUso(`valor deve ser ${typeof padrao.valor === 'number' ? 'um número' : typeof padrao.valor === 'boolean' ? 'sim ou não' : 'texto'}`, 'valor');
    }
    await repo.gravarRegra(cx, { safra: s, chave, valor, motivo: corpo.motivo ? String(corpo.motivo).slice(0, 300) : null });
    return (await repo.regras(cx, s)).find((r) => r.chave === chave);
  });
}

/* ------------------------------------------- vendedores de revenda e canais */

export function listarVendedores(ctx, parceiroId) {
  if (parceiroId) uuidValido(parceiroId, 'parceiroId');
  return comContexto(ctx, async (cx) => (await repo.vendedores(cx, parceiroId)).map((v) => ({
    id: v.id, parceiroId: v.parceiro_id, canal: v.canal, nome: v.nome, telefone: v.telefone, ativo: v.ativo })));
}

export function criarVendedor(ctx, parceiroId, corpo = {}) {
  const v = {
    parceiroId: uuidValido(parceiroId, 'parceiroId'),
    nome: textoObrigatorio(corpo.nome, 'nome', 80),
    telefone: corpo.telefone ? textoObrigatorio(corpo.telefone, 'telefone', 30) : null,
  };
  return comContexto(ctx, async (cx) => {
    const p = await repo.parceiro(cx, v.parceiroId);
    if (!p) throw new NaoEncontrado('canal');
    if (p.tipo !== 'canal') throw new ErroDeUso('vendedor de revenda é de um canal', 'parceiroId');
    const novo = await repo.criarVendedor(cx, v);
    return { id: novo.id, parceiroId: novo.parceiro_id, nome: novo.nome, telefone: novo.telefone };
  });
}

export function resumoCanais(ctx, f = {}) {
  const safra = safraValida(f.safra);
  return comContexto(ctx, async (cx) => {
    const linhas = await repo.resumoCanais(cx, safra);
    const canais = new Map();
    for (const l of linhas) {
      if (!canais.has(l.canal_id)) canais.set(l.canal_id, { id: l.canal_id, nome: l.canal, generico: l.generico, vendido: 0, bonificado: 0, sellout: 0, clientes: new Map() });
      const c = canais.get(l.canal_id);
      if (!l.produtor_id) continue;
      const v = Number(l.vendido), b = Number(l.bonificado), s = Number(l.sellout);
      c.vendido += v; c.bonificado += b; c.sellout += s;
      if (!c.clientes.has(l.produtor_id)) c.clientes.set(l.produtor_id, { id: l.produtor_id, nome: l.produtor, vendido: 0, bonificado: 0, sellout: 0, produtos: [] });
      const cl = c.clientes.get(l.produtor_id);
      cl.vendido += v; cl.bonificado += b; cl.sellout += s;
      cl.produtos.push({ cultivar: l.cultivar, vendido: v, bonificado: b, sellout: s });
    }
    const ranking = await repo.rankingVendedores(cx, safra);
    const semVendedor = await repo.clientesSemVendedor(cx, safra);
    return {
      canais: [...canais.values()].map((c) => ({ ...c, clientes: [...c.clientes.values()] })),
      ranking: ranking.map((r) => ({ id: r.id, nome: r.nome, canal: r.canal, clientes: r.clientes, vendido: Number(r.vendido) })),
      semVendedor,
    };
  });
}

export function posicaoProdutos(ctx, f = {}) {
  const safra = safraValida(f.safra);
  return comContexto(ctx, async (cx) => (await repo.posicaoProdutos(cx, safra)).map((p) => ({
    cultivar: p.cultivar, vendido: Number(p.vendido), bonificado: Number(p.bonificado), total: Number(p.total),
    pedido: Number(p.pedido), faturado: Number(p.faturado), semPedido: Number(p.sem_pedido), produtos: p.produtos ?? [],
  })));
}
