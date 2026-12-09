import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Proibido, soGestor } from '../../http/erros.js';
import { umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';
import { regra } from '../comercial/repository.js';

// Promotor de Negócios: metas, score e ROI.
//
// O promotor é um usuário consultor. Quem não é o gestor abre direto na
// própria visão e, com ve_valores desligado, sem nenhum valor em R$.

export const INDICADORES = {
  vendas: { nome: 'Vendas (sc)', alvo: 500, peso: 30, fonte: 'auto' },
  eventos: { nome: 'Eventos', alvo: 8, peso: 20, fonte: 'lancamento' },
  comparativos: { nome: 'Comparativos (caderno + lançados)', alvo: 20, peso: 15, fonte: 'lancamento' },
  novas_areas: { nome: 'Novas áreas (excelência 40)', alvo: 20, peso: 10, fonte: 'auto' },
  acompanhadas: { nome: 'Áreas acompanhadas (máx. 80)', alvo: 60, peso: 10, fonte: 'auto' },
  avaliacoes: { nome: 'Avaliações', alvo: 240, peso: 5, fonte: 'auto' },
  emplacamento: { nome: 'Emplacamento', alvo: 10, peso: 5, fonte: 'lancamento' },
  carteira: { nome: 'Carteira (10–15)', alvo: 15, peso: 5, fonte: 'auto' },
  relacionamento: { nome: 'Relacionamento (visitas/semana)', alvo: 2, peso: 0, fonte: 'auto' },
  protocolo: { nome: 'Protocolo (%)', alvo: 100, peso: 0, fonte: 'lancamento' },
  north_show: { nome: 'North Show', alvo: 1, peso: 0, fonte: 'lancamento' },
};
const MANUAIS = Object.entries(INDICADORES).filter(([, i]) => i.fonte === 'lancamento').map(([k]) => k);
const ehGestor = (ctx) => !ctx.usuario || ctx.papel === 'gestor';
const r2 = (n) => Math.round(n * 100) / 100;

export async function podeVerValores(cx, ctx) {
  if (ehGestor(ctx)) return true;
  const { rows } = await cx.query('select ve_valores from usuario where id = $1', [ctx.usuario]);
  return rows[0]?.ve_valores === true;
}

function quem(ctx, usuarioId) {
  if (!usuarioId) return ctx.usuario;
  const u = uuidValido(usuarioId, 'usuarioId');
  if (!ehGestor(ctx) && u !== ctx.usuario) throw new Proibido('cada um vê o próprio painel');
  return u;
}

async function calcular(cx, safra, u, valores) {
  const { rows: [usuario] } = await cx.query('select id, nome, papel, ve_valores from usuario where id = $1', [u]);
  if (!usuario) throw new NaoEncontrado('usuário');
  const { rows: metas } = await cx.query('select indicador, alvo, peso from meta where safra = $1 and usuario_id = $2', [safra, u]);
  const metaDe = (k) => { const m = metas.find((x) => x.indicador === k); return m ? { alvo: Number(m.alvo), peso: Number(m.peso), propria: true } : { alvo: INDICADORES[k].alvo, peso: INDICADORES[k].peso, propria: false }; };

  // Vendas individuais: participação nas vendas (ou lançou, sem vendedores marcados). Sell-out não entra.
  const { rows: [vend] } = await cx.query(`
    select coalesce(sum(m.sacas * coalesce(v.participacao, 100) / 100.0), 0) sc
      from movimentacao m left join movimentacao_vendedor v on v.movimentacao_id = m.id and v.usuario_id = $2
     where m.safra = $1 and m.cancelada_em is null and m.tipo in ('venda', 'gd') and m.origem_volume <> 'estoque_canal'
       and (v.usuario_id is not null or (m.por_usuario = $2 and not exists (select 1 from movimentacao_vendedor x where x.movimentacao_id = m.id)))`, [safra, u]);
  // Influenciadas: venda a cliente do promotor em que ele não é vendedor.
  const { rows: [infl] } = await cx.query(`
    select coalesce(sum(m.sacas), 0) sc from movimentacao m join cliente_perfil c on c.produtor_id = m.produtor_id and c.promotor_id = $2
     where m.safra = $1 and m.cancelada_em is null and m.tipo in ('venda', 'gd')
       and not exists (select 1 from movimentacao_vendedor x where x.movimentacao_id = m.id and x.usuario_id = $2)
       and not (m.por_usuario = $2 and not exists (select 1 from movimentacao_vendedor x where x.movimentacao_id = m.id))`, [safra, u]);
  const { rows: [gd] } = await cx.query(`
    select count(*)::int areas,
           count(*) filter (where exists (select 1 from gd_avaliacao a where a.area_id = g.id))::int acompanhadas,
           count(*) filter (where (select count(distinct a.fase) from gd_avaliacao a where a.area_id = g.id) >= 4 and g.status in ('colhida', 'avaliada', 'concluida'))::int completas
      from gd_area g join cliente_perfil c on c.produtor_id = g.produtor_id and c.promotor_id = $2
     where g.safra = $1 and g.status not in ('cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada', 'identificada')`, [safra, u]);
  const { rows: [av] } = await cx.query(`select count(*)::int n from gd_avaliacao a join gd_area g on g.id = a.area_id where g.safra = $1 and a.por_usuario = $2`, [safra, u]);
  const { rows: [cart] } = await cx.query('select count(*)::int n from cliente_perfil where promotor_id = $1', [u]);
  const { rows: [rel] } = await cx.query(`
    select count(*)::int visitas, greatest(1, ceil(extract(epoch from (now() - least(min(em), now() - interval '7 days'))) / 604800))::int semanas
      from visita where usuario_id = $1 and em > now() - interval '12 weeks'`, [u]);
  const { rows: lanc } = await cx.query(`
    select indicador, sum(quantidade) filter (where completo) q, count(*) filter (where not completo)::int incompletos
      from meta_lancamento where safra = $1 and usuario_id = $2 group by indicador`, [safra, u]);
  const manual = (k) => Number(lanc.find((l) => l.indicador === k)?.q ?? 0);
  // Comparativo do caderno com o protocolo completo conta sozinho; o lançado à mão soma.
  const { rows: [ens] } = await cx.query(`
    select count(*)::int n from ensaio e where e.safra = $1 and e.por_usuario = $2 and e.tipo = 'comparativo' and e.status <> 'cancelado'
       and e.talhao_id is not null and e.manejo is not null and e.semeadura_acompanhada and e.identificacao_fisica
       and (select count(distinct t.cultivar) from ensaio_tratamento t where t.ensaio_id = e.id) >= 2`, [safra, u]);

  const realizado = {
    vendas: r2(Number(vend.sc)), eventos: manual('eventos'), comparativos: manual('comparativos') + ens.n, novas_areas: gd.areas,
    acompanhadas: gd.acompanhadas, avaliacoes: av.n, emplacamento: manual('emplacamento'), carteira: cart.n,
    relacionamento: r2(rel.visitas / rel.semanas), protocolo: manual('protocolo'), north_show: manual('north_show'),
  };
  const indicadores = Object.entries(INDICADORES).map(([k, def]) => {
    const m = metaDe(k);
    // Avaliações: o alvo é o maior entre o fixo e 4 por área.
    const alvo = k === 'avaliacoes' ? Math.max(m.alvo, 4 * gd.areas) : m.alvo;
    const pct = alvo > 0 ? r2((realizado[k] / alvo) * 100) : null;
    const pontos = r2(Math.min(m.peso, (m.peso * realizado[k]) / alvo));
    return { indicador: k, nome: def.nome, fonte: def.fonte, alvo, peso: m.peso, metaPropria: m.propria, realizado: realizado[k], pct, pontos,
      incompletos: lanc.find((l) => l.indicador === k)?.incompletos ?? 0 };
  });
  const score = r2(indicadores.reduce((t, i) => t + i.pontos, 0));
  const pesoTotal = indicadores.reduce((t, i) => t + i.peso, 0);
  let roi = null;
  if (valores) {
    const contrib = Number(await regra(cx, safra, 'promotor_contribuicao_sc')) || 40;
    const { rows: [custo] } = await cx.query(`
      select sum(case cc.recorrencia when 'mensal' then cc.valor * 12 else cc.valor end) total, bool_or(cc.valor is null) incompleto
        from colaborador c join colaborador_custo cc on cc.colaborador_id = c.id where c.usuario_id = $1`, [u]);
    const contribuicao = r2(realizado.vendas * contrib);
    const c = custo?.total === null || custo?.total === undefined ? null : Number(custo.total);
    roi = { contribuicaoSc: contrib, contribuicao, custoAnual: c, custoIncompleto: !!custo?.incompleto, roi: c ? r2(contribuicao / c) : null };
  }
  return {
    safra, usuario: { id: usuario.id, nome: usuario.nome, veValores: usuario.ve_valores }, mostraValores: valores,
    score, pesoTotal, indicadores, influenciadasSc: r2(Number(infl.sc)), areasCompletas: gd.completas, roi,
  };
}

export function painel(ctx, { safra, usuarioId } = {}) {
  const s = safraValida(safra);
  const u = quem(ctx, usuarioId);
  if (!u) throw new ErroDeUso('diga de quem', 'usuarioId');
  return comContexto(ctx, async (cx) => calcular(cx, s, u, (await podeVerValores(cx, ctx)) && (ehGestor(ctx) || u === ctx.usuario)));
}

/** Gestor: o score de cada consultor/promotor, para comparar. */
export function equipe(ctx, { safra } = {}) {
  soGestor(ctx);
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`select id from usuario where ativo and papel = 'consultor' order by nome`);
    const out = [];
    for (const r of rows) {
      const p = await calcular(cx, s, r.id, false);
      out.push({ usuarioId: r.id, nome: p.usuario.nome, veValores: p.usuario.veValores, score: p.score, vendas: p.indicadores[0].realizado, influenciadasSc: p.influenciadasSc });
    }
    return out.sort((a, b) => b.score - a.score);
  });
}

