import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, soGestor } from '../../http/erros.js';
import * as repo from './repository.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';
import { TIPOS } from '../importacao/service.js';
import * as imp from '../importacao/repository.js';
import { numero, data as dataPlanilha, texto } from '../importacao/planilha.js';

// Financeiro da franquia: contraprestação por componente, caixa e despesas.
//
// A contraprestação não é um % único sobre a safra. Cada linha (faturado, a
// faturar, vendido sem pedido) recebe os componentes que ela cumpre, com teto.
// Meta, devolução e critério manual só confirmam depois do fechamento.

const ESTADOS = { confirmado: '✓', a_confirmar: '?', nao_atingido: '○', por_venda: '◐' };
const r2 = (v) => Math.round(v * 100) / 100;
const hojeIso = () => new Date().toISOString().slice(0, 10);
const dataOk = (v, campo, obrigatoria = true) => {
  if (!v) { if (obrigatoria) throw new ErroDeUso(`${campo} é obrigatória`, campo); return null; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ErroDeUso(`${campo} deve ser AAAA-MM-DD`, campo);
  return String(v);
};
const valorOk = (v, campo, obrigatorio = true) => {
  if (v === undefined || v === null || v === '') { if (obrigatorio) throw new ErroDeUso(`${campo} é obrigatório`, campo); return null; }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ErroDeUso(`${campo} inválido`, campo);
  return n;
};

/** Ano civil da safra "26/27" → 2026: a janela abr–dez é desse ano. */
const anoDaSafra = (s) => 2000 + Number(s.slice(0, 2));

/** N-ésimo dia útil (seg–sex) do mês seguinte ao da data. Feriado não entra: o caixa marca "conferir". */
export function diaDePagamento(dataIso, n = 5) {
  const d = new Date(`${dataIso}T12:00:00Z`);
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 12));
  let conta = 0;
  for (;;) {
    const w = x.getUTCDay();
    if (w !== 0 && w !== 6 && ++conta === n) return x.toISOString().slice(0, 10);
    x.setUTCDate(x.getUTCDate() + 1);
  }
}

async function carregarComponentes(cx, safra) {
  let cs = await repo.componentes(cx, safra);
  if (!cs.length) { await repo.semearComponentes(cx, safra); cs = await repo.componentes(cx, safra); }
  return cs.map((c) => ({ ...c, pct: Number(c.pct), meta_pct: c.meta_pct === null ? null : Number(c.meta_pct) }));
}

