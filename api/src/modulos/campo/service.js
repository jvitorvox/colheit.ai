import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado } from '../../http/erros.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';

// Agro Field dentro do caderno: ensaios (comparativos de híbrido) e análises
// de solo. Número que não foi medido fica vazio — não vira zero.

const r2 = (n) => Math.round(n * 100) / 100;
const num = (v, campo, { min = 0, max = Infinity } = {}) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) throw new ErroDeUso(`${campo} fora do intervalo`, campo);
  return n;
};
const data = (v, campo, obrigatoria = false) => {
  if (!v) { if (obrigatoria) throw new ErroDeUso(`${campo} é obrigatória`, campo); return null; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ErroDeUso(`${campo} inválida`, campo);
  return String(v);
};
const ehGestor = (ctx) => !ctx.usuario || ctx.papel === 'gestor';

async function produtorVisivel(cx, id) {
  const { rows } = await cx.query('select 1 from produtor where id = $1', [uuidValido(id, 'produtorId')]);
  if (!rows.length) throw new ErroDeUso('produtor não está na carteira', 'produtorId');
}
async function talhaoDoProdutor(cx, talhaoId, produtorId) {
  if (!talhaoId) return null;
  const { rows } = await cx.query(`select t.id from talhao t join produtor_propriedade pp on pp.propriedade_id = t.propriedade_id where t.id = $1 and pp.produtor_id = $2`,
    [uuidValido(talhaoId, 'talhaoId'), produtorId]);
  if (!rows.length) throw new ErroDeUso('talhão não é deste produtor', 'talhaoId');
  return rows[0].id;
}

/* ------------------------------------------------------------------ ensaio */

/** O que falta para o comparativo valer (protocolo do promotor). */
function faltando(e, trats) {
  const f = [];
  if (!e.talhao_id) f.push('talhão');
  if (new Set(trats.map((t) => t.cultivar)).size < 2) f.push('os dois híbridos');
  if (!e.manejo) f.push('manejo');
  if (!e.semeadura_acompanhada) f.push('semeadura acompanhada');
  if (!e.identificacao_fisica) f.push('identificação física');
  return f;
}

function fmtEnsaio(e, trats) {
  const meus = trats.filter((t) => t.ensaio_id === e.id);
  const test = meus.find((t) => t.testemunha && t.produtividade_sc_ha !== null);
  const falta = e.tipo === 'comparativo' ? faltando(e, meus) : [];
  return {
    id: e.id, produtorId: e.produtor_id, produtor: e.produtor, talhaoId: e.talhao_id, talhao: e.talhao, gdAreaId: e.gd_area_id, safra: e.safra,
    nome: e.nome, tipo: e.tipo, manejo: e.manejo, plantio: e.plantio, semeaduraAcompanhada: e.semeadura_acompanhada, identificacaoFisica: e.identificacao_fisica,
    status: e.status, observacao: e.observacao, por: e.por ?? null, valido: !falta.length, faltando: falta,
    tratamentos: meus.map((t) => {
      const prod = t.produtividade_sc_ha === null ? null : Number(t.produtividade_sc_ha);
      const ref = test && !t.testemunha ? Number(test.produtividade_sc_ha) : null;
      return {
        id: t.id, cultivar: t.cultivar, marca: t.marca, testemunha: t.testemunha, areaHa: t.area_ha === null ? null : Number(t.area_ha),
        populacao: t.populacao === null ? null : Number(t.populacao), produtividadeScHa: prod, umidadePct: t.umidade_pct === null ? null : Number(t.umidade_pct),
        // Diferença para a testemunha só existe quando os dois foram colhidos.
        difScHa: prod !== null && ref !== null ? r2(prod - ref) : null, difPct: prod !== null && ref ? r2(((prod - ref) / ref) * 100) : null,
      };
    }),
  };
}

const SQL_ENSAIO = `select e.*, p.nome produtor, t.nome talhao, u.nome por from ensaio e join produtor p on p.id = e.produtor_id
  left join talhao t on t.id = e.talhao_id left join usuario u on u.id = e.por_usuario`;

export function ensaios(ctx, { safra, produtorId } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`${SQL_ENSAIO} where e.safra = $1 and ($2::uuid is null or e.produtor_id = $2) and e.status <> 'cancelado' order by e.criado_em desc`,
      [s, produtorId ? uuidValido(produtorId, 'produtorId') : null]);
    const { rows: trats } = rows.length ? await cx.query('select * from ensaio_tratamento where ensaio_id = any($1) order by testemunha desc, cultivar', [rows.map((r) => r.id)]) : { rows: [] };
    const lista = rows.map((e) => fmtEnsaio(e, trats));
    return { safra: s, ensaios: lista, validos: lista.filter((e) => e.tipo === 'comparativo' && e.valido).length };
  });
}