export function definirMeta(ctx, corpo = {}) {
  soGestor(ctx, 'metas oficiais: só o gestor edita');
  const s = safraValida(corpo.safra);
  const u = uuidValido(corpo.usuarioId, 'usuarioId');
  const ind = umDe(corpo.indicador, Object.keys(INDICADORES), 'indicador');
  const alvo = Number(corpo.alvo), peso = corpo.peso === undefined ? INDICADORES[ind].peso : Number(corpo.peso);
  if (!(alvo > 0)) throw new ErroDeUso('alvo deve ser maior que zero', 'alvo');
  if (!(peso >= 0 && peso <= 100)) throw new ErroDeUso('peso de 0 a 100', 'peso');
  return comContexto(ctx, async (cx) => {
    await cx.query(`insert into meta (tenant_id, safra, usuario_id, indicador, alvo, peso) values (app.tenant_atual(), $1, $2, $3, $4, $5)
                    on conflict (tenant_id, safra, usuario_id, indicador) do update set alvo = excluded.alvo, peso = excluded.peso`, [s, u, ind, alvo, peso]);
    return calcular(cx, s, u, true);
  });
}

export function lancar(ctx, corpo = {}) {
  const s = safraValida(corpo.safra);
  const u = quem(ctx, corpo.usuarioId);
  const ind = umDe(corpo.indicador, MANUAIS, 'indicador');
  const q = corpo.quantidade === undefined ? 1 : Number(corpo.quantidade);
  if (!(q > 0)) throw new ErroDeUso('quantidade deve ser maior que zero', 'quantidade');
  const data = corpo.data && /^\d{4}-\d{2}-\d{2}$/.test(corpo.data) ? corpo.data : null;
  return comContexto(ctx, async (cx) => {
    await cx.query(`insert into meta_lancamento (tenant_id, safra, usuario_id, indicador, quantidade, data, descricao, completo, por_usuario)
                    values (app.tenant_atual(), $1, $2, $3, $4, coalesce($5::date, current_date), $6, $7, app.usuario_atual())`,
    [s, u, ind, q, data, corpo.descricao ? String(corpo.descricao).slice(0, 300) : null, corpo.completo !== false]);
    return calcular(cx, s, u, await podeVerValores(cx, ctx));
  });
}

export function lancamentos(ctx, { safra, usuarioId } = {}) {
  const s = safraValida(safra);
  const u = quem(ctx, usuarioId);
  return comContexto(ctx, async (cx) => (await cx.query(`
    select id, indicador, quantidade, data, descricao, completo from meta_lancamento where safra = $1 and usuario_id = $2 order by data desc, criado_em desc`, [s, u]))
    .rows.map((l) => ({ ...l, quantidade: Number(l.quantidade), nome: INDICADORES[l.indicador]?.nome ?? l.indicador })));
}

export function mudarVeValores(ctx, usuarioId, corpo = {}) {
  soGestor(ctx);
  const u = uuidValido(usuarioId, 'usuarioId');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('update usuario set ve_valores = $2 where id = $1 returning id, nome, ve_valores', [u, !!corpo.veValores]);
    if (!rows[0]) throw new NaoEncontrado('usuário');
    return { id: rows[0].id, nome: rows[0].nome, veValores: rows[0].ve_valores };
  });
}