/** O motor. Devolve componentes com estado, linhas com o % que cada uma cumpre e os totais. */
export async function calcular(cx, safra, hoje = hojeIso()) {
  const cs = (await carregarComponentes(cx, safra)).filter((c) => c.ativo);
  const rg = await repo.regras(cx, safra, ['contra_teto_pct', 'contra_janela_inicio', 'contra_janela_fim', 'meta_sc', 'safra_fechada', 'preco_referencia_sc', 'contra_pagamento_dia_util']);
  const teto = Number(rg.contra_teto_pct ?? 10.5);
  const ano = anoDaSafra(safra);
  const jIni = `${ano}-${rg.contra_janela_inicio ?? '04-01'}`, jFim = `${ano}-${rg.contra_janela_fim ?? '12-31'}`;
  const fechada = rg.safra_fechada === true;
  const metaSc = rg.meta_sc === null || rg.meta_sc === undefined ? null : Number(rg.meta_sc);
  const precoRef = rg.preco_referencia_sc === null || rg.preco_referencia_sc === undefined ? null : Number(rg.preco_referencia_sc);
  const vendido = await repo.vendidoTotal(cx, safra);
  const atingimento = metaSc ? r2((vendido / metaSc) * 100) : null;

  // Estado de cada componente que não depende da linha.
  const estadoGeral = (c) => {
    if (c.tipo === 'base') return { estado: 'confirmado' };
    if (c.tipo === 'janela') return { estado: 'por_venda', nota: `faturado de ${jIni.slice(8)}/${jIni.slice(5, 7)} a ${jFim.slice(8)}/${jFim.slice(5, 7)}/${ano}` };
    if (c.tipo === 'meta') {
      if (metaSc === null) return { estado: 'a_confirmar', nota: 'meta da safra não definida', potencial: true };
      if (atingimento >= c.meta_pct) return { estado: fechada ? 'confirmado' : 'a_confirmar', nota: `${String(atingimento).replace(".", ",")}% da meta` };
      return { estado: fechada ? 'nao_atingido' : 'a_confirmar', nota: `${String(atingimento).replace(".", ",")}% da meta`, potencial: !fechada };
    }
    if (c.tipo === 'devolucao') return { estado: fechada ? 'confirmado' : 'a_confirmar', nota: 'paga depois do vencimento e do fechamento do ciclo' };
    if (c.atingido === false) return { estado: 'nao_atingido' };
    if (c.atingido === true) return { estado: fechada ? 'confirmado' : 'a_confirmar' };
    return { estado: 'a_confirmar', nota: 'o gestor confirma', potencial: true };
  };
  const gerais = new Map(cs.map((c) => [c.codigo, estadoGeral(c)]));

  const precos = await repo.precosDeVenda(cx, safra);
  const precoDe = (l, proprio) => {
    if (proprio !== null && proprio !== undefined && Number(proprio) > 0) return { preco: Number(proprio), estimativa: false };
    const p = precos.get(`${l.produtor_id}:${l.cultivar}`);
    if (p) return { preco: p, estimativa: true };
    if (precoRef !== null) return { preco: precoRef, estimativa: true };
    return { preco: null, estimativa: true };
  };

  const linhas = [];
  const montar = (fonte, l, valor, estimativa, dataLinha) => {
    const comps = cs.map((c) => {
      let { estado, potencial } = gerais.get(c.codigo);
      if (c.tipo === 'janela') {
        if (fonte === 'faturado') estado = dataLinha && dataLinha >= jIni && dataLinha <= jFim ? 'confirmado' : 'nao_atingido';
        else estado = hoje <= jFim ? 'por_venda' : 'nao_atingido';
      }
      return { codigo: c.codigo, pct: c.pct, estado, potencial: Boolean(potencial), quando: c.quando };
    });
    // Teto por linha: soma na ordem do motor e para no teto.
    let acumulado = 0;
    const capado = comps.map((c) => {
      if (c.estado === 'nao_atingido') return { ...c, efetivo: 0 };
      const efetivo = Math.max(Math.min(c.pct, teto - acumulado), 0);
      acumulado += efetivo;
      return { ...c, efetivo };
    });
    const soma = (f) => capado.filter(f).reduce((t, c) => t + c.efetivo, 0);
    const pctConfirmado = fonte === 'faturado' ? soma((c) => c.estado === 'confirmado') : 0;
    const pctProjetado = soma((c) => !c.potencial);
    const pctPotencial = soma(() => true);
    const pctFluxo = fonte === 'faturado' ? soma((c) => c.estado === 'confirmado' && c.quando === 'fluxo') : 0;
    const v = valor === null ? null : r2(valor);
    linhas.push({
      fonte, produtorId: l.produtor_id, produtor: l.produtor ?? '— sem cliente', cultivar: l.cultivar, numeroSap: l.numero_sap ?? null,
      nf: l.nf ?? null, data: dataLinha ?? null, sacas: Number(l.sacas), valor: v, estimativa, semPreco: v === null,
      pct: r2(pctProjetado), pctConfirmado: r2(pctConfirmado),
      confirmado: v === null ? null : r2((v * pctConfirmado) / 100),
      projetado: v === null ? null : r2((v * pctProjetado) / 100),
      potencial: v === null ? null : r2((v * (pctPotencial - pctProjetado)) / 100),
      fluxo: v === null ? null : r2((v * pctFluxo) / 100),
      pagamento: fonte === 'faturado' && dataLinha ? diaDePagamento(dataLinha, Number(rg.contra_pagamento_dia_util ?? 5)) : null,
      componentes: Object.fromEntries(capado.map((c) => [c.codigo, ESTADOS[c.estado]])),
    });
  };

  for (const l of await repo.faturado(cx, safra)) {
    const sacas = Number(l.sacas);
    if (l.receita !== null && Number(l.receita) > 0) montar('faturado', l, Number(l.receita), false, l.data_faturamento?.toISOString?.().slice(0, 10) ?? l.data_faturamento);
    else { const p = precoDe(l, l.preco_sc); montar('faturado', l, p.preco === null ? null : p.preco * sacas, p.estimativa, l.data_faturamento?.toISOString?.().slice(0, 10) ?? l.data_faturamento); }
  }
  for (const l of await repo.aFaturar(cx, safra)) {
    const p = precoDe(l, l.preco_sc);
    montar('a_faturar', l, p.preco === null ? null : p.preco * Number(l.sacas), p.estimativa, null);
  }
  for (const l of await repo.semPedido(cx, safra)) {
    const p = precoDe(l, l.preco_sc);
    montar('sem_pedido', l, p.preco === null ? null : p.preco * Number(l.sacas), l.preco_sc ? false : p.estimativa, null);
  }

  const somar = (campo, f = () => true) => r2(linhas.filter(f).reduce((t, l) => t + (l[campo] ?? 0), 0));
  const recebido = r2((await repo.recebimentos(cx, { safra })).filter((r) => r.origem === 'contraprestacao').reduce((t, r) => t + Number(r.valor), 0));
  const confirmado = somar('confirmado');
  return {
    safra, teto, janela: { inicio: jIni, fim: jFim }, fechada,
    meta: { sc: metaSc, vendido, atingimento },
    componentes: cs.map((c) => ({ codigo: c.codigo, nome: c.nome, pct: c.pct, quando: c.quando, tipo: c.tipo, metaPct: c.meta_pct, atingido: c.atingido, ...gerais.get(c.codigo), simbolo: ESTADOS[gerais.get(c.codigo).estado] })),
    totais: {
      confirmado, projetado: somar('projetado'), potencial: somar('potencial'), recebido,
      aReceber: r2(Math.max(confirmado - recebido, 0)),
      porFonte: Object.fromEntries(['faturado', 'a_faturar', 'sem_pedido'].map((f) => [f, { sacas: somar('sacas', (l) => l.fonte === f), valor: somar('valor', (l) => l.fonte === f), projetado: somar('projetado', (l) => l.fonte === f) }])),
      semPreco: { linhas: linhas.filter((l) => l.semPreco).length, sacas: somar('sacas', (l) => l.semPreco) },
      estimadas: linhas.filter((l) => l.estimativa && !l.semPreco).length,
    },
    linhas,
    nota: 'Confirmado: sobre o faturado, só componentes já cumpridos. Projetado: faturado + a faturar + vendido sem pedido, com o que está a confirmar. '
      + 'Potencial: o que ainda depende de meta definida ou critério do gestor. Linha sem preço fica de fora da soma, não vira zero.',
  };
}

