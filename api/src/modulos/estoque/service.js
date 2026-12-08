import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito, soGestor } from '../../http/erros.js';
import * as repo from './repository.js';
import { textoObrigatorio, umDe, uuidValido, areaValida } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';

// Estoque de canal (sell-in → faturamento → sell-out) e estoque próprio da
// franquia (aquisição → destinação). Nenhum dos dois fica negativo: o que falta
// vira "preciso comprar" ou "necessidade de subir pedido".

const n = (v) => (v === null || v === undefined ? null : Number(v));
const r2 = (v) => Math.round(v * 100) / 100;
const dataOk = (v, campo) => {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ErroDeUso(`${campo} deve ser AAAA-MM-DD`, campo);
  return String(v);
};

/* ------------------------------------------------------------ estoque de canal */

export function posicaoCanais(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const linhas = (await repo.posicaoCanais(cx, s)).map((l) => {
      const entrada = n(l.entrada), baixado = n(l.baixado), pedido = n(l.pedido), faturado = n(l.faturado), atribuido = n(l.atribuido);
      // O que o canal comprou da companhia e ainda não foi atribuído a cliente nem registrado como estoque.
      const naoExplicado = r2(Math.max(faturado - atribuido - entrada, 0));
      const subirPedido = r2(Math.max(atribuido - pedido, 0));
      return { canalId: l.canal_id, canal: l.canal, cultivar: l.cultivar, entrada, baixado, saldo: r2(entrada - baixado), pedido, faturado, atribuido, naoExplicado, subirPedido };
    });
    const porCanal = new Map();
    for (const l of linhas) {
      if (!porCanal.has(l.canalId)) porCanal.set(l.canalId, { canalId: l.canalId, canal: l.canal, produtos: [] });
      porCanal.get(l.canalId).produtos.push(l);
    }
    const canais = [...porCanal.values()].map((c) => ({
      ...c, ...Object.fromEntries(['entrada', 'baixado', 'saldo', 'pedido', 'faturado', 'atribuido', 'naoExplicado', 'subirPedido']
        .map((k) => [k, r2(c.produtos.reduce((t, p) => t + p[k], 0))])),
    }));
    return {
      safra: s, canais,
      nota: 'Estoque do canal é semente já vendida ao canal. Venda fechada no canal com estoque do mesmo híbrido sai daqui (sell-out) e fica fora do vendido; cancelar devolve ao estoque. '
        + '"Não explicado" é faturado ao canal sem cliente nem estoque registrado; "subir pedido" é atribuído a cliente além do pedido.',
    };
  });
}

export function entradasCanal(ctx, { safra, canalId } = {}) {
  const s = safraValida(safra);
  if (canalId) uuidValido(canalId, 'canalId');
  return comContexto(ctx, async (cx) => (await repo.entradas(cx, s, canalId)).map((e) => ({
    id: e.id, canalId: e.canal_id, canal: e.canal, cultivar: e.cultivar, sacas: n(e.sacas), saldo: n(e.saldo), data: e.data,
    origem: e.origem, numeroSap: e.numero_sap, observacao: e.observacao, por: e.por, baixas: e.baixas.map((b) => ({ ...b, sacas: n(b.sacas) })),
  })));
}

export function criarEntradaCanal(ctx, corpo = {}) {
  soGestor(ctx, 'só o gestor registra estoque de canal');
  const e = {
    canalId: uuidValido(corpo.canalId, 'canalId'), safra: safraValida(corpo.safra),
    cultivar: textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase(), sacas: areaValida(corpo.sacas, 'sacas'),
    data: dataOk(corpo.data, 'data'), origem: 'manual', pedidoCiaId: null,
    observacao: corpo.observacao ? textoObrigatorio(corpo.observacao, 'observacao', 300) : null,
  };
  if (e.sacas === null) throw new ErroDeUso('sacas é obrigatório', 'sacas');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`select 1 from parceiro where id = $1 and tipo = 'canal'`, [e.canalId]);
    if (!rows.length) throw new ErroDeUso('canal não encontrado', 'canalId');
    return { id: await repo.criarEntrada(cx, e) };
  });
}

