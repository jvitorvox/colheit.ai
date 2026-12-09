import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito, soGestor } from '../../http/erros.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';

// Portfólio em segmentos, planejamento de safra com versões e metas em
// cascata, cada uma acompanhada do potencial ao faturado.
//
// Versão vigente não muda: para mexer, abre-se outra versão (copiando a
// vigente), edita-se o rascunho e ele passa a vigente. Assim o número que
// alguém já viu continua existindo, na versão arquivada.

const r2 = (n) => Math.round(n * 100) / 100;
const numOuNulo = (v, campo) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ErroDeUso(`${campo} inválido`, campo);
  return n;
};
const cultivaresDe = (v) => (Array.isArray(v) ? [...new Set(v.map((c) => String(c).trim().toUpperCase()).filter(Boolean))] : []);

/* --------------------------------------------------------------- segmentos */

const fmtSeg = (s) => ({ id: s.id, safra: s.safra, nome: s.nome, cultivares: s.cultivares, precoSc: s.preco_sc === null ? null : Number(s.preco_sc), ordem: s.ordem, ativo: s.ativo });

/** Segmentos com o pipeline em sacas e em R$ (R$ só com preço de referência). */
export function segmentos(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select * from segmento where safra = $1 order by ordem, nome', [s]);
    const out = [];
    for (const seg of rows) {
      const { rows: [n] } = await cx.query(`
        select coalesce(sum(coalesce(n.vol_potencial, 0)) filter (where e.aberto), 0) potencial,
               coalesce(sum(coalesce(n.vol_provavel, n.vol_potencial, 0) * coalesce(n.probabilidade, e.probabilidade) / 100.0) filter (where e.aberto), 0) ponderado
          from negocio n join estagio_negocio e on e.codigo = n.estagio where n.safra = $1 and n.cultivar = any($2)`, [s, seg.cultivares]);
      const { rows: [m] } = await cx.query(`
        select coalesce(sum(sacas), 0) vendido from movimentacao
         where safra = $1 and cancelada_em is null and tipo in ('venda', 'gd') and origem_volume <> 'estoque_canal' and cultivar = any($2)`, [s, seg.cultivares]);
      const preco = seg.preco_sc === null ? null : Number(seg.preco_sc);
      out.push({ ...fmtSeg(seg), potencialSc: r2(Number(n.potencial)), ponderadoSc: r2(Number(n.ponderado)), vendidoSc: r2(Number(m.vendido)),
        pipelineRs: preco === null ? null : r2(Number(n.ponderado) * preco), vendidoRs: preco === null ? null : r2(Number(m.vendido) * preco) });
    }
    const todos = new Set(rows.flatMap((x) => x.cultivares));
    const { rows: fora } = await cx.query(`select distinct cultivar from movimentacao where safra = $1 and cancelada_em is null and not (cultivar = any($2)) order by 1`, [s, [...todos]]);
    return { safra: s, segmentos: out, semSegmento: fora.map((f) => f.cultivar) };
  });
}

export function criarSegmento(ctx, corpo = {}) {
  soGestor(ctx, 'o portfólio comercial é do gestor');
  const s = safraValida(corpo.safra);
  return comContexto(ctx, async (cx) => fmtSeg((await cx.query(`
    insert into segmento (tenant_id, safra, nome, cultivares, preco_sc, ordem) values (app.tenant_atual(), $1, $2, $3, $4, $5) returning *`,
  [s, textoObrigatorio(corpo.nome, 'nome', 60), cultivaresDe(corpo.cultivares), numOuNulo(corpo.precoSc, 'precoSc'), Number(corpo.ordem) || 0])).rows[0]));
}

export function atualizarSegmento(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const sets = [], vals = [id];
  const p = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if ('nome' in corpo) p('nome', textoObrigatorio(corpo.nome, 'nome', 60));
  if ('cultivares' in corpo) p('cultivares', cultivaresDe(corpo.cultivares));
  if ('precoSc' in corpo) p('preco_sc', numOuNulo(corpo.precoSc, 'precoSc'));
  if ('ordem' in corpo) p('ordem', Number(corpo.ordem) || 0);
  if ('ativo' in corpo) p('ativo', !!corpo.ativo);
  if (!sets.length) throw new ErroDeUso('nada para mudar');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`update segmento set ${sets.join(', ')} where id = $1 returning *`, vals);
    if (!rows[0]) throw new NaoEncontrado('segmento');
    return fmtSeg(rows[0]);
  });
}