export function contraprestacao(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, (cx) => calcular(cx, s));
}

export function mudarComponente(ctx, codigo, corpo = {}) {
  soGestor(ctx, 'só o gestor muda o motor da contraprestação');
  const s = safraValida(corpo.safra);
  const c = textoObrigatorio(codigo, 'codigo', 40);
  const pct = corpo.pct === undefined ? null : valorOk(corpo.pct, 'pct');
  if (pct !== null && pct > 30) throw new ErroDeUso('pct acima do razoável (30%)', 'pct');
  const ativo = typeof corpo.ativo === 'boolean' ? corpo.ativo : null;
  const mudaAtingido = Object.hasOwn(corpo, 'atingido');
  if (mudaAtingido && corpo.atingido !== null && typeof corpo.atingido !== 'boolean') throw new ErroDeUso('atingido deve ser sim, não ou vazio', 'atingido');
  return comContexto(ctx, async (cx) => {
    await carregarComponentes(cx, s);
    const r = await repo.mudarComponente(cx, s, c, { pct, ativo, mudaAtingido, atingido: corpo.atingido ?? null });
    if (!r) throw new NaoEncontrado('componente');
    return calcular(cx, s);
  });
}

/* --------------------------------------------------------------------- caixa */

function mesesEntre(de, ate) {
  const ms = [];
  const x = new Date(`${de.slice(0, 7)}-01T12:00:00Z`);
  while (x.toISOString().slice(0, 7) <= ate.slice(0, 7)) { ms.push(x.toISOString().slice(0, 7)); x.setUTCMonth(x.getUTCMonth() + 1); }
  return ms;
}

/** Expande a recorrência dentro do período: cada ocorrência é uma linha. */
function ocorrencias(d, de, ate) {
  const ini = d.data.toISOString?.().slice(0, 10) ?? d.data;
  const fim = d.recorrente_ate ? (d.recorrente_ate.toISOString?.().slice(0, 10) ?? d.recorrente_ate) : ate;
  if (d.recorrencia === 'nenhuma') return ini >= de && ini <= ate ? [ini] : [];
  const out = [];
  const x = new Date(`${ini}T12:00:00Z`);
  const passo = d.recorrencia === 'mensal' ? 1 : 12;
  for (let i = 0; i < 400; i++) {
    const s = x.toISOString().slice(0, 10);
    if (s > ate || s > fim) break;
    if (s >= de) out.push(s);
    x.setUTCMonth(x.getUTCMonth() + passo);
  }
  return out;
}