/** Do pedido oficial do canal (sem cliente) para o estoque do canal: o faturado de cada híbrido. */
export function entradaDoPedido(ctx, pedidoCiaId) {
  soGestor(ctx, 'só o gestor registra estoque de canal');
  uuidValido(pedidoCiaId, 'pedidoCiaId');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`
      select pc.canal_id, pc.safra, pc.produtor_id, upper(coalesce(i.hibrido, i.material)) as cultivar, sum(i.faturado_sc) as faturado,
             max(f.data_faturamento) as data
        from pedido_cia pc join pedido_cia_item i on i.pedido_cia_id = pc.id
        left join faturamento_linha f on f.pedido_cia_id = pc.id and f.material = i.material
       where pc.id = $1 group by 1, 2, 3, 4`, [pedidoCiaId]);
    if (!rows.length) throw new NaoEncontrado('pedido oficial');
    if (!rows[0].canal_id) throw new ErroDeUso('o pedido não é de um canal', 'pedidoCiaId');
    if (rows[0].produtor_id) throw new ErroDeUso('o pedido já é de um cliente: não é estoque do canal', 'pedidoCiaId');
    const criadas = [];
    for (const l of rows) {
      if (!(Number(l.faturado) > 0)) continue;
      try {
        criadas.push(await repo.criarEntrada(cx, { canalId: l.canal_id, safra: l.safra, cultivar: l.cultivar, sacas: Number(l.faturado), data: l.data, origem: 'pedido_cia', pedidoCiaId, observacao: null }));
      } catch (e) { if (e.code === '23505') throw new Conflito('esse pedido já virou estoque do canal'); throw e; }
    }
    if (!criadas.length) throw new ErroDeUso('o pedido ainda não tem nada faturado', 'pedidoCiaId');
    return { criadas: criadas.length };
  });
}

export function cancelarEntradaCanal(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const motivo = textoObrigatorio(corpo.motivo, 'motivo', 300);
  return comContexto(ctx, async (cx) => {
    if (!await repo.cancelarEntrada(cx, id, motivo)) throw new Conflito('entrada com baixa ativa não se cancela: cancele antes o sell-out');
    return { ok: true };
  });
}

/* ---------------------------------------------------------- estoque próprio */

const ETAPAS_AQ = ['prevista', 'pedido', 'faturado', 'recebido'];
const SITUACAO = {
  faturado: 'Coberta pelo faturado', futuro: 'Vinculada ao estoque futuro', parcial: 'Cobertura parcial', pendente: 'Venda fechada — aquisição pendente',
};

/**
 * Cobertura de cada destinação. Primeiro o vínculo explícito; depois automático,
 * faturado antes do futuro, por ordem de data. Nunca deixa saldo negativo: o
 * que não cobre vira "preciso comprar".
 */
export function cobertura(aquisicoes, destinacoes, vinculos) {
  const saldo = new Map(); // aquisicaoId → { efetivo, futuro }
  for (const a of aquisicoes) {
    if (a.etapa === 'prevista') continue;
    const fat = Math.min(a.faturado, a.sacas);
    saldo.set(a.id, { cultivar: a.cultivar, efetivo: fat, futuro: a.sacas - fat });
  }
  const cob = new Map(destinacoes.map((d) => [d.id, { efetivo: 0, futuro: 0 }]));
  for (const v of vinculos) {
    const s = saldo.get(v.aquisicaoId), c = cob.get(v.movimentacaoId);
    if (!s || !c) continue;
    const d = destinacoes.find((x) => x.id === v.movimentacaoId);
    const falta = d.sacas - c.efetivo - c.futuro;
    const q = Math.min(v.sacas, s[v.parcela], falta);
    if (q > 0) { s[v.parcela] -= q; c[v.parcela] += q; }
  }
  for (const parcela of ['efetivo', 'futuro']) {
    for (const d of destinacoes) {
      const c = cob.get(d.id);
      let falta = d.sacas - c.efetivo - c.futuro;
      for (const s of saldo.values()) {
        if (falta <= 0) break;
        if (s.cultivar !== d.cultivar || s[parcela] <= 0) continue;
        const q = Math.min(s[parcela], falta);
        s[parcela] -= q; c[parcela] += q; falta -= q;
      }
    }
  }
  const lista = destinacoes.map((d) => {
    const c = cob.get(d.id);
    const coberto = c.efetivo + c.futuro;
    const situacao = coberto <= 0 ? 'pendente' : coberto < d.sacas ? 'parcial' : c.futuro > 0 ? 'futuro' : 'faturado';
    return { ...d, coberturaEfetivo: r2(c.efetivo), coberturaFuturo: r2(c.futuro), semCobertura: r2(d.sacas - coberto), situacao, situacaoNome: SITUACAO[situacao] };
  });
  return { destinacoes: lista, saldo };
}

