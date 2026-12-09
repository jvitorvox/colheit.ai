import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito } from '../../http/erros.js';
import * as repo from './repository.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';

// Clientes: a camada comercial do produtor dentro do tenant. O produtor é
// global (portal, documentos, fusão); prioridade, situação, canal e área por
// safra são do tenant, e moram aqui.

const POTENCIAL = ['estrategico', 'alto', 'medio', 'baixo'];
const RELACIONAMENTO = ['forte', 'bom', 'desenvolvimento', 'baixo', 'sem_acesso'];
const SITUACAO = ['cliente', 'perdido', 'prospect', 'negociacao', 'futura', 'pos_venda', 'problema'];
const PRIORIDADE = ['P1', 'P2', 'P3', 'P4', 'P5'];
const CICLO = ['safra', 'safrinha'];

const num = (v) => (v === null || v === undefined ? null : Number(v));
const opcional = (v, lista, campo) => {
  if (v === undefined || v === null || v === '') return null;
  if (lista === PRIORIDADE) {
    const p = String(v).toUpperCase();
    if (!PRIORIDADE.includes(p)) throw new ErroDeUso(`${campo} deve ser um de: ${PRIORIDADE.join(', ')}`, campo);
    return p;
  }
  return umDe(v, lista, campo);
};
const uuidOuNulo = (v, campo) => (v === undefined || v === null || v === '' ? null : uuidValido(v, campo));

export function formatar(c) {
  if (!c) return c;
  return {
    id: c.produtor_id, nome: c.nome, municipio: c.municipio, apelidos: c.apelidos ?? [],
    prioridade: c.prioridade, prioridadeCalculada: c.prioridade_calculada, prioridadeFixa: c.prioridade_fixa, pontos: c.pontos,
    potencial: c.potencial, relacionamento: c.relacionamento, situacao: c.situacao,
    canalId: c.canal_id, canal: c.canal, assessoriaId: c.assessoria_id, assessoria: c.assessoria,
    poolId: c.pool_id, pool: c.pool, vendedorRevendaId: c.vendedor_revenda_id, vendedorRevenda: c.vendedor_revenda,
    promotorId: c.promotor_id, promotor: c.promotor,
    areaHa: num(c.area_ha), vendido: num(c.vendido), bonificado: num(c.bonificado),
    potencialSc: num(c.potencial_sc), share: num(c.share),
    negociosAbertos: c.negocios_abertos, ponderado: num(c.ponderado), vencidos: c.vencidos,
    ultimaVisita: c.ultima_visita, versao: c.versao, observacao: c.observacao, abertura: c.abertura,
  };
}

async function palavras(cx, q) {
  const t = String(q ?? '').trim();
  if (!t) return null;
  const norm = await repo.semAcento(cx, t);
  return norm.split(/\s+/).filter(Boolean).slice(0, 6);
}

export function listar(ctx, f = {}) {
  const safra = safraValida(f.safra);
  return comContexto(ctx, async (cx) => (await repo.listar(cx, safra, {
    palavras: await palavras(cx, f.q),
    prioridade: opcional(f.prioridade, PRIORIDADE, 'prioridade'),
    situacao: opcional(f.situacao, SITUACAO, 'situacao'),
    canalId: uuidOuNulo(f.canalId, 'canalId'),
    promotorId: uuidOuNulo(f.promotorId, 'promotorId'),
  })).map(formatar));
}

// A busca rápida do topo: dez resultados.
export function buscar(ctx, f = {}) {
  const safra = f.safra ? safraValida(f.safra) : '26/27';
  return comContexto(ctx, async (cx) => {
    const p = await palavras(cx, f.q);
    if (!p) return [];
    return (await repo.listar(cx, safra, { palavras: p, limite: 10 })).map((c) => ({
      id: c.produtor_id, nome: c.nome, municipio: c.municipio, apelidos: c.apelidos ?? [], prioridade: c.prioridade,
    }));
  });
}

async function exigirVisivel(cx, id) {
  if (!(await repo.produtorVisivel(cx, id))) throw new NaoEncontrado('cliente');
}

export function ficha(ctx, id, safra) {
  uuidValido(id, 'id');
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    await exigirVisivel(cx, id);
    const c = formatar(await repo.um(cx, s, id));
    if (!c) throw new NaoEncontrado('cliente');
    const areas = await repo.areas(cx, id);
    const apelidos = await repo.apelidos(cx, id);
    const concorrentes = await repo.concorrentes(cx, id);
    const h = await repo.historico(cx, id);
    return {
      ...c,
      areas: areas.map((a) => ({ id: a.id, safra: a.safra, ciclo: a.ciclo, hectares: num(a.hectares),
        propriedadeId: a.propriedade_id, propriedade: a.propriedade, origem: a.origem, copiadaDe: a.copiada_de, motivo: a.motivo })),
      apelidosDetalhe: apelidos,
      concorrentes: concorrentes.map((x) => ({ safra: x.safra, marca: x.marca, participacao: num(x.participacao) })),
      ...h,
    };
  });
}

