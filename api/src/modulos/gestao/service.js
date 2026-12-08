import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, soGestor } from '../../http/erros.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';
import { calcular as calcularContra } from '../financeiro/service.js';
import * as finRepo from '../financeiro/repository.js';

// Equipe (colaboradores e custos), comissão e rentabilidade da franquia.
// Tudo aqui é do gestor: salário, custo e comissão dos outros não aparecem
// para consultor nem promotor.

const r2 = (n) => Math.round(n * 100) / 100;
const numOuNulo = (v, campo) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ErroDeUso(`${campo} inválido`, campo);
  return n;
};
const dataOuNula = (v, campo) => {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ErroDeUso(`${campo} inválida`, campo);
  return String(v);
};

/* -------------------------------------------------------------- colaborador */

const fmtColab = (c, custos = []) => {
  const meus = custos.filter((x) => x.colaborador_id === c.id).map((x) => ({ id: x.id, item: x.item, valor: x.valor === null ? null : Number(x.valor), recorrencia: x.recorrencia }));
  return {
    id: c.id, nome: c.nome, cargo: c.cargo, centroCusto: c.centro_custo, usuarioId: c.usuario_id, usuario: c.usuario ?? null, ativo: c.ativo,
    custos: meus, custoAnual: r2(meus.reduce((t, x) => t + anual(x), 0)), incompleto: meus.some((x) => x.valor === null) || !meus.length,
  };
};
const anual = (x) => (x.valor === null ? 0 : x.recorrencia === 'mensal' ? x.valor * 12 : x.valor);

async function lerEquipe(cx) {
  const { rows } = await cx.query('select c.*, u.nome usuario from colaborador c left join usuario u on u.id = c.usuario_id order by c.ativo desc, c.nome');
  const { rows: custos } = await cx.query('select * from colaborador_custo order by criado_em');
  return rows.map((c) => fmtColab(c, custos));
}

export function equipe(ctx) {
  soGestor(ctx, 'só o gestor vê custos da equipe');
  return comContexto(ctx, lerEquipe);
}

function camposColab(corpo, parcial) {
  const c = {};
  const tem = (k) => !parcial || Object.hasOwn(corpo, k);
  if (tem('nome')) c.nome = textoObrigatorio(corpo.nome, 'nome', 120);
  if (tem('cargo')) c.cargo = corpo.cargo ? String(corpo.cargo).slice(0, 80) : null;
  if (tem('centroCusto')) c.centro_custo = corpo.centroCusto ? String(corpo.centroCusto).slice(0, 160) : null;
  if (tem('usuarioId')) c.usuario_id = corpo.usuarioId ? uuidValido(corpo.usuarioId, 'usuarioId') : null;
  if (Object.hasOwn(corpo, 'ativo')) c.ativo = !!corpo.ativo;
  return c;
}

export function criarColaborador(ctx, corpo = {}) {
  soGestor(ctx);
  const c = camposColab(corpo, false);
  c.centro_custo ??= `Franquia › Operação Comercial › ${c.nome}`;
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`insert into colaborador (tenant_id, nome, cargo, centro_custo, usuario_id) values (app.tenant_atual(), $1, $2, $3, $4) returning id`,
      [c.nome, c.cargo, c.centro_custo, c.usuario_id]);
    for (const x of Array.isArray(corpo.custos) ? corpo.custos : []) await inserirCusto(cx, rows[0].id, x);
    return (await lerEquipe(cx)).find((e) => e.id === rows[0].id);
  });
}