export function caixa(ctx, { de, ate } = {}) {
  const ano = new Date().getUTCFullYear();
  const d0 = dataOk(de, 'de', false) ?? `${ano}-01-01`;
  const d1 = dataOk(ate, 'ate', false) ?? `${ano}-12-31`;
  if (d1 < d0) throw new ErroDeUso('o fim vem antes do início', 'ate');
  const hoje = hojeIso();
  return comContexto(ctx, async (cx) => {
    // A receber: a parte "no fluxo" da contraprestação de cada NF, no dia de pagamento.
    const previstos = new Map();
    for (const s of await repo.safrasComOficial(cx)) {
      const c = await calcular(cx, s, hoje);
      for (const l of c.linhas) {
        if (l.fonte !== 'faturado' || !l.pagamento || l.fluxo === null) continue;
        if (l.pagamento < d0 || l.pagamento > d1) continue;
        const k = l.pagamento;
        if (!previstos.has(k)) previstos.set(k, { data: k, valor: 0, nfs: [], safra: s });
        const p = previstos.get(k); p.valor = r2(p.valor + l.fluxo); if (l.nf) p.nfs.push(l.nf);
      }
    }
    const recs = await repo.recebimentos(cx, { de: d0.slice(0, 8) + '01', ate: d1 });
    const recebidoNoMes = (mes) => recs.filter((r) => r.origem === 'contraprestacao' && (r.data.toISOString?.() ?? r.data).slice(0, 7) === mes)
      .reduce((t, r) => t + Number(r.valor), 0);
    const aReceber = [...previstos.values()].sort((a, b) => a.data.localeCompare(b.data)).map((p) => {
      const rec = r2(recebidoNoMes(p.data.slice(0, 7)));
      let status = p.data > hoje ? 'previsto' : 'atrasado';
      if (rec > 0) status = Math.abs(rec - p.valor) <= p.valor * 0.01 ? 'recebido' : 'conferir';
      return { ...p, recebido: rec, status };
    });

    const despesas = [];
    for (const d of await repo.despesas(cx, { ate: d1 })) {
      for (const quando of ocorrencias(d, d0, d1)) {
        despesas.push({
          id: d.id, data: quando, descricao: d.descricao, categoria: d.categoria, centroCusto: d.centro_custo,
          valor: d.valor === null ? null : Number(d.valor), recorrencia: d.recorrencia, pago: d.recorrencia === 'nenhuma' ? d.pago : quando <= hoje && d.pago,
          aConfirmar: d.valor === null,
        });
      }
    }
    const recebimentos = recs.filter((r) => (r.data.toISOString?.() ?? r.data).slice(0, 10) >= d0).map((r) => ({
      id: r.id, data: (r.data.toISOString?.() ?? r.data).slice(0, 10), valor: Number(r.valor), descricao: r.descricao, origem: r.origem, nf: r.nf, safra: r.safra, por: r.por,
    }));

    const meses = mesesEntre(d0, d1).map((m) => {
      const aRec = r2(aReceber.filter((a) => a.data.startsWith(m) && a.status !== 'recebido').reduce((t, a) => t + a.valor, 0));
      const rec = r2(recebimentos.filter((r) => r.data.startsWith(m)).reduce((t, r) => t + r.valor, 0));
      const desp = r2(despesas.filter((x) => x.data.startsWith(m)).reduce((t, x) => t + (x.valor ?? 0), 0));
      return { mes: m, aReceber: aRec, recebido: rec, despesas: desp, saldo: r2(rec + aRec - desp) };
    });
    let acumulado = 0;
    for (const m of meses) { acumulado = r2(acumulado + m.saldo); m.acumulado = acumulado; }
    const totais = {
      aReceber: r2(meses.reduce((t, m) => t + m.aReceber, 0)),
      recebido: r2(meses.reduce((t, m) => t + m.recebido, 0)),
      despesas: r2(meses.reduce((t, m) => t + m.despesas, 0)),
      despesasAConfirmar: despesas.filter((x) => x.aConfirmar).length,
    };
    totais.saldo = r2(totais.recebido + totais.aReceber - totais.despesas);
    return { de: d0, ate: d1, totais, meses, aReceber, recebimentos, despesas,
      nota: 'Dia de pagamento: 5º dia útil do mês seguinte à NF (regra da safra). Feriado não é contado: se cair num, o status fica "conferir".' };
  });
}

/* --------------------------------------------------- recebimentos e despesas */

export function lancarRecebimento(ctx, corpo = {}) {
  soGestor(ctx);
  const r = {
    data: dataOk(corpo.data, 'data'), valor: valorOk(corpo.valor, 'valor'),
    descricao: textoObrigatorio(corpo.descricao, 'descricao', 200),
    origem: umDe(corpo.origem, ['contraprestacao', 'revenda', 'outro'], 'origem', 'contraprestacao'),
    safra: corpo.safra ? safraValida(corpo.safra) : null, nf: corpo.nf ? String(corpo.nf).slice(0, 20) : null,
  };
  if (r.valor === 0) throw new ErroDeUso('valor deve ser maior que zero', 'valor');
  return comContexto(ctx, (cx) => repo.criarRecebimento(cx, r));
}