/* ------------------------------------------------------------- planejamento */

const fmtPlano = (p) => ({ id: p.id, safra: p.safra, versao: p.versao, nome: p.nome, status: p.status, nota: p.nota, criadoEm: p.criado_em, vigenteEm: p.vigente_em, por: p.por ?? null });

export function planejamentos(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => (await cx.query(`
    select p.*, u.nome por from planejamento p left join usuario u on u.id = p.criado_por where p.safra = $1 order by p.versao desc`, [s])).rows.map(fmtPlano));
}

/** Nova versão. Sem `copiarDe`, copia a vigente (se houver). */
export function criarPlanejamento(ctx, corpo = {}) {
  soGestor(ctx, 'o planejamento é do gestor');
  const s = safraValida(corpo.safra);
  return comContexto(ctx, async (cx) => {
    const { rows: [{ v }] } = await cx.query('select coalesce(max(versao), 0) + 1 v from planejamento where safra = $1', [s]);
    const nome = corpo.nome ? textoObrigatorio(corpo.nome, 'nome', 80) : `Planejamento ${s} v${v}`;
    const { rows: [novo] } = await cx.query(`
      insert into planejamento (tenant_id, safra, versao, nome, nota, criado_por) values (app.tenant_atual(), $1, $2, $3, $4, app.usuario_atual()) returning *`,
    [s, v, nome, corpo.nota ? String(corpo.nota).slice(0, 500) : null]);
    let origem = corpo.copiarDe ? uuidValido(corpo.copiarDe, 'copiarDe') : null;
    if (!origem) origem = (await cx.query(`select id from planejamento where safra = $1 and status = 'vigente'`, [s])).rows[0]?.id ?? null;
    if (origem) {
      // Copia a árvore na ordem: pai antes do filho, trocando os ids.
      const { rows: metas } = await cx.query(`
        with recursive arv as (select *, 0 nivel_n from meta_comercial where planejamento_id = $1 and pai_id is null
                               union all select m.*, a.nivel_n + 1 from meta_comercial m join arv a on m.pai_id = a.id)
        select * from arv order by nivel_n`, [origem]);
      const novoId = new Map();
      for (const m of metas) {
        const { rows } = await cx.query(`
          insert into meta_comercial (tenant_id, planejamento_id, nivel, pai_id, canal_id, vendedor_revenda_id, usuario_id, segmento_id, sacas)
          values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8) returning id`,
        [novo.id, m.nivel, m.pai_id ? novoId.get(m.pai_id) : null, m.canal_id, m.vendedor_revenda_id, m.usuario_id, m.segmento_id, m.sacas]);
        novoId.set(m.id, rows[0].id);
      }
    }
    return { ...fmtPlano(novo), copiadoDe: origem };
  });
}

/** Rascunho passa a vigente; a vigente anterior é arquivada (continua legível). */
export function tornarVigente(ctx, id) {
  soGestor(ctx);
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows: [p] } = await cx.query('select * from planejamento where id = $1 for update', [id]);
    if (!p) throw new NaoEncontrado('planejamento');
    if (p.status !== 'rascunho') throw new Conflito(`versão já está ${p.status}`, fmtPlano(p));
    await cx.query(`update planejamento set status = 'arquivado' where safra = $1 and status = 'vigente'`, [p.safra]);
    const { rows } = await cx.query(`update planejamento set status = 'vigente', vigente_em = now() where id = $1 returning *`, [id]);
    return fmtPlano(rows[0]);
  });
}

/* ------------------------------------------------------------------- metas */

async function plano(cx, id) {
  const { rows: [p] } = await cx.query('select * from planejamento where id = $1', [uuidValido(id, 'planejamentoId')]);
  if (!p) throw new NaoEncontrado('planejamento');
  return p;
}
const soRascunho = (p) => { if (p.status !== 'rascunho') throw new Conflito('versão vigente ou arquivada não muda: abra uma nova versão'); };