export function estoqueProprio(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const aqs = (await repo.aquisicoes(cx, s)).map((a) => {
      // Ligada ao oficial, o faturado é o do relatório; sem ele, o que foi informado.
      const faturado = a.pedido_cia_id ? Math.max(n(a.oficial_faturado), n(a.faturado_sc)) : n(a.faturado_sc);
      let etapa = a.etapa;
      if (etapa !== 'recebido' && etapa !== 'prevista' && faturado > 0) etapa = 'faturado';
      if (etapa === 'prevista' && a.pedido_cia_id) etapa = faturado > 0 ? 'faturado' : 'pedido';
      return {
        id: a.id, cultivar: a.cultivar, sacas: n(a.sacas), faturado, etapa, numeroSap: a.numero_sap, pedidoCiaId: a.pedido_cia_id,
        pedidoNumero: a.pedido_numero, precoSc: n(a.preco_sc), data: a.data, observacao: a.observacao,
      };
    });
    const dest = (await repo.destinacoes(cx, s)).map((d) => ({
      id: d.id, codigo: d.codigo, tipo: d.tipo, cultivar: d.cultivar, sacas: n(d.sacas), data: d.data, produtorId: d.produtor_id, produtor: d.produtor, precoSc: n(d.preco_sc),
    }));
    const vincs = (await repo.vinculos(cx, s)).map((v) => ({ id: v.id, aquisicaoId: v.aquisicao_id, movimentacaoId: v.movimentacao_id, parcela: v.parcela, sacas: n(v.sacas) }));
    const { destinacoes: cob, saldo: sobra } = cobertura(aqs, dest, vincs);

    const cultivares = [...new Set([...aqs.map((a) => a.cultivar), ...dest.map((d) => d.cultivar)])].sort();
    const produtos = cultivares.map((c) => {
      const as = aqs.filter((a) => a.cultivar === c);
      const ds = cob.filter((d) => d.cultivar === c);
      const sl = [...sobra.values()].filter((x) => x.cultivar === c);
      const comprado = as.filter((a) => a.etapa !== 'prevista').reduce((t, a) => t + a.sacas, 0);
      const destinado = ds.reduce((t, d) => t + d.sacas, 0);
      const pendencias = ds.filter((d) => d.situacao === 'pendente' || d.situacao === 'parcial').length;
      return {
        cultivar: c, prevista: r2(as.filter((a) => a.etapa === 'prevista').reduce((t, a) => t + a.sacas, 0)),
        comprado: r2(comprado), faturado: r2(as.filter((a) => a.etapa !== 'prevista').reduce((t, a) => t + Math.min(a.faturado, a.sacas), 0)),
        destinado: r2(destinado),
        saldoEfetivo: r2(sl.reduce((t, x) => t + x.efetivo, 0)), saldoFuturo: r2(sl.reduce((t, x) => t + x.futuro, 0)),
        precisoComprar: r2(ds.reduce((t, d) => t + d.semCobertura, 0)),
        pendencias,
        pctComercializado: pendencias || !comprado ? null : r2((destinado / comprado) * 100),
      };
    });
    for (const p of produtos) p.aComercializar = r2(p.saldoEfetivo + p.saldoFuturo);
    const candidatos = [];
    for (const a of aqs.filter((x) => !x.pedidoCiaId)) {
      for (const c of await repo.pedidosCandidatos(cx, s, a.cultivar, a.sacas)) {
        candidatos.push({ aquisicaoId: a.id, cultivar: a.cultivar, pedidoCiaId: c.id, numeroSap: c.numero_sap, comprador: c.comprador, sacas: n(c.sacas), faturado: n(c.faturado_sc) });
      }
    }
    const total = (k) => r2(produtos.reduce((t, p) => t + p[k], 0));
    const pend = produtos.reduce((t, p) => t + p.pendencias, 0);
    return {
      safra: s, aquisicoes: aqs, destinacoes: cob, vinculos: vincs, produtos, candidatos,
      totais: {
        comprado: total('comprado'), faturado: total('faturado'), destinado: total('destinado'), saldoEfetivo: total('saldoEfetivo'),
        saldoFuturo: total('saldoFuturo'), aComercializar: total('aComercializar'), precisoComprar: total('precisoComprar'), prevista: total('prevista'),
        pctComercializado: pend ? null : (total('comprado') ? r2((total('destinado') / total('comprado')) * 100) : null),
        avisoPct: pend ? 'Percentual de comercialização indisponível — conciliação pendente' : null,
      },
      nota: 'Aquisição conta uma vez na contraprestação. Revenda do estoque próprio gera receita da franquia e não gera nova venda Forseed. Compra prevista não é estoque.',
    };
  });
}