function tratamento(t, i) {
  return {
    cultivar: textoObrigatorio(t.cultivar, `tratamentos[${i}].cultivar`, 60).toUpperCase(), marca: t.marca ? String(t.marca).slice(0, 60) : null, testemunha: !!t.testemunha,
    area: num(t.areaHa, 'areaHa'), pop: num(t.populacao, 'populacao'), prod: num(t.produtividadeScHa, 'produtividadeScHa', { max: 400 }), umid: num(t.umidadePct, 'umidadePct', { max: 100 }),
    obs: t.observacao ? String(t.observacao).slice(0, 300) : null,
  };
}

async function gravarTratamentos(cx, ensaioId, lista) {
  const ts = (Array.isArray(lista) ? lista : []).map(tratamento);
  if (ts.filter((t) => t.testemunha).length > 1) throw new ErroDeUso('só uma testemunha por ensaio', 'tratamentos');
  await cx.query('delete from ensaio_tratamento where ensaio_id = $1', [ensaioId]);
  for (const t of ts) {
    await cx.query(`insert into ensaio_tratamento (tenant_id, ensaio_id, cultivar, marca, testemunha, area_ha, populacao, produtividade_sc_ha, umidade_pct, observacao)
                    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`, [ensaioId, t.cultivar, t.marca, t.testemunha, t.area, t.pop, t.prod, t.umid, t.obs]);
  }
}

async function lerEnsaio(cx, id) {
  const { rows } = await cx.query(`${SQL_ENSAIO} where e.id = $1`, [id]);
  if (!rows[0]) throw new NaoEncontrado('ensaio');
  const { rows: trats } = await cx.query('select * from ensaio_tratamento where ensaio_id = $1 order by testemunha desc, cultivar', [id]);
  return fmtEnsaio(rows[0], trats);
}

export function criarEnsaio(ctx, corpo = {}) {
  const s = safraValida(corpo.safra);
  return comContexto(ctx, async (cx) => {
    await produtorVisivel(cx, corpo.produtorId);
    const talhao = await talhaoDoProdutor(cx, corpo.talhaoId, corpo.produtorId);
    const { rows } = await cx.query(`
      insert into ensaio (tenant_id, produtor_id, talhao_id, gd_area_id, safra, nome, tipo, manejo, plantio, semeadura_acompanhada, identificacao_fisica, status, observacao, por_usuario)
      values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, app.usuario_atual()) returning id`, [
      corpo.produtorId, talhao, corpo.gdAreaId ? uuidValido(corpo.gdAreaId, 'gdAreaId') : null, s, textoObrigatorio(corpo.nome, 'nome', 120),
      umDe(corpo.tipo, ['comparativo', 'faixa', 'parcela'], 'tipo', 'comparativo'), corpo.manejo ? String(corpo.manejo).slice(0, 500) : null,
      data(corpo.plantio, 'plantio'), !!corpo.semeaduraAcompanhada, !!corpo.identificacaoFisica,
      umDe(corpo.status, ['planejado', 'plantado', 'colhido', 'concluido'], 'status', 'planejado'), corpo.observacao ? String(corpo.observacao).slice(0, 1000) : null,
    ]);
    await gravarTratamentos(cx, rows[0].id, corpo.tratamentos);
    return lerEnsaio(cx, rows[0].id);
  });
}

export function atualizarEnsaio(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const atual = await lerEnsaio(cx, id);
    const sets = [], vals = [id];
    const p = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if ('nome' in corpo) p('nome', textoObrigatorio(corpo.nome, 'nome', 120));
    if ('talhaoId' in corpo) p('talhao_id', await talhaoDoProdutor(cx, corpo.talhaoId, atual.produtorId));
    if ('manejo' in corpo) p('manejo', corpo.manejo ? String(corpo.manejo).slice(0, 500) : null);
    if ('plantio' in corpo) p('plantio', data(corpo.plantio, 'plantio'));
    if ('semeaduraAcompanhada' in corpo) p('semeadura_acompanhada', !!corpo.semeaduraAcompanhada);
    if ('identificacaoFisica' in corpo) p('identificacao_fisica', !!corpo.identificacaoFisica);
    if ('status' in corpo) p('status', umDe(corpo.status, ['planejado', 'plantado', 'colhido', 'concluido', 'cancelado'], 'status'));
    if ('observacao' in corpo) p('observacao', corpo.observacao ? String(corpo.observacao).slice(0, 1000) : null);
    if (sets.length) await cx.query(`update ensaio set ${sets.join(', ')} where id = $1`, vals);
    if ('tratamentos' in corpo) await gravarTratamentos(cx, id, corpo.tratamentos);
    return lerEnsaio(cx, id);
  });
}

/* -------------------------------------------------------------------- solo */