export function cancelarRecebimento(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const motivo = textoObrigatorio(corpo.motivo, 'motivo', 300);
  return comContexto(ctx, async (cx) => { if (!await repo.cancelarRecebimento(cx, id, motivo)) throw new NaoEncontrado('recebimento'); return { ok: true }; });
}

function despesaDoCorpo(corpo) {
  const d = {
    data: dataOk(corpo.data, 'data'), descricao: textoObrigatorio(corpo.descricao, 'descricao', 200),
    categoria: textoObrigatorio(corpo.categoria, 'categoria', 60), centroCusto: corpo.centroCusto ? String(corpo.centroCusto).slice(0, 120) : null,
    valor: valorOk(corpo.valor, 'valor', false), recorrencia: umDe(corpo.recorrencia, ['nenhuma', 'mensal', 'anual'], 'recorrencia', 'nenhuma'),
    recorrenteAte: dataOk(corpo.recorrenteAte, 'recorrenteAte', false), pago: corpo.pago === true,
  };
  if (d.recorrenteAte && d.recorrenteAte < d.data) throw new ErroDeUso('a recorrência termina antes de começar', 'recorrenteAte');
  return d;
}

export function lancarDespesa(ctx, corpo = {}) {
  soGestor(ctx);
  const d = despesaDoCorpo(corpo);
  return comContexto(ctx, (cx) => repo.criarDespesa(cx, d));
}

export function atualizarDespesa(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const mudaValor = Object.hasOwn(corpo, 'valor');
  const valor = mudaValor ? valorOk(corpo.valor, 'valor', false) : null;
  return comContexto(ctx, async (cx) => {
    const r = await repo.atualizarDespesa(cx, id, { mudaValor, valor, pago: typeof corpo.pago === 'boolean' ? corpo.pago : null, categoria: corpo.categoria, centroCusto: corpo.centroCusto });
    if (!r) throw new NaoEncontrado('despesa');
    return r;
  });
}

export function cancelarDespesa(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const motivo = textoObrigatorio(corpo.motivo, 'motivo', 300);
  return comContexto(ctx, async (cx) => { if (!await repo.cancelarDespesa(cx, id, motivo)) throw new NaoEncontrado('despesa'); return { ok: true }; });
}

/* ----------------------------------------------- importação de despesas */

TIPOS.despesas = {
  nome: 'Despesas',
  precisaSafra: false,
  sinonimos: {
    data: ['data', 'vencimento', 'dt', 'data pagamento'],
    descricao: ['descricao', 'historico', 'despesa', 'item'],
    categoria: ['categoria', 'conta', 'grupo', 'tipo'],
    centroCusto: ['centro de custo', 'centro custo', 'cc'],
    valor: ['valor', 'valor r', 'total', 'montante'],
    recorrencia: ['recorrencia', 'recorrente', 'frequencia'],
  },
  async preparar(cx, registros) {
    return registros.map((r) => {
      const d = r.dado;
      const rec = String(texto(d.recorrencia) ?? '').toLowerCase();
      const dado = {
        data: dataPlanilha(d.data), descricao: texto(d.descricao), categoria: texto(d.categoria) ?? 'Sem categoria',
        centroCusto: texto(d.centroCusto), valor: numero(d.valor),
        recorrencia: rec.startsWith('mens') ? 'mensal' : rec.startsWith('anu') ? 'anual' : 'nenhuma',
      };
      const base = { numero: r.numero, bruto: r.bruto, dado, chave: `${dado.data}:${dado.descricao}:${dado.valor}` };
      if (!dado.data || !dado.descricao) return { ...base, acao: 'ignorar', motivo: 'linha sem data ou descrição' };
      if (dado.valor !== null && dado.valor < 0) return { ...base, acao: 'ignorar', motivo: 'valor negativo: lance como recebimento' };
      return { ...base, acao: 'criar', motivo: dado.valor === null ? 'sem valor: entra como "a confirmar"' : null };
    });
  },
  async aplicar(cx, i, linhas) {
    let criadas = 0;
    for (const l of linhas) {
      if (l.acao !== 'criar') continue;
      const d = await repo.criarDespesa(cx, { ...l.dado, recorrenteAte: null, pago: false, importacaoId: i.id });
      await imp.efeito(cx, i.id, 'despesa', d.id, 'insert', null);
      criadas++;
    }
    return { despesas: criadas };
  },
};