function aquisicaoDoCorpo(corpo, parcial = false) {
  const a = {
    safra: parcial ? undefined : safraValida(corpo.safra),
    cultivar: parcial ? undefined : textoObrigatorio(corpo.cultivar, 'cultivar', 60).toUpperCase(),
    sacas: corpo.sacas === undefined ? (parcial ? null : (() => { throw new ErroDeUso('sacas é obrigatório', 'sacas'); })()) : areaValida(corpo.sacas, 'sacas'),
    faturadoSc: corpo.faturadoSc === undefined || corpo.faturadoSc === '' ? (parcial ? null : 0) : Number(corpo.faturadoSc),
    etapa: corpo.etapa === undefined ? (parcial ? null : 'prevista') : umDe(corpo.etapa, ETAPAS_AQ, 'etapa'),
    numeroSap: corpo.numeroSap ? String(corpo.numeroSap).trim().slice(0, 30) : null,
    precoSc: corpo.precoSc === undefined || corpo.precoSc === '' || corpo.precoSc === null ? null : Number(corpo.precoSc),
    data: dataOk(corpo.data, 'data'), observacao: corpo.observacao ? textoObrigatorio(corpo.observacao, 'observacao', 300) : null,
  };
  if (a.faturadoSc !== null && (!Number.isFinite(a.faturadoSc) || a.faturadoSc < 0)) throw new ErroDeUso('faturadoSc inválido', 'faturadoSc');
  if (a.precoSc !== null && (!Number.isFinite(a.precoSc) || a.precoSc < 0)) throw new ErroDeUso('precoSc inválido', 'precoSc');
  return a;
}

export function criarAquisicao(ctx, corpo = {}) {
  soGestor(ctx, 'só o gestor lança aquisição');
  const a = aquisicaoDoCorpo(corpo);
  return comContexto(ctx, async (cx) => {
    // Mesmo número do relatório oficial = mesma aquisição: liga em vez de duplicar.
    a.pedidoCiaId = a.numeroSap ? await repo.pedidoCiaPorNumero(cx, a.numeroSap) : null;
    if (a.pedidoCiaId && a.etapa === 'prevista') a.etapa = 'pedido';
    try { return { id: await repo.criarAquisicao(cx, a), ligadaAoOficial: Boolean(a.pedidoCiaId) }; } catch (e) {
      if (e.code === '23505') throw new Conflito('já existe aquisição com esse número de pedido e híbrido');
      throw e;
    }
  });
}

export function atualizarAquisicao(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const a = aquisicaoDoCorpo(corpo, true);
  const pedidoCiaId = corpo.pedidoCiaId ? uuidValido(corpo.pedidoCiaId, 'pedidoCiaId') : null;
  return comContexto(ctx, async (cx) => {
    if (!await repo.aquisicao(cx, id)) throw new NaoEncontrado('aquisição');
    if (a.numeroSap && !pedidoCiaId) a.pedidoCiaId = await repo.pedidoCiaPorNumero(cx, a.numeroSap);
    if (pedidoCiaId) a.pedidoCiaId = pedidoCiaId;
    await repo.atualizarAquisicao(cx, id, a);
    return { ok: true };
  });
}

export function cancelarAquisicao(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const motivo = textoObrigatorio(corpo.motivo, 'motivo', 300);
  return comContexto(ctx, async (cx) => { if (!await repo.cancelarAquisicao(cx, id, motivo)) throw new NaoEncontrado('aquisição'); return { ok: true }; });
}

export function vincular(ctx, corpo = {}) {
  soGestor(ctx);
  const v = {
    aquisicaoId: uuidValido(corpo.aquisicaoId, 'aquisicaoId'), movimentacaoId: uuidValido(corpo.movimentacaoId, 'movimentacaoId'),
    parcela: umDe(corpo.parcela, ['efetivo', 'futuro'], 'parcela'), sacas: areaValida(corpo.sacas, 'sacas'),
  };
  if (v.sacas === null) throw new ErroDeUso('sacas é obrigatório', 'sacas');
  return comContexto(ctx, async (cx) => {
    const a = await repo.aquisicao(cx, v.aquisicaoId);
    if (!a) throw new NaoEncontrado('aquisição');
    const { rows } = await cx.query(`select upper(cultivar) as cultivar, origem_volume, cancelada_em from movimentacao where id = $1`, [v.movimentacaoId]);
    if (!rows.length || rows[0].cancelada_em) throw new NaoEncontrado('movimentação');
    if (rows[0].origem_volume !== 'estoque_proprio') throw new ErroDeUso('a venda não saiu do estoque próprio', 'movimentacaoId');
    if (rows[0].cultivar !== a.cultivar) throw new ErroDeUso('híbrido diferente da aquisição', 'movimentacaoId');
    return { id: await repo.criarVinculo(cx, v) };
  });
}

export function desvincular(ctx, id) {
  soGestor(ctx);
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => { if (!await repo.removerVinculo(cx, id)) throw new NaoEncontrado('vínculo'); return { ok: true }; });
}