const CAMPOS_SOLO = {
  phCacl2: ['ph_cacl2', { max: 14 }], moGDm3: ['mo_g_dm3', {}], pMgDm3: ['p_mg_dm3', {}], kCmolcDm3: ['k_cmolc_dm3', {}], caCmolcDm3: ['ca_cmolc_dm3', {}],
  mgCmolcDm3: ['mg_cmolc_dm3', {}], alCmolcDm3: ['al_cmolc_dm3', {}], ctcCmolcDm3: ['ctc_cmolc_dm3', {}], vPct: ['v_pct', { max: 100 }], argilaPct: ['argila_pct', { max: 100 }],
};

/**
 * Leitura de atenção, não recomendação de adubação: aponta o que costuma pedir
 * correção (acidez, saturação baixa, alumínio). A recomendação é do agrônomo.
 */
function atencao(a) {
  const x = [];
  if (a.ph_cacl2 !== null && Number(a.ph_cacl2) < 5) x.push('pH (CaCl₂) abaixo de 5,0: solo ácido');
  if (a.v_pct !== null && Number(a.v_pct) < 50) x.push('saturação por bases abaixo de 50%');
  if (a.al_cmolc_dm3 !== null && Number(a.al_cmolc_dm3) > 0.5) x.push('alumínio trocável acima de 0,5 cmolc/dm³');
  if (a.mo_g_dm3 !== null && Number(a.mo_g_dm3) < 15) x.push('matéria orgânica baixa');
  return x;
}

function fmtSolo(a) {
  const out = { id: a.id, produtorId: a.produtor_id, produtor: a.produtor, talhaoId: a.talhao_id, talhao: a.talhao, safra: a.safra, dataColeta: a.data_coleta,
    laboratorio: a.laboratorio, profundidade: a.profundidade, midiaId: a.midia_id, observacao: a.observacao, atencao: atencao(a) };
  for (const [k, [col]] of Object.entries(CAMPOS_SOLO)) out[k] = a[col] === null ? null : Number(a[col]);
  return out;
}

export function analises(ctx, { produtorId, talhaoId } = {}) {
  return comContexto(ctx, async (cx) => (await cx.query(`
    select a.*, p.nome produtor, t.nome talhao from analise_solo a join produtor p on p.id = a.produtor_id left join talhao t on t.id = a.talhao_id
     where ($1::uuid is null or a.produtor_id = $1) and ($2::uuid is null or a.talhao_id = $2) order by a.data_coleta desc limit 200`,
  [produtorId ? uuidValido(produtorId, 'produtorId') : null, talhaoId ? uuidValido(talhaoId, 'talhaoId') : null])).rows.map(fmtSolo));
}

export function registrarAnalise(ctx, corpo = {}) {
  return comContexto(ctx, async (cx) => {
    await produtorVisivel(cx, corpo.produtorId);
    const talhao = await talhaoDoProdutor(cx, corpo.talhaoId, corpo.produtorId);
    const cols = ['produtor_id', 'talhao_id', 'safra', 'data_coleta', 'laboratorio', 'profundidade', 'midia_id', 'observacao'];
    const vals = [corpo.produtorId, talhao, corpo.safra ? safraValida(corpo.safra) : null, data(corpo.dataColeta, 'dataColeta', true),
      corpo.laboratorio ? String(corpo.laboratorio).slice(0, 120) : null, corpo.profundidade ? String(corpo.profundidade).slice(0, 20) : '0-20',
      corpo.midiaId ? uuidValido(corpo.midiaId, 'midiaId') : null, corpo.observacao ? String(corpo.observacao).slice(0, 1000) : null];
    for (const [k, [col, lim]] of Object.entries(CAMPOS_SOLO)) { cols.push(col); vals.push(num(corpo[k], k, lim)); }
    const { rows } = await cx.query(`insert into analise_solo (tenant_id, por_usuario, ${cols.join(', ')})
      values (app.tenant_atual(), app.usuario_atual(), ${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, vals);
    const { rows: [a] } = await cx.query('select a.*, p.nome produtor, t.nome talhao from analise_solo a join produtor p on p.id = a.produtor_id left join talhao t on t.id = a.talhao_id where a.id = $1', [rows[0].id]);
    return fmtSolo(a);
  });
}

export function removerAnalise(ctx, id) {
  if (!ehGestor(ctx)) throw new ErroDeUso('só o gestor remove análise');
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rowCount } = await cx.query('delete from analise_solo where id = $1', [id]);
    if (!rowCount) throw new NaoEncontrado('análise');
    return { removida: id };
  });
}

/** Talhões dos produtores visíveis, para os formulários. */
export function talhoes(ctx, { produtorId } = {}) {
  return comContexto(ctx, async (cx) => (await cx.query(`
    select t.id, t.nome, t.area_ha, pr.nome propriedade from talhao t join propriedade pr on pr.id = t.propriedade_id
      join produtor_propriedade pp on pp.propriedade_id = pr.id where pp.produtor_id = $1 order by pr.nome, t.nome`, [uuidValido(produtorId, 'produtorId')]))
    .rows.map((t) => ({ id: t.id, nome: t.nome, propriedade: t.propriedade, areaHa: t.area_ha === null ? null : Number(t.area_ha) })));
}