// Ficha editável: quem grava manda a versão que leu. Se outra pessoa (ou o
// aparelho de outra pessoa, sem sinal) gravou no meio, 409 com o atual.
export function atualizarPerfil(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    await exigirVisivel(cx, id);
    const antes = await repo.perfil(cx, id);
    if (corpo.versao !== undefined && Number(corpo.versao) !== (antes?.versao ?? 0)) {
      throw new Conflito('a ficha mudou desde que você abriu', { versao: antes?.versao ?? 0 });
    }
    const pega = (campo, coluna, fn) => (corpo[campo] === undefined ? (antes?.[coluna] ?? null) : fn(corpo[campo], campo));
    const p = {
      prioridade_fixa: pega('prioridadeFixa', 'prioridade_fixa', (v, c) => opcional(v, PRIORIDADE, c)),
      potencial: pega('potencial', 'potencial', (v, c) => opcional(v, POTENCIAL, c)),
      relacionamento: pega('relacionamento', 'relacionamento', (v, c) => opcional(v, RELACIONAMENTO, c)),
      situacao: pega('situacao', 'situacao', (v, c) => opcional(v, SITUACAO, c)),
      abertura: pega('abertura', 'abertura', (v) => (v ? String(v).slice(0, 200) : null)),
      canal_id: pega('canalId', 'canal_id', uuidOuNulo),
      assessoria_id: pega('assessoriaId', 'assessoria_id', uuidOuNulo),
      pool_id: pega('poolId', 'pool_id', uuidOuNulo),
      vendedor_revenda_id: pega('vendedorRevendaId', 'vendedor_revenda_id', uuidOuNulo),
      promotor_id: pega('promotorId', 'promotor_id', uuidOuNulo),
      observacao: pega('observacao', 'observacao', (v) => (v ? String(v).slice(0, 2000) : null)),
    };
    const novo = await repo.gravarPerfil(cx, id, p);
    return { versao: novo.versao };
  });
}

export function gravarArea(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const h = Number(corpo.hectares);
  if (!Number.isFinite(h) || h < 0) throw new ErroDeUso('hectares inválido', 'hectares');
  const a = {
    produtorId: id, safra: safraValida(corpo.safra), ciclo: umDe(corpo.ciclo, CICLO, 'ciclo', 'safra'),
    propriedadeId: uuidOuNulo(corpo.propriedadeId, 'propriedadeId'), hectares: h,
    origem: corpo.origem === 'caderno' ? 'caderno' : 'informada', copiadaDe: null, motivo: null,
  };
  return comContexto(ctx, async (cx) => { await exigirVisivel(cx, id); return repo.gravarArea(cx, a); });
}

// Copiar a área de uma safra para outra é sempre manual e com motivo: a área
// de uma safra não vale para a outra sem alguém dizer que vale.
export function copiarAreas(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const de = safraValida(corpo.de, 'de');
  const para = safraValida(corpo.para, 'para');
  if (de === para) throw new ErroDeUso('escolha safras diferentes', 'para');
  const motivo = textoObrigatorio(corpo.motivo, 'motivo', 300);
  return comContexto(ctx, async (cx) => {
    await exigirVisivel(cx, id);
    const origem = (await repo.areas(cx, id)).filter((a) => a.safra === de);
    if (!origem.length) throw new ErroDeUso(`não há área informada na safra ${de}`, 'de');
    for (const a of origem) {
      await repo.gravarArea(cx, { produtorId: id, propriedadeId: a.propriedade_id, safra: para, ciclo: a.ciclo,
        hectares: Number(a.hectares), origem: 'copiada', copiadaDe: de, motivo });
    }
    return { copiadas: origem.length };
  });
}

export function adicionarApelido(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const apelido = textoObrigatorio(corpo.apelido, 'apelido', 60);
  return comContexto(ctx, async (cx) => { await exigirVisivel(cx, id); await repo.addApelido(cx, id, apelido); return repo.apelidos(cx, id); });
}

export function removerApelido(ctx, id, apelidoId) {
  uuidValido(id, 'id'); uuidValido(apelidoId, 'apelidoId');
  return comContexto(ctx, async (cx) => { await repo.removerApelido(cx, id, apelidoId); return repo.apelidos(cx, id); });
}

export function gravarConcorrente(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const p = corpo.participacao === undefined || corpo.participacao === '' ? null : Number(corpo.participacao);
  if (p !== null && (!Number.isFinite(p) || p < 0 || p > 100)) throw new ErroDeUso('participação de 0 a 100', 'participacao');
  const c = { safra: safraValida(corpo.safra), marca: textoObrigatorio(corpo.marca, 'marca', 60), participacao: p };
  return comContexto(ctx, async (cx) => { await exigirVisivel(cx, id); await repo.gravarConcorrente(cx, id, c); return repo.concorrentes(cx, id); });
}

// Visão geral da carteira: matriz área × participação e as listas que saem dela.
export function visaoGeral(ctx, f = {}) {
  const safra = safraValida(f.safra);
  return comContexto(ctx, async (cx) => {
    const linhas = (await repo.matriz(cx, safra)).map((c) => ({
      id: c.produtor_id, nome: c.nome, prioridade: c.prioridade, areaHa: num(c.area_ha), share: num(c.share),
      vendido: num(c.vendido), potencialSc: num(c.potencial_sc), ultimaVisita: c.ultima_visita,
      situacao: c.situacao, relacionamento: c.relacionamento,
    }));
    const grande = (c) => (c.areaHa ?? 0) >= 1000;
    const diasSem = (c) => (c.ultimaVisita ? (Date.now() - new Date(c.ultimaVisita)) / 864e5 : Infinity);
    return {
      matriz: linhas,
      defender: linhas.filter((c) => (c.share ?? 0) >= 20),
      espacoEmBranco: linhas.filter((c) => grande(c) && (c.share ?? 0) < 20),
      recuperar: linhas.filter((c) => c.situacao === 'perdido'),
      quemVisitar: linhas.filter((c) => ['P1', 'P2'].includes(c.prioridade) && diasSem(c) > 21)
        .sort((a, b) => diasSem(b) - diasSem(a)).slice(0, 15),
      semArea: linhas.filter((c) => c.areaHa === null).length,
    };
  });
}
