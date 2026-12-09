import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, soGestor } from '../../http/erros.js';
import { uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';
import { calcular as calcularContra } from '../financeiro/service.js';
import { lerArquivo, mapearColunas, numero, texto } from '../importacao/planilha.js';

/*
 * Conferência da carga (etapa 11). O gestor sobe o que o CRM antigo mostra,
 * por safra e cliente, e o sistema compara com o que ele calcula:
 *   vendido/bonificado → livro de movimentações (app.clientes_comerciais)
 *   pedido/faturado    → pedido oficial, ou manual quando não há (app.carteira_comercial)
 *   contraprestação    → projetado da contraprestação, por cliente
 * Célula vazia no arquivo não é zero: aquele campo não entra na comparação.
 */

// Ordem importa: a primeira coluna que casa fica com o campo, e um campo mais
// específico ("venda bonificada", "pedido faturado") vem antes do genérico.
const SINONIMOS = {
  safra: ['safra', 'ciclo'],
  documento: ['cpf', 'cnpj', 'cpf cnpj', 'documento'],
  contraprestacao: ['contraprestacao', 'contra prestacao', 'contrap'],
  bonificado: ['bonificado', 'bonificacao', 'bonif'],
  faturado: ['faturado', 'faturamento'],
  pedido: ['pedido', 'pedidos', 'em pedido'],
  vendido: ['vendido', 'venda', 'vendas'],
  cliente: ['cliente', 'produtor', 'nome', 'razao social'],
};
export const CAMPOS = ['vendido', 'bonificado', 'pedido', 'faturado', 'contraprestacao'];
const TOLERANCIA = { vendido: 0.5, bonificado: 0.5, pedido: 0.5, faturado: 0.5, contraprestacao: 1 };
const r2 = (n) => Math.round(n * 100) / 100;
const chave = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function normalizarSafra(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(?:20)?(\d{2})\s*[/\-_. ]\s*(?:20)?(\d{2})$/);
  if (m) return `${m[1]}/${m[2]}`;
  m = s.match(/^20(\d{2})$/);
  if (m) return `${m[1]}/${String((Number(m[1]) + 1) % 100).padStart(2, '0')}`;
  return null;
}

async function calculadoDaSafra(cx, ctx, safra) {
  const nosso = new Map();
  const de = (id, nome) => { if (!nosso.has(id)) nosso.set(id, { produtor: nome, vendido: 0, bonificado: 0, pedido: 0, faturado: 0, contraprestacao: 0 }); return nosso.get(id); };
  for (const c of (await cx.query('select produtor_id, nome, vendido, bonificado from app.clientes_comerciais($1)', [safra])).rows) {
    const x = de(c.produtor_id, c.nome); x.vendido += Number(c.vendido ?? 0); x.bonificado += Number(c.bonificado ?? 0);
  }
  for (const c of (await cx.query('select produtor_id, produtor, sum(pedido) as pedido, sum(faturado) as faturado from app.carteira_comercial($1) group by 1, 2', [safra])).rows) {
    if (!c.produtor_id) continue;
    const x = de(c.produtor_id, c.produtor); x.pedido += Number(c.pedido ?? 0); x.faturado += Number(c.faturado ?? 0);
  }
  let contraAviso = null;
  try {
    const contra = await calcularContra(cx, safra);
    for (const l of contra.linhas) if (l.produtorId && l.projetado !== null) de(l.produtorId, l.produtor).contraprestacao += l.projetado;
  } catch (e) { contraAviso = `contraprestação não calculada: ${e.message}`; }
  return { nosso, contraAviso };
}

async function indiceDeClientes(cx) {
  const { rows } = await cx.query(`
    select c.produtor_id, c.nome, c.apelidos,
           coalesce((select array_agg(d.valor) from produtor_documento d where d.produtor_id = c.produtor_id), '{}') as docs
      from app.clientes_comerciais(null) c`);
  const porNome = new Map(), porDoc = new Map();
  for (const c of rows) {
    for (const n of [c.nome, ...(c.apelidos ?? [])]) { const k = chave(n); if (k && !porNome.has(k)) porNome.set(k, c); }
    for (const d of c.docs) porDoc.set(d, c);
  }
  return { porNome, porDoc };
}