export function atualizarColaborador(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const c = camposColab(corpo, true);
  return comContexto(ctx, async (cx) => {
    const chaves = Object.keys(c);
    if (chaves.length) {
      const { rowCount } = await cx.query(`update colaborador set ${chaves.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...chaves.map((k) => c[k])]);
      if (!rowCount) throw new NaoEncontrado('colaborador');
    }
    return (await lerEquipe(cx)).find((e) => e.id === id) ?? (() => { throw new NaoEncontrado('colaborador'); })();
  });
}

async function inserirCusto(cx, colaboradorId, x) {
  await cx.query('insert into colaborador_custo (tenant_id, colaborador_id, item, valor, recorrencia) values (app.tenant_atual(), $1, $2, $3, $4)',
    [colaboradorId, textoObrigatorio(x.item, 'item', 80), numOuNulo(x.valor, 'valor'), umDe(x.recorrencia, ['mensal', 'anual', 'unica'], 'recorrencia', 'mensal')]);
}

export function adicionarCusto(ctx, colaboradorId, corpo = {}) {
  soGestor(ctx);
  uuidValido(colaboradorId, 'colaboradorId');
  return comContexto(ctx, async (cx) => {
    await inserirCusto(cx, colaboradorId, corpo);
    return (await lerEquipe(cx)).find((e) => e.id === colaboradorId);
  });
}

export function atualizarCusto(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('update colaborador_custo set valor = $2 where id = $1 returning colaborador_id', [id, numOuNulo(corpo.valor, 'valor')]);
    if (!rows[0]) throw new NaoEncontrado('custo');
    return (await lerEquipe(cx)).find((e) => e.id === rows[0].colaborador_id);
  });
}

export function removerCusto(ctx, id) {
  soGestor(ctx);
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('delete from colaborador_custo where id = $1 returning colaborador_id', [id]);
    if (!rows[0]) throw new NaoEncontrado('custo');
    return (await lerEquipe(cx)).find((e) => e.id === rows[0].colaborador_id);
  });
}

/* ----------------------------------------------------------------- comissão */

const fmtRegra = (r) => ({
  id: r.id, safra: r.safra, colaboradorId: r.colaborador_id, colaborador: r.colaborador ?? null, valorSc: Number(r.valor_sc), produtos: r.produtos,
  vigenciaInicio: r.vigencia_inicio, vigenciaFim: r.vigencia_fim, gatilho: r.gatilho, bonificacaoGera: r.bonificacao_gera, sellout: r.sellout, ativo: r.ativo,
});

export function regrasComissao(ctx, { safra } = {}) {
  soGestor(ctx);
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => (await cx.query(`
    select r.*, c.nome colaborador from comissao_regra r left join colaborador c on c.id = r.colaborador_id where r.safra = $1 order by r.criado_em`, [s])).rows.map(fmtRegra));
}

export function criarRegraComissao(ctx, corpo = {}) {
  soGestor(ctx);
  const s = safraValida(corpo.safra);
  const valor = numOuNulo(corpo.valorSc, 'valorSc');
  if (valor === null) throw new ErroDeUso('valor por saca é obrigatório', 'valorSc');
  const produtos = Array.isArray(corpo.produtos) && corpo.produtos.length ? corpo.produtos.map((p) => String(p).trim().toUpperCase()).filter(Boolean) : null;
  return comContexto(ctx, async (cx) => fmtRegra((await cx.query(`
    insert into comissao_regra (tenant_id, safra, colaborador_id, valor_sc, produtos, vigencia_inicio, vigencia_fim, gatilho, bonificacao_gera, sellout)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`, [
    s, corpo.colaboradorId ? uuidValido(corpo.colaboradorId, 'colaboradorId') : null, valor, produtos,
    dataOuNula(corpo.vigenciaInicio, 'vigenciaInicio'), dataOuNula(corpo.vigenciaFim, 'vigenciaFim'),
    umDe(corpo.gatilho, ['faturamento', 'venda'], 'gatilho', 'faturamento'), !!corpo.bonificacaoGera,
    umDe(corpo.sellout, ['se_canal_nao_gerou', 'nao', 'sempre'], 'sellout', 'se_canal_nao_gerou'),
  ])).rows[0]));
}

export function desativarRegraComissao(ctx, id) {
  soGestor(ctx);
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('update comissao_regra set ativo = false where id = $1 returning *', [id]);
    if (!rows[0]) throw new NaoEncontrado('regra');
    return fmtRegra(rows[0]);
  });
}

/**
 * Comissão da safra, linha a linha.
 *
 * Quem vendeu: os vendedores da movimentação (com a participação); sem nenhum
 * marcado, quem lançou. Regra: a do colaborador antes da geral; produto e
 * vigência têm de casar. Gatilho faturamento: só a parte já faturada no
 * relatório oficial, distribuída do lançamento mais antigo para o mais novo
 * por cliente + híbrido. Sell-out "se a venda ao canal não gerou": conta
 * quando o estoque baixado veio de pedido da companhia ao canal (a franquia
 * não ganhou nada na entrada); estoque lançado à mão pela franquia é venda
 * dela ao canal, que já comissionou.
 */
export async function calcularComissao(cx, safra) {
  const { rows: regras } = await cx.query(`select r.*, c.usuario_id from comissao_regra r left join colaborador c on c.id = r.colaborador_id where r.safra = $1 and r.ativo`, [safra]);
  const { rows: movs } = await cx.query(`
    select m.id, m.codigo, m.tipo, m.origem_volume, m.produtor_id, p.nome produtor, m.cultivar, m.sacas, m.data, m.por_usuario,
           coalesce((select json_agg(json_build_object('u', v.usuario_id, 'p', v.participacao)) from movimentacao_vendedor v where v.movimentacao_id = m.id), '[]') vendedores,
           (select bool_and(e.origem = 'pedido_cia') from estoque_canal_baixa b join estoque_canal_entrada e on e.id = b.entrada_id where b.movimentacao_id = m.id) estoque_da_cia
      from movimentacao m join produtor p on p.id = m.produtor_id
     where m.safra = $1 and m.cancelada_em is null order by m.data, m.criado_em`, [safra]);
  const { rows: usuarios } = await cx.query('select id, nome from usuario');
  const nomeDe = new Map(usuarios.map((u) => [u.id, u.nome]));

  const faturado = new Map();
  for (const f of await finRepo.faturado(cx, safra)) {
    if (!f.produtor_id) continue;
    const k = `${f.produtor_id}:${f.cultivar}`;
    faturado.set(k, (faturado.get(k) ?? 0) + Number(f.sacas));
  }

  const porUsuario = new Map();
  const semRegra = [];
  for (const m of movs) {
    const vendedores = m.vendedores.length ? m.vendedores.map((v) => ({ u: v.u, p: Number(v.p) })) : (m.por_usuario ? [{ u: m.por_usuario, p: 100 }] : []);
    const sellout = m.tipo === 'sellout' || m.origem_volume === 'estoque_canal';
    // A parte faturada desta movimentação (consumida uma vez, por ordem de data).
    const k = `${m.produtor_id}:${m.cultivar}`;
    const disp = faturado.get(k) ?? 0;
    const fat = sellout ? Number(m.sacas) : Math.min(disp, Number(m.sacas));
    if (!sellout && ['venda', 'gd'].includes(m.tipo)) faturado.set(k, disp - fat);

    for (const v of vendedores) {
      const casa = (r) => (!r.produtos || r.produtos.includes(m.cultivar))
        && (!r.vigencia_inicio || m.data >= r.vigencia_inicio) && (!r.vigencia_fim || m.data <= r.vigencia_fim);
      const regra = regras.find((r) => r.usuario_id === v.u && casa(r)) ?? regras.find((r) => !r.colaborador_id && casa(r));
      if (!regra) { semRegra.push({ codigo: m.codigo, usuario: nomeDe.get(v.u) ?? '—' }); continue; }
      let base = regra.gatilho === 'venda' ? Number(m.sacas) : fat;
      let motivo = regra.gatilho === 'faturamento' && fat < Number(m.sacas) ? `${r2(Number(m.sacas) - fat)} sc ainda não faturadas` : null;
      if (m.tipo === 'bonificacao' && !regra.bonificacao_gera) { base = 0; motivo = 'bonificação não gera comissão'; }
      if (m.tipo === 'bonificacao' && regra.bonificacao_gera) base = Number(m.sacas);
      if (sellout) {
        const conta = regra.sellout === 'sempre' || (regra.sellout === 'se_canal_nao_gerou' && m.estoque_da_cia !== false);
        if (!conta) { base = 0; motivo = regra.sellout === 'nao' ? 'sell-out não gera comissão' : 'a venda ao canal já gerou'; }
      }
      const sacas = r2((base * v.p) / 100);
      const linha = { movimentacaoId: m.id, codigo: m.codigo, data: m.data, produtor: m.produtor, cultivar: m.cultivar, tipo: sellout ? 'sellout' : m.tipo,
        sacasLancadas: Number(m.sacas), participacao: v.p, sacasComissao: sacas, valorSc: Number(regra.valor_sc), valor: r2(sacas * Number(regra.valor_sc)), gatilho: regra.gatilho, motivo };
      const u = porUsuario.get(v.u) ?? { usuarioId: v.u, nome: nomeDe.get(v.u) ?? '—', sacas: 0, valor: 0, linhas: [] };
      u.sacas = r2(u.sacas + sacas); u.valor = r2(u.valor + linha.valor); u.linhas.push(linha);
      porUsuario.set(v.u, u);
    }
  }
  const lista = [...porUsuario.values()].sort((a, b) => b.valor - a.valor);
  return { safra, total: r2(lista.reduce((t, u) => t + u.valor, 0)), porUsuario: lista, semRegra, regras: regras.length };
}

export function comissao(ctx, { safra } = {}) {
  soGestor(ctx, 'só o gestor vê a comissão da equipe');
  const s = safraValida(safra);
  return comContexto(ctx, (cx) => calcularComissao(cx, s));
}

/* ------------------------------------------------------------- rentabilidade */

/**
 * Receita (contraprestação projetada) contra custos (equipe no ano, comissão
 * da safra, despesas lançadas no ano da safra). Saca é a unidade: ponto de
 * equilíbrio em sacas, cenários em sacas, sensibilidade em volume × preço.
 * `volumeSc` e `receitaSc` na consulta são o simulador.
 */
export function rentabilidade(ctx, { safra, volumeSc, receitaSc } = {}) {
  soGestor(ctx, 'só o gestor vê a rentabilidade');
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const contra = await calcularContra(cx, s);
    const eq = await lerEquipe(cx);
    const com = await calcularComissao(cx, s);
    const ano = 2000 + Number(s.slice(0, 2));
    const { rows: [desp] } = await cx.query(`
      select coalesce(sum(case recorrencia when 'mensal' then valor * 12 else valor end), 0) total, count(*) filter (where valor is null)::int sem_valor
        from despesa where cancelada_em is null and extract(year from data) = $1`, [ano]);
    const { rows: [pipe] } = await cx.query(`
      select coalesce(sum(ponderado), 0) ponderado from app.clientes_comerciais($1)`, [s]);

    const vendido = Number(contra.meta.vendido) || 0;
    const receita = contra.totais.projetado; // já inclui o faturado confirmado
    const porSc = vendido > 0 ? r2(receita / vendido) : null;
    const custos = {
      equipe: r2(eq.filter((e) => e.ativo).reduce((t, e) => t + e.custoAnual, 0)),
      comissoes: com.total,
      despesas: r2(Number(desp.total)),
    };
    custos.total = r2(custos.equipe + custos.comissoes + custos.despesas);
    const incompleto = eq.filter((e) => e.ativo && e.incompleto).map((e) => e.nome);
    const resultado = r2(receita - custos.total);
    const resultadoCom = (sc, rsc = porSc) => (rsc === null ? null : r2(sc * rsc - custos.total));
    const cenarios = [
      { nome: 'Vendido', sc: vendido },
      { nome: 'Vendido + pipeline ponderado', sc: r2(vendido + Number(pipe.ponderado)) },
      ...(contra.meta.sc ? [{ nome: 'Meta da safra', sc: contra.meta.sc }] : []),
    ].map((c) => ({ ...c, resultado: resultadoCom(c.sc) }));
    const sensibilidade = porSc === null ? [] : [-20, -10, 0, 10, 20].map((dv) => ({
      volume: dv, linhas: [-10, 0, 10].map((dp) => ({ preco: dp, resultado: resultadoCom(vendido * (1 + dv / 100), porSc * (1 + dp / 100)) })),
    }));
    const sv = numOuNulo(volumeSc, 'volumeSc'), sr = numOuNulo(receitaSc, 'receitaSc');
    return {
      safra: s,
      receita: { projetada: r2(receita), confirmada: contra.totais.confirmado, porSc, semPreco: contra.totais.semPreco },
      custos, orcamentoIncompleto: incompleto, despesasSemValor: desp.sem_valor,
      resultado, margem: receita > 0 ? r2((resultado / receita) * 100) : null, viavel: resultado >= 0,
      pontoEquilibrioSc: porSc ? Math.ceil(custos.total / porSc) : null,
      planejadoRealizado: { metaSc: contra.meta.sc, vendidoSc: vendido, atingimento: contra.meta.atingimento },
      cenarios, sensibilidade,
      simulacao: sv !== null || sr !== null ? { volumeSc: sv ?? vendido, receitaSc: sr ?? porSc, resultado: resultadoCom(sv ?? vendido, sr ?? porSc) } : null,
      nota: 'Receita = contraprestação projetada (faturado + a faturar + vendido sem pedido). Custos: equipe no ano, comissão da safra e despesas do ano. Item sem valor não vira zero: marca o orçamento como incompleto.',
    };
  });
}
