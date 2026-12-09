import { comContexto } from '../../contexto.js';
import { ErroDeUso } from '../../http/erros.js';
import { safraValida, ajustes } from '../comercial/service.js';
import { calcular as calcularContra } from '../financeiro/service.js';

// O que atravessa o CRM: busca, sino, menu organizável e "atualizar tudo".

const ehGestor = (ctx) => !ctx.usuario || ctx.papel === 'gestor';

/* ------------------------------------------------------------------ busca */

/** Registros em todo o CRM pelo nome ou código. As telas o console acha sozinho. */
export function buscar(ctx, { q } = {}) {
  const termo = String(q ?? '').trim();
  if (termo.length < 2) throw new ErroDeUso('digite ao menos 2 letras', 'q');
  const like = `%${termo.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return comContexto(ctx, async (cx) => {
    const consultas = [
      ['cliente', 'clientes', `select distinct p.id, p.nome titulo, null::text detalhe from produtor p left join produtor_apelido a on a.produtor_id = p.id
         where app.sem_acento(p.nome) ilike app.sem_acento($1) or app.sem_acento(a.apelido) ilike app.sem_acento($1) order by 2 limit 8`],
      ['negocio', 'negocios', `select n.id, n.codigo titulo, p.nome || coalesce(' · ' || n.cultivar, '') || ' · ' || n.safra detalhe from negocio n join produtor p on p.id = n.produtor_id
         where n.codigo ilike $1 or n.cultivar ilike $1 or app.sem_acento(p.nome) ilike app.sem_acento($1) order by n.codigo desc limit 8`],
      ['movimentacao', 'pedidosManuais', `select m.id, m.codigo titulo, p.nome || ' · ' || m.cultivar || ' · ' || m.sacas || ' sc' detalhe from movimentacao m join produtor p on p.id = m.produtor_id
         where m.codigo ilike $1 or m.cultivar ilike $1 order by m.codigo desc limit 8`],
      ['tarefa', 'agenda', `select t.id, t.codigo || ' · ' || t.titulo titulo, coalesce(to_char(t.vence_em, 'DD/MM/YYYY'), 'sem data') || ' · ' || t.status detalhe from tarefa t
         where (t.codigo ilike $1 or app.sem_acento(t.titulo) ilike app.sem_acento($1)) and ($2::uuid is null or t.responsavel_id = $2 or t.criado_por = $2) order by t.criado_em desc limit 8`, true],
      ['pedido_oficial', 'oficial', `select pc.id, pc.numero_sap titulo, coalesce(p.nome, pc.comprador, '— sem cliente') || ' · ' || pc.safra detalhe from pedido_cia pc left join produtor p on p.id = pc.produtor_id
         where pc.numero_sap ilike $1 or app.sem_acento(coalesce(pc.comprador, '')) ilike app.sem_acento($1) order by pc.numero_sap desc limit 8`],
      ['parceiro', 'canais', `select id, nome titulo, tipo detalhe from parceiro where app.sem_acento(nome) ilike app.sem_acento($1) order by nome limit 8`],
    ];
    const grupos = [];
    for (const [tipo, aba, sql, porUsuario] of consultas) {
      const { rows } = await cx.query(sql, porUsuario ? [like, ehGestor(ctx) ? null : ctx.usuario] : [like]).catch((e) => {
        // Tabela que o papel não alcança (ex.: oficial para quem não é gestor) só não aparece.
        if (e.code === '42501') return { rows: [] };
        throw e;
      });
      if (rows.length) grupos.push({ tipo, aba, itens: rows.map((r) => ({ id: r.id, titulo: r.titulo, detalhe: r.detalhe })) });
    }
    return { q: termo, grupos };
  });
}

/* ------------------------------------------------------------------- sino */

/**
 * O que pede atenção agora, para quem pergunta. Cada aviso tem uma chave que
 * muda quando o fato muda (mais um atrasado, um conflito novo), e é por ela
 * que o "lida" vale: o mesmo aviso não volta, um novo volta.
 */
export function notificacoes(ctx, { safra } = {}) {
  const s = safraValida(safra);
  const meu = ehGestor(ctx) ? null : ctx.usuario;
  return comContexto(ctx, async (cx) => {
    const avisos = [];
    const add = (chave, tipo, texto, aba, quando = null) => avisos.push({ chave, tipo, texto, aba, quando });

    const { rows: tar } = await cx.query(`
      select count(*) filter (where vence_em < current_date)::int atrasadas, count(*) filter (where vence_em = current_date)::int hoje,
             string_agg(id::text, ',' order by id) filter (where vence_em < current_date) ids
        from tarefa where status not in ('concluido', 'cancelado') and ($1::uuid is null or responsavel_id = $1 or criado_por = $1)`, [ctx.usuario ?? null]);
    if (tar[0].atrasadas) add(`tarefas-atrasadas:${tar[0].ids}`, 'tarefa', `${tar[0].atrasadas} tarefa(s) atrasada(s)`, 'agenda');
    if (tar[0].hoje) add(`tarefas-hoje:${new Date().toISOString().slice(0, 10)}:${tar[0].hoje}`, 'tarefa', `${tar[0].hoje} tarefa(s) para hoje`, 'central');

    const { rows: [pr] } = await cx.query(`select count(*)::int n, max(criado_em) ult from proposta where status = 'pendente' and ($1::uuid is null or criado_por = $1)`, [meu]);
    if (pr.n) add(`propostas:${pr.ult.toISOString()}`, 'proposta', `${pr.n} proposta(s) do Registro esperando aprovação`, 'aprovacoes', pr.ult);

    const { rows: [sy] } = await cx.query(`select count(*)::int n, max(recebido_em) ult from sync_item where status in ('conflito', 'recusado') and ($1::uuid is null or usuario_id = $1)`, [meu]);
    if (sy.n) add(`sync:${sy.ult.toISOString()}`, 'sync', `${sy.n} item(ns) do celular com conflito ou recusa`, 'sync', sy.ult);

    const { rows: [rnc] } = await cx.query(`select count(*)::int n, max(criado_em) ult from rnc where safra = $1 and status in ('aberta', 'em_analise')`, [s]);
    if (rnc.n) add(`rnc:${s}:${rnc.ult.toISOString()}`, 'rnc', `${rnc.n} RNC aberta(s)`, 'rnc', rnc.ult);

    if (ehGestor(ctx)) {
      const { rows: [pc] } = await cx.query('select count(*)::int n from pedido_cia where safra = $1 and produtor_id is null', [s]);
      if (pc.n) add(`pedidos-sem-cliente:${s}:${pc.n}`, 'oficial', `${pc.n} pedido(s) oficial(is) sem cliente`, 'oficial');
      const { rows: [imp] } = await cx.query(`select count(*)::int n, max(criado_em) ult from importacao where estado = 'previa'`);
      if (imp.n) add(`importacoes:${imp.ult.toISOString()}`, 'importacao', `${imp.n} importação(ões) em prévia`, 'importacao', imp.ult);
      const { rows: [ap] } = await cx.query(`select count(*)::int n, max(mais_antigo_em) ult from sync_dispositivo where pendentes > 0 and mais_antigo_em < now() - interval '1 day'`);
      if (ap.n) add(`aparelhos-parados:${ap.ult.toISOString()}`, 'sync', `${ap.n} aparelho(s) com trabalho parado há mais de 1 dia`, 'sync', ap.ult);
    }

    const { rows: lidas } = ctx.usuario ? await cx.query('select chave from notificacao_lida where usuario_id = $1 and chave = any($2)', [ctx.usuario, avisos.map((a) => a.chave)]) : { rows: [] };
    const jaLidas = new Set(lidas.map((l) => l.chave));
    const lista = avisos.map((a) => ({ ...a, lida: jaLidas.has(a.chave) }));
    return { safra: s, naoLidas: lista.filter((a) => !a.lida).length, avisos: lista };
  });
}

export function marcarLidas(ctx, corpo = {}) {
  const chaves = Array.isArray(corpo.chaves) ? corpo.chaves.map((c) => String(c).slice(0, 4000)).slice(0, 50) : [];
  if (!chaves.length) throw new ErroDeUso('quais avisos?', 'chaves');
  if (!ctx.usuario) throw new ErroDeUso('sem usuário');
  return comContexto(ctx, async (cx) => {
    for (const c of chaves) {
      await cx.query(`insert into notificacao_lida (tenant_id, usuario_id, chave) values (app.tenant_atual(), $1, $2) on conflict do nothing`, [ctx.usuario, c]);
    }
    return { marcadas: chaves.length };
  });
}

/* ------------------------------------------------------- menu organizável */

const listaDeIds = (v, campo) => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 100 || v.some((x) => typeof x !== 'string' || !/^[a-zA-Z]{1,40}$/.test(x))) throw new ErroDeUso(`${campo} inválido`, campo);
  return [...new Set(v)];
};

export function preferencias(ctx) {
  return comContexto(ctx, async (cx) => {
    const { rows } = ctx.usuario ? await cx.query('select menu from usuario_preferencia where usuario_id = $1', [ctx.usuario]) : { rows: [] };
    return { menu: { ordem: [], ocultos: [], ...(rows[0]?.menu ?? {}) } };
  });
}

export function gravarPreferencias(ctx, corpo = {}) {
  if (!ctx.usuario) throw new ErroDeUso('sem usuário');
  const ordem = listaDeIds(corpo.menu?.ordem, 'menu.ordem');
  const ocultos = listaDeIds(corpo.menu?.ocultos, 'menu.ocultos');
  return comContexto(ctx, async (cx) => {
    const atual = (await cx.query('select menu from usuario_preferencia where usuario_id = $1', [ctx.usuario])).rows[0]?.menu ?? {};
    const menu = { ...atual, ...(ordem ? { ordem } : {}), ...(ocultos ? { ocultos } : {}) };
    await cx.query(`insert into usuario_preferencia (usuario_id, tenant_id, menu) values ($1, app.tenant_atual(), $2)
                    on conflict (usuario_id) do update set menu = excluded.menu, atualizado_em = now()`, [ctx.usuario, menu]);
    return { menu: { ordem: [], ocultos: [], ...menu } };
  });
}

/* ---------------------------------------------------------- atualizar tudo */

/**
 * Um clique: recalcula o que é derivado (ajustes, contraprestação) e devolve o
 * resumo, com o sino já atualizado. Os números são calculados na leitura, então
 * "recalcular" aqui é conferir que tudo fecha e dizer o que mudou de estado.
 */
export async function atualizarTudo(ctx, { safra } = {}) {
  const s = safraValida(safra);
  const inicio = Date.now();
  const aj = await ajustes(ctx, { safra: s });
  const contra = ehGestor(ctx) ? await comContexto(ctx, (cx) => calcularContra(cx, s)) : null;
  const sino = await notificacoes(ctx, { safra: s });
  return {
    safra: s, em: new Date().toISOString(), ms: Date.now() - inicio,
    ajustes: aj.quantos, contraprestacaoProjetada: contra?.totais.projetado ?? null, avisos: sino.naoLidas,
  };
}