export async function conferir(ctx, buf, { safra, nome } = {}) {
  soGestor(ctx, 'só o gestor confere a carga');
  if (!buf?.length) throw new ErroDeUso('mande o arquivo (CSV ou .xlsx) com os totais do CRM antigo', 'arquivo');
  const padrao = safra ? safraValida(safra) : null;
  const { mapa, registros } = mapearColunas(await lerArquivo(buf), SINONIMOS);
  if (mapa.cliente === undefined && mapa.documento === undefined) throw new ErroDeUso('a planilha precisa de uma coluna de cliente (nome ou CPF/CNPJ)', 'arquivo');
  const campos = CAMPOS.filter((c) => mapa[c] !== undefined);
  if (!campos.length) throw new ErroDeUso(`a planilha precisa de ao menos uma coluna para comparar: ${CAMPOS.join(', ')}`, 'arquivo');
  if (mapa.safra === undefined && !padrao) throw new ErroDeUso('a planilha não tem coluna de safra: escolha a safra', 'safra');

  return comContexto(ctx, async (cx) => {
    const idx = await indiceDeClientes(cx);
    const semSafra = [], semCliente = [];
    const porSafra = new Map(); // safra → Map(chaveCliente → linha)
    for (const r of registros) {
      const s = mapa.safra !== undefined ? normalizarSafra(r.dado.safra) ?? padrao : padrao;
      if (!s) { semSafra.push({ numero: r.numero, valor: texto(r.dado.safra) }); continue; }
      const doc = String(r.dado.documento ?? '').replace(/\D/g, '');
      const nomeArq = texto(r.dado.cliente) ?? (doc || null);
      const c = (doc && idx.porDoc.get(doc)) || idx.porNome.get(chave(r.dado.cliente)) || null;
      if (!porSafra.has(s)) porSafra.set(s, new Map());
      const k = c ? c.produtor_id : `?${chave(nomeArq)}`;
      const m = porSafra.get(s);
      if (!m.has(k)) m.set(k, { cliente: nomeArq, produtorId: c?.produtor_id ?? null, produtor: c?.nome ?? null, linhas: [], crm: {} });
      const l = m.get(k); l.linhas.push(r.numero);
      for (const f of campos) {
        const v = numero(r.dado[f]);
        if (v !== null) l.crm[f] = (l.crm[f] ?? 0) + v;
      }
      if (!c) semCliente.push({ numero: r.numero, safra: s, cliente: nomeArq });
    }

    const resultado = [];
    let iguais = 0, diferentes = 0;
    for (const [s, m] of [...porSafra].sort(([a], [b]) => a.localeCompare(b))) {
      const { nosso, contraAviso } = await calculadoDaSafra(cx, ctx, s);
      const totais = Object.fromEntries(campos.map((f) => [f, { crm: 0, nosso: 0, n: 0 }]));
      const linhas = [];
      for (const l of m.values()) {
        const n = l.produtorId ? nosso.get(l.produtorId) : null;
        const cmp = {};
        let ok = true;
        for (const f of campos) {
          const crm = l.crm[f] ?? null;
          const nv = r2(n?.[f] ?? 0);
          totais[f].nosso += nv;
          if (crm === null) { cmp[f] = { crm: null, nosso: nv, dif: null, ok: null }; continue; }
          const dif = r2(nv - crm);
          const bate = Math.abs(dif) <= TOLERANCIA[f];
          if (!bate) ok = false;
          cmp[f] = { crm: r2(crm), nosso: nv, dif, ok: bate };
          totais[f].crm += crm; totais[f].n++;
        }
        if (!l.produtorId) ok = false;
        ok ? iguais++ : diferentes++;
        linhas.push({ ...l, campos: cmp, ok });
      }
      const noArquivo = new Set([...m.values()].map((l) => l.produtorId).filter(Boolean));
      const soNoColheit = [...nosso].filter(([id, v]) => !noArquivo.has(id) && campos.some((f) => Math.abs(v[f]) > TOLERANCIA[f]))
        .map(([id, v]) => ({ produtorId: id, produtor: v.produtor, ...Object.fromEntries(campos.map((f) => [f, r2(v[f])])) }));
      // O total do colheit.ai soma também quem só está nele; campo que o arquivo
      // deixou vazio na safra inteira não tem total do CRM para comparar.
      for (const v of soNoColheit) for (const f of campos) totais[f].nosso += v[f];
      for (const f of campos) {
        const { n, crm, nosso: nv } = totais[f];
        totais[f] = n ? { crm: r2(crm), nosso: r2(nv), dif: r2(nv - crm) } : { crm: null, nosso: r2(nv), dif: null };
      }
      linhas.sort((a, b) => Number(a.ok) - Number(b.ok) || String(a.produtor ?? a.cliente).localeCompare(String(b.produtor ?? b.cliente)));
      resultado.push({ safra: s, totais, linhas, soNoColheit, aviso: campos.includes('contraprestacao') ? contraAviso : null });
    }
    const resumo = {
      linhas: registros.length, clientes: iguais + diferentes, iguais, diferentes,
      semCliente: semCliente.length, semSafra: semSafra.length,
      soNoColheit: resultado.reduce((t, x) => t + x.soNoColheit.length, 0),
    };
    const safras = resultado.map((x) => x.safra);
    const corpo = { campos, colunas: Object.keys(mapa), safras: resultado, semCliente, semSafra };
    const { rows: [g] } = await cx.query(`
      insert into conferencia (tenant_id, arquivo, safras, resumo, resultado, criado_por)
      values (app.tenant_atual(), $1, $2, $3, $4, app.usuario_atual()) returning id, criado_em`,
    [nome ? String(nome).slice(0, 120) : null, safras, resumo, corpo]);
    return { id: g.id, criadoEm: g.criado_em, arquivo: nome ?? null, resumo, ...corpo };
  });
}

export function listar(ctx) {
  soGestor(ctx, 'só o gestor vê as conferências');
  return comContexto(ctx, async (cx) => (await cx.query(`
    select c.id, c.arquivo, c.safras, c.resumo, c.criado_em as "criadoEm", u.nome as por
      from conferencia c left join usuario u on u.id = c.criado_por order by c.criado_em desc limit 50`)).rows);
}

export function obter(ctx, id) {
  soGestor(ctx, 'só o gestor vê as conferências');
  return comContexto(ctx, async (cx) => {
    const { rows: [c] } = await cx.query('select * from conferencia where id = $1', [uuidValido(id, 'id')]);
    if (!c) throw new NaoEncontrado('conferência não encontrada');
    return { id: c.id, criadoEm: c.criado_em, arquivo: c.arquivo, resumo: c.resumo, ...c.resultado };
  });
}