export function criarMeta(ctx, planejamentoId, corpo = {}) {
  soGestor(ctx);
  const nivel = umDe(corpo.nivel, ['geral', 'canal', 'vendedor_revenda', 'usuario'], 'nivel');
  const sacas = numOuNulo(corpo.sacas, 'sacas');
  if (!sacas) throw new ErroDeUso('meta em sacas é obrigatória', 'sacas');
  return comContexto(ctx, async (cx) => {
    const p = await plano(cx, planejamentoId);
    soRascunho(p);
    const segmentoId = corpo.segmentoId ? uuidValido(corpo.segmentoId, 'segmentoId') : null;
    let pai = null;
    if (nivel === 'geral') {
      const { rows } = await cx.query(`select 1 from meta_comercial where planejamento_id = $1 and nivel = 'geral' and segmento_id is not distinct from $2`, [p.id, segmentoId]);
      if (rows.length) throw new Conflito('já existe meta geral para esse segmento nesta versão');
    } else {
      const { rows } = await cx.query('select * from meta_comercial where id = $1 and planejamento_id = $2', [uuidValido(corpo.paiId, 'paiId'), p.id]);
      pai = rows[0];
      if (!pai) throw new ErroDeUso('meta de cima não encontrada nesta versão', 'paiId');
      const podeSerPai = { canal: ['geral'], vendedor_revenda: ['canal'], usuario: ['geral', 'canal'] }[nivel];
      if (!podeSerPai.includes(pai.nivel)) throw new ErroDeUso(`meta de ${nivel} fica abaixo de ${podeSerPai.join(' ou ')}`, 'paiId');
    }
    const canalId = nivel === 'canal' ? uuidValido(corpo.canalId, 'canalId') : null;
    const vrId = nivel === 'vendedor_revenda' ? uuidValido(corpo.vendedorRevendaId, 'vendedorRevendaId') : null;
    const usuarioId = nivel === 'usuario' ? uuidValido(corpo.usuarioId, 'usuarioId') : null;
    if (vrId) {
      const { rows } = await cx.query('select parceiro_id from vendedor_revenda where id = $1', [vrId]);
      if (rows[0]?.parceiro_id !== pai.canal_id) throw new ErroDeUso('o vendedor é de outro canal', 'vendedorRevendaId');
    }
    const { rows } = await cx.query(`
      insert into meta_comercial (tenant_id, planejamento_id, nivel, pai_id, canal_id, vendedor_revenda_id, usuario_id, segmento_id, sacas)
      values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [p.id, nivel, pai?.id ?? null, canalId, vrId, usuarioId, segmentoId ?? pai?.segmento_id ?? null, sacas]);
    return { id: rows[0].id };
  });
}

export function atualizarMeta(ctx, id, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const sacas = numOuNulo(corpo.sacas, 'sacas');
  if (!sacas) throw new ErroDeUso('meta em sacas é obrigatória', 'sacas');
  return comContexto(ctx, async (cx) => {
    const { rows: [m] } = await cx.query('select * from meta_comercial where id = $1', [id]);
    if (!m) throw new NaoEncontrado('meta');
    soRascunho(await plano(cx, m.planejamento_id));
    await cx.query('update meta_comercial set sacas = $2 where id = $1', [id, sacas]);
    return { id, sacas };
  });
}

export function removerMeta(ctx, id) {
  soGestor(ctx);
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows: [m] } = await cx.query('select * from meta_comercial where id = $1', [id]);
    if (!m) throw new NaoEncontrado('meta');
    soRascunho(await plano(cx, m.planejamento_id));
    await cx.query('delete from meta_comercial where id = $1', [id]);
    return { removida: id };
  });
}

/** Do potencial ao faturado, para o recorte de uma meta. Vazio quando o recorte não se aplica. */
async function patamares(cx, safra, m, cultivares) {
  const filtroCult = cultivares ? ' and cultivar = any($3)' : '';
  const filtroCultN = cultivares ? ' and n.cultivar = any($3)' : '';
  const args = (x) => (cultivares ? [safra, x, cultivares] : [safra, x]);
  let neg = null, vend = null, fat = null;
  if (m.nivel === 'geral' || m.nivel === 'canal' || m.nivel === 'usuario') {
    const col = m.nivel === 'canal' ? 'n.canal_id' : 'n.responsavel_id';
    const alvo = m.nivel === 'canal' ? m.canal_id : m.usuario_id;
    const { rows: [n] } = await cx.query(`
      select coalesce(sum(coalesce(n.vol_potencial, 0)), 0) potencial,
             coalesce(sum(coalesce(n.vol_provavel, n.vol_potencial, 0) * coalesce(n.probabilidade, e.probabilidade) / 100.0) filter (where e.aberto), 0) ponderado
        from negocio n join estagio_negocio e on e.codigo = n.estagio
       where n.safra = $1 and n.estagio not in ('perdido', 'suspenso') and ($2::uuid is null or ${col} = $2)${filtroCultN}`, args(m.nivel === 'geral' ? null : alvo));
    neg = n;
  }
  if (m.nivel === 'usuario') {
    const { rows: [v] } = await cx.query(`
      select coalesce(sum(mv.sacas * coalesce(x.participacao, 100) / 100.0), 0) sc
        from movimentacao mv left join movimentacao_vendedor x on x.movimentacao_id = mv.id and x.usuario_id = $2
       where mv.safra = $1 and mv.cancelada_em is null and mv.tipo in ('venda', 'gd') and mv.origem_volume <> 'estoque_canal'
         and (x.usuario_id is not null or (mv.por_usuario = $2 and not exists (select 1 from movimentacao_vendedor y where y.movimentacao_id = mv.id)))${cultivares ? ' and mv.cultivar = any($3)' : ''}`, args(m.usuario_id));
    vend = v.sc;
  } else {
    const col = m.nivel === 'canal' ? 'canal_id' : m.nivel === 'vendedor_revenda' ? 'vendedor_revenda_id' : null;
    const { rows: [v] } = await cx.query(`
      select coalesce(sum(sacas), 0) sc from movimentacao
       where safra = $1 and cancelada_em is null and tipo in ('venda', 'gd') and origem_volume <> 'estoque_canal'
         and ($2::uuid is null or ${col ?? 'canal_id'} = $2)${filtroCult}`, args(col ? (m.canal_id ?? m.vendedor_revenda_id) : null));
    vend = v.sc;
  }
  if (m.nivel === 'geral' || m.nivel === 'canal') {
    const { rows: [f] } = await cx.query(`
      select coalesce(sum(fl.sacas), 0) sc from faturamento_linha fl join pedido_cia pc on pc.id = fl.pedido_cia_id
       where pc.safra = $1 and upper(coalesce(fl.tipo_ordem, pc.tipo_ordem, '')) <> 'ZFD' and ($2::uuid is null or pc.canal_id = $2)
         ${cultivares ? 'and upper(coalesce(fl.hibrido, fl.material)) = any($3)' : ''}`, args(m.nivel === 'canal' ? m.canal_id : null));
    fat = f.sc;
  }
  const n = (v) => (v === null || v === undefined ? null : r2(Number(v)));
  return { potencial: neg ? n(neg.potencial) : null, provavel: neg ? n(neg.ponderado) : null, vendido: n(vend), faturado: n(fat) };
}

/** A árvore de metas da versão, com patamares, soma dos filhos e o que falta distribuir. */
export function metas(ctx, planejamentoId) {
  return comContexto(ctx, async (cx) => {
    const p = await plano(cx, planejamentoId);
    const { rows } = await cx.query(`
      select m.*, c.nome canal, vr.nome vendedor_revenda, u.nome usuario, s.nome segmento, s.cultivares
        from meta_comercial m left join parceiro c on c.id = m.canal_id left join vendedor_revenda vr on vr.id = m.vendedor_revenda_id
        left join usuario u on u.id = m.usuario_id left join segmento s on s.id = m.segmento_id
       where m.planejamento_id = $1 order by m.nivel, c.nome, vr.nome, u.nome`, [p.id]);
    const nos = new Map();
    for (const m of rows) {
      const pt = await patamares(cx, p.safra, m, m.segmento_id ? m.cultivares : null);
      const sacas = Number(m.sacas);
      nos.set(m.id, {
        id: m.id, nivel: m.nivel, paiId: m.pai_id, segmentoId: m.segmento_id, segmento: m.segmento,
        nome: m.nivel === 'geral' ? 'Geral' : m.canal ?? m.vendedor_revenda ?? m.usuario, sacas, patamares: pt,
        atingimento: pt.vendido === null ? null : r2((pt.vendido / sacas) * 100), filhos: [],
      });
    }
    const raiz = [];
    for (const n of nos.values()) (n.paiId ? nos.get(n.paiId)?.filhos : raiz)?.push(n);
    for (const n of nos.values()) {
      if (n.filhos.length) {
        const soma = r2(n.filhos.reduce((t, f) => t + f.sacas, 0));
        n.distribuido = soma;
        n.semDistribuir = r2(n.sacas - soma);
        n.excedeu = soma > n.sacas;
      }
    }
    return { planejamento: fmtPlano(p), editavel: p.status === 'rascunho', metas: raiz };
  });
}
