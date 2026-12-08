import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito, soGestor } from '../../http/erros.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import { safraValida, ajustes } from '../comercial/service.js';
import { proximoNumero, registrarHistorico } from '../comercial/repository.js';
import { contraprestacao } from '../financeiro/service.js';
import { funilCredito } from '../oficial/service.js';

// Agenda Mestre, Central do Dia e lixeira.
//
// Tarefa não some: conclui (com desfecho) ou cancela (com motivo). O consultor
// vê as dele (responsável ou criador); o gestor vê todas.

export const STATUS = ['a_fazer', 'agendado', 'em_andamento', 'aguardando_cliente', 'aguardando_interno', 'reagendar', 'concluido', 'cancelado'];
const ABERTOS = STATUS.filter((s) => !['concluido', 'cancelado'].includes(s));
const PRIORIDADES = ['urgente', 'importante', 'circunstancial'];
const DESFECHOS = ['venda', 'bonificacao', 'pedido', 'contato', 'sem_avanco', 'perdido'];
const hoje = () => new Date().toISOString().slice(0, 10);
const dataOk = (v, campo) => {
  if (v === undefined || v === null || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new ErroDeUso(`${campo} deve ser AAAA-MM-DD`, campo);
  return String(v);
};
const horaOk = (v) => {
  if (v === undefined || v === null || v === '') return null;
  if (!/^\d{2}:\d{2}$/.test(String(v))) throw new ErroDeUso('hora deve ser HH:MM', 'hora');
  return String(v);
};
const ehGestor = (ctx) => !ctx.usuario || ctx.papel === 'gestor';
const n = (v) => (v === null || v === undefined ? null : Number(v));

const SQL = `
  select t.*, p.nome as produtor, ng.codigo as negocio_codigo, ng.cultivar as negocio_cultivar, u.nome as responsavel,
         coalesce((select json_agg(json_build_object('id', s.id, 'texto', s.texto, 'feita', s.feita) order by s.ordem, s.texto)
                     from tarefa_subtarefa s where s.tarefa_id = t.id), '[]') as subtarefas
    from tarefa t left join produtor p on p.id = t.produtor_id left join negocio ng on ng.id = t.negocio_id
    left join usuario u on u.id = t.responsavel_id`;

function formatar(t) {
  return {
    id: t.id, codigo: t.codigo, titulo: t.titulo, descricao: t.descricao, tipo: t.tipo, status: t.status, prioridade: t.prioridade,
    produtorId: t.produtor_id, produtor: t.produtor, negocioId: t.negocio_id, negocio: t.negocio_codigo, negocioCultivar: t.negocio_cultivar,
    responsavelId: t.responsavel_id, responsavel: t.responsavel, venceEm: t.vence_em, hora: t.hora ? String(t.hora).slice(0, 5) : null, local: t.local,
    origem: t.origem, anteriorId: t.anterior_id, desfechos: t.desfechos, relato: t.relato, motivoCancelamento: t.motivo_cancelamento,
    checkinEm: t.checkin_em, checkoutEm: t.checkout_em, visitaId: t.visita_id, subtarefas: t.subtarefas, versao: t.versao,
    criadoEm: t.criado_em, concluidaEm: t.concluida_em,
    atrasada: ABERTOS.includes(t.status) && t.vence_em && t.vence_em < hoje(),
  };
}

async function ver(cx, ctx, id) {
  const { rows } = await cx.query(`${SQL} where t.id = $1`, [id]);
  const t = rows[0];
  if (!t) throw new NaoEncontrado('tarefa');
  if (!ehGestor(ctx) && t.responsavel_id !== ctx.usuario && t.criado_por !== ctx.usuario) throw new NaoEncontrado('tarefa');
  return t;
}

async function historico(cx, tarefaId, campo, de, para) {
  await cx.query(`insert into tarefa_historico (tenant_id, tarefa_id, campo, de, para, por_usuario) values (app.tenant_atual(), $1, $2, $3, $4, app.usuario_atual())`,
    [tarefaId, campo, de == null ? null : String(de), para == null ? null : String(para)]);
}

function camposDoCorpo(corpo, parcial) {
  const c = {};
  const tem = (k) => !parcial || Object.hasOwn(corpo, k);
  if (tem('titulo')) c.titulo = textoObrigatorio(corpo.titulo, 'titulo', 200);
  if (tem('descricao')) c.descricao = corpo.descricao ? String(corpo.descricao).slice(0, 2000) : null;
  if (tem('tipo')) c.tipo = umDe(corpo.tipo, ['tarefa', 'visita', 'ligacao', 'reuniao'], 'tipo', 'tarefa');
  if (tem('status')) c.status = umDe(corpo.status, STATUS.filter((s) => !['concluido', 'cancelado'].includes(s)), 'status', corpo.venceEm ? 'agendado' : 'a_fazer');
  if (tem('prioridade')) c.prioridade = umDe(corpo.prioridade, PRIORIDADES, 'prioridade', 'importante');
  if (tem('produtorId')) c.produtor_id = corpo.produtorId ? uuidValido(corpo.produtorId, 'produtorId') : null;
  if (tem('negocioId')) c.negocio_id = corpo.negocioId ? uuidValido(corpo.negocioId, 'negocioId') : null;
  if (tem('responsavelId')) c.responsavel_id = corpo.responsavelId ? uuidValido(corpo.responsavelId, 'responsavelId') : null;
  if (tem('venceEm')) c.vence_em = dataOk(corpo.venceEm, 'venceEm');
  if (tem('hora')) c.hora = horaOk(corpo.hora);
  if (tem('local')) c.local = corpo.local ? String(corpo.local).slice(0, 200) : null;
  return c;
}

export async function criarNoContexto(cx, ctx, c, extra = {}) {
  if (c.produtor_id) {
    const { rows } = await cx.query('select 1 from produtor_vinculo where produtor_id = $1', [c.produtor_id]);
    if (!rows.length) throw new ErroDeUso('produtor não está na carteira desta empresa', 'produtorId');
  }
  if (extra.clienteId) {
    const { rows } = await cx.query(`${SQL} where t.cliente_id = $1`, [extra.clienteId]);
    if (rows[0]) return { tarefa: formatar(rows[0]), repetida: true };
  }
  // A mesma tarefa aberta para o mesmo cliente no mesmo dia já existe: devolve ela.
  const { rows: igual } = await cx.query(`
    select id from tarefa where status = any($1) and lower(titulo) = lower($2) and coalesce(produtor_id::text, '') = coalesce($3::text, '')
       and coalesce(vence_em, '1900-01-01') = coalesce($4::date, '1900-01-01') limit 1`, [ABERTOS, c.titulo, c.produtor_id ?? null, c.vence_em ?? null]);
  if (igual.length) throw new Conflito('já existe essa tarefa aberta', formatar((await cx.query(`${SQL} where t.id = $1`, [igual[0].id])).rows[0]));
  const codigo = `TAR-${String(await proximoNumero(cx, 'TAR')).padStart(4, '0')}`;
  const responsavel = c.responsavel_id ?? ctx.usuario ?? null;
  const { rows } = await cx.query(`
    insert into tarefa (tenant_id, codigo, cliente_id, titulo, descricao, tipo, status, prioridade, produtor_id, negocio_id, responsavel_id,
                        vence_em, hora, local, origem, anterior_id, criado_por)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, app.usuario_atual()) returning id`,
  [codigo, extra.clienteId ?? null, c.titulo, c.descricao ?? null, c.tipo ?? 'tarefa', c.status ?? (c.vence_em ? 'agendado' : 'a_fazer'), c.prioridade ?? 'importante',
    c.produtor_id ?? null, c.negocio_id ?? null, responsavel, c.vence_em ?? null, c.hora ?? null, c.local ?? null, extra.origem ?? 'manual', extra.anteriorId ?? null]);
  for (const [i, s] of (extra.subtarefas ?? []).entries()) {
    await cx.query('insert into tarefa_subtarefa (tenant_id, tarefa_id, texto, ordem) values (app.tenant_atual(), $1, $2, $3)', [rows[0].id, String(s).slice(0, 300), i]);
  }
  await historico(cx, rows[0].id, 'status', null, c.status ?? 'a_fazer');
  return { tarefa: formatar((await cx.query(`${SQL} where t.id = $1`, [rows[0].id])).rows[0]), repetida: false };
}

export function criar(ctx, corpo = {}) {
  const c = camposDoCorpo(corpo, false);
  const subtarefas = Array.isArray(corpo.subtarefas) ? corpo.subtarefas.filter(Boolean).slice(0, 30) : [];
  return comContexto(ctx, (cx) => criarNoContexto(cx, ctx, c, { clienteId: corpo.clienteId ? String(corpo.clienteId).slice(0, 80) : null, origem: umDe(corpo.origem, ['manual', 'radar', 'ia', 'ajuste'], 'origem', 'manual'), subtarefas }));
}

export function listar(ctx, { de, ate, status, responsavelId, produtorId, escopo } = {}) {
  const d0 = dataOk(de, 'de'), d1 = dataOk(ate, 'ate');
  const sts = status === 'abertas' ? ABERTOS : status ? [umDe(status, STATUS, 'status')] : null;
  if (responsavelId) uuidValido(responsavelId, 'responsavelId');
  if (produtorId) uuidValido(produtorId, 'produtorId');
  const minhas = !ehGestor(ctx) || escopo === 'minha';
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`${SQL}
      where ($1::date is null or t.vence_em >= $1) and ($2::date is null or t.vence_em <= $2) and ($3::text[] is null or t.status = any($3))
        and ($4::uuid is null or t.responsavel_id = $4) and ($5::uuid is null or t.produtor_id = $5)
        and ($6::uuid is null or t.responsavel_id = $6 or t.criado_por = $6)
      order by t.vence_em nulls last, t.hora nulls last,
               case t.prioridade when 'urgente' then 0 when 'importante' then 1 else 2 end, t.criado_em`,
    [d0, d1, sts, responsavelId ?? null, produtorId ?? null, minhas ? ctx.usuario ?? null : null]);
    return rows.map(formatar);
  });
}

export function obter(ctx, id) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const t = formatar(await ver(cx, ctx, id));
    const { rows } = await cx.query('select h.*, u.nome as por from tarefa_historico h left join usuario u on u.id = h.por_usuario where h.tarefa_id = $1 order by h.em desc', [id]);
    return { ...t, historico: rows.map((h) => ({ campo: h.campo, de: h.de, para: h.para, por: h.por, em: h.em })) };
  });
}

export function atualizar(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const c = camposDoCorpo(corpo, true);
  return comContexto(ctx, async (cx) => {
    const t = await ver(cx, ctx, id);
    if (['concluido', 'cancelado'].includes(t.status)) throw new Conflito('tarefa encerrada não muda: crie outra', formatar(t));
    if (corpo.versao !== undefined && Number(corpo.versao) !== t.versao) throw new Conflito('a tarefa mudou desde que você abriu', formatar(t));
    for (const [col, v] of Object.entries(c)) {
      const antes = t[col] === null || t[col] === undefined ? null : String(t[col]).slice(0, col === 'hora' ? 5 : undefined);
      if (antes === (v === null ? null : String(v))) continue;
      await cx.query(`update tarefa set ${col} = $2 where id = $1`, [id, v]);
      await historico(cx, id, col, antes, v);
    }
    // Reagendar com data nova volta a "agendado".
    if (c.vence_em && t.status === 'reagendar' && !c.status) { await cx.query(`update tarefa set status = 'agendado' where id = $1`, [id]); await historico(cx, id, 'status', 'reagendar', 'agendado'); }
    if (Array.isArray(corpo.subtarefas)) {
      for (const s of corpo.subtarefas) {
        if (s.id) await cx.query('update tarefa_subtarefa set feita = coalesce($2, feita), texto = coalesce($3, texto) where id = $1 and tarefa_id = $4', [uuidValido(s.id, 'subtarefa'), typeof s.feita === 'boolean' ? s.feita : null, s.texto ? String(s.texto).slice(0, 300) : null, id]);
        else if (s.texto) await cx.query('insert into tarefa_subtarefa (tenant_id, tarefa_id, texto, ordem) values (app.tenant_atual(), $1, $2, 99)', [id, String(s.texto).slice(0, 300)]);
      }
    }
    await cx.query('update tarefa set versao = versao + 1 where id = $1', [id]);
    return formatar(await ver(cx, ctx, id));
  });
}

/** Check-in na visita: marca a hora e (se houver) a posição, e registra a visita do cliente. */
export function checkin(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const lat = corpo.lat === undefined || corpo.lat === null ? null : Number(corpo.lat);
  const lng = corpo.lng === undefined || corpo.lng === null ? null : Number(corpo.lng);
  if ((lat !== null && (!Number.isFinite(lat) || Math.abs(lat) > 90)) || (lng !== null && (!Number.isFinite(lng) || Math.abs(lng) > 180))) throw new ErroDeUso('posição inválida');
  return comContexto(ctx, async (cx) => {
    const t = await ver(cx, ctx, id);
    if (t.checkin_em) throw new Conflito('check-in já feito', formatar(t));
    if (!ABERTOS.includes(t.status)) throw new Conflito('tarefa encerrada', formatar(t));
    let visitaId = null;
    if (t.produtor_id) {
      const { rows } = await cx.query(`insert into visita (tenant_id, produtor_id, usuario_id, observacao) values (app.tenant_atual(), $1, $2, $3) returning id`,
        [t.produtor_id, ctx.usuario ?? null, `${t.codigo}: ${t.titulo}`.slice(0, 500)]);
      visitaId = rows[0].id;
    }
    await cx.query(`update tarefa set checkin_em = now(), checkin_lat = $2, checkin_lng = $3, visita_id = $4, status = 'em_andamento', versao = versao + 1 where id = $1`, [id, lat, lng, visitaId]);
    await historico(cx, id, 'status', t.status, 'em_andamento');
    return formatar(await ver(cx, ctx, id));
  });
}

/**
 * Concluir: como terminou (pode ser mais de um), o que aconteceu, próxima ação
 * (vira tarefa nova). Perdido leva a oportunidade a perdido. Venda/bonificação
 * devolve o pedido de abrir o lançamento do cliente.
 */
export function concluir(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const desfechos = Array.isArray(corpo.desfechos) ? [...new Set(corpo.desfechos.map((d) => umDe(d, DESFECHOS, 'desfechos')))] : [];
  if (!desfechos.length) throw new ErroDeUso('diga como terminou', 'desfechos');
  const relato = corpo.relato ? String(corpo.relato).slice(0, 4000) : null;
  const negocioId = corpo.negocioId ? uuidValido(corpo.negocioId, 'negocioId') : null;
  const proxima = corpo.proximaAcao?.titulo ? {
    titulo: textoObrigatorio(corpo.proximaAcao.titulo, 'proximaAcao.titulo', 200), vence_em: dataOk(corpo.proximaAcao.venceEm, 'proximaAcao.venceEm'),
    prioridade: umDe(corpo.proximaAcao.prioridade, PRIORIDADES, 'proximaAcao.prioridade', 'importante'), tipo: umDe(corpo.proximaAcao.tipo, ['tarefa', 'visita', 'ligacao', 'reuniao'], 'proximaAcao.tipo', 'tarefa'),
  } : null;
  if (desfechos.includes('perdido') && !corpo.motivoPerda) throw new ErroDeUso('diga o motivo da perda', 'motivoPerda');
  return comContexto(ctx, async (cx) => {
    const t = await ver(cx, ctx, id);
    if (!ABERTOS.includes(t.status)) throw new Conflito('tarefa já encerrada', formatar(t));
    const neg = negocioId ?? t.negocio_id;
    await cx.query(`update tarefa set status = 'concluido', desfechos = $2, relato = $3, negocio_id = coalesce($4, negocio_id), concluida_em = now(),
                    checkout_em = case when checkin_em is not null then now() else checkout_em end, versao = versao + 1 where id = $1`, [id, desfechos, relato, neg]);
    await historico(cx, id, 'status', t.status, 'concluido');
    if (desfechos.includes('contato') && t.produtor_id && !t.visita_id) {
      await cx.query(`insert into visita (tenant_id, produtor_id, usuario_id, observacao) values (app.tenant_atual(), $1, $2, $3)`,
        [t.produtor_id, ctx.usuario ?? null, (relato ?? t.titulo).slice(0, 500)]);
    }
    let perdido = null;
    if (desfechos.includes('perdido') && neg) {
      const { rows } = await cx.query('select n.estagio, e.aberto from negocio n join estagio_negocio e on e.codigo = n.estagio where n.id = $1', [neg]);
      if (rows[0]?.aberto) {
        await cx.query(`update negocio set estagio = 'perdido', motivo = $2 where id = $1`, [neg, String(corpo.motivoPerda).slice(0, 300)]);
        await registrarHistorico(cx, neg, { campo: 'estagio', de: rows[0].estagio, para: 'perdido', origem: 'agenda', observacao: String(corpo.motivoPerda).slice(0, 300) });
        perdido = neg;
      }
    }
    let nova = null;
    if (proxima) {
      nova = (await criarNoContexto(cx, ctx, { ...proxima, produtor_id: t.produtor_id, negocio_id: neg && !perdido ? neg : null, responsavel_id: t.responsavel_id },
        { origem: 'conclusao', anteriorId: id, clienteId: corpo.clienteId ? `${corpo.clienteId}:proxima` : null })).tarefa;
    }
    return {
      tarefa: formatar(await ver(cx, ctx, id)), proximaTarefa: nova, negocioPerdido: perdido,
      abrirLancamento: desfechos.some((d) => ['venda', 'bonificacao', 'pedido'].includes(d)) && t.produtor_id
        ? { produtorId: t.produtor_id, negocioId: perdido ? null : neg, tipo: desfechos.includes('venda') ? 'venda' : desfechos.includes('bonificacao') ? 'bonificacao' : 'pedido' } : null,
    };
  });
}

export function cancelar(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const motivo = textoObrigatorio(corpo.motivo, 'motivo', 300);
  return comContexto(ctx, async (cx) => {
    const t = await ver(cx, ctx, id);
    if (!ABERTOS.includes(t.status)) throw new Conflito('tarefa já encerrada', formatar(t));
    await cx.query(`update tarefa set status = 'cancelado', motivo_cancelamento = $2, versao = versao + 1 where id = $1`, [id, motivo]);
    await historico(cx, id, 'status', t.status, 'cancelado');
    return { ok: true };
  });
}

/* ------------------------------------------------------------ Central do Dia */

export async function central(ctx, { safra, escopo } = {}) {
  const s = safraValida(safra);
  const minha = escopo === 'minha' || !ehGestor(ctx);
  const ate = hoje();
  const fazerHoje = (await listar(ctx, { ate, status: 'abertas', escopo: minha ? 'minha' : undefined }))
    .concat(await listar(ctx, { status: 'abertas', escopo: minha ? 'minha' : undefined }).then((l) => l.filter((t) => !t.venceEm)))
    .sort((a, b) => PRIORIDADES.indexOf(a.prioridade) - PRIORIDADES.indexOf(b.prioridade) || String(a.venceEm ?? '9').localeCompare(String(b.venceEm ?? '9')));
  const base = await comContexto(ctx, async (cx) => {
    const { rows: [tot] } = await cx.query(`
      select coalesce(sum(vendido), 0) as vendido, coalesce(sum(potencial_sc), 0) as potencial, coalesce(sum(ponderado), 0) as ponderado
        from app.clientes_comerciais($1)`, [s]);
    const { rows: quentes } = await cx.query(`
      select n.id, n.codigo, n.cultivar, p.nome as produtor, n.produtor_id, n.estagio, e.nome as estagio_nome, n.fechar_ate,
             coalesce(nullif(n.vol_provavel, 0), n.vol_potencial) as volume, coalesce(n.probabilidade, e.probabilidade) as prob
        from negocio n join estagio_negocio e on e.codigo = n.estagio and e.aberto join produtor p on p.id = n.produtor_id
       where n.safra = $1 and coalesce(n.probabilidade, e.probabilidade) >= 50
       order by coalesce(nullif(n.vol_provavel, 0), n.vol_potencial, 0) * coalesce(n.probabilidade, e.probabilidade) desc limit 8`, [s]);
    const { rows: ritmo } = await cx.query(`
      select to_char(date_trunc('week', m.data), 'YYYY-MM-DD') as semana, sum(m.sacas) as sacas
        from movimentacao m where m.safra = $1 and m.cancelada_em is null and m.tipo in ('venda', 'gd') and m.data >= current_date - 56
       group by 1 order by 1`, [s]);
    const { rows: visitas } = await cx.query(`
      select to_char(date_trunc('week', v.em), 'YYYY-MM-DD') as semana, count(*)::int as visitas
        from visita v where v.em >= now() - interval '56 days' and ($1::uuid is null or v.usuario_id = $1) group by 1 order by 1`, [minha ? ctx.usuario ?? null : null]);
    const { rows: mes } = await cx.query(`
      select to_char(d, 'YYYY-MM-DD') as dia,
             (select count(*) from visita v where v.em::date = d and ($1::uuid is null or v.usuario_id = $1))::int as visitas,
             (select count(*) from tarefa t where t.vence_em = d and t.status <> 'cancelado' and ($1::uuid is null or t.responsavel_id = $1))::int as tarefas
        from generate_series(date_trunc('month', current_date), date_trunc('month', current_date) + interval '1 month - 1 day', interval '1 day') d`, [minha ? ctx.usuario ?? null : null]);
    const { rows: risco } = await cx.query(`
      select produtor_id, nome, prioridade, ultima_visita from app.clientes_comerciais($1)
       where prioridade in ('P1', 'P2') and coalesce(relacionamento, '') <> 'sem_acesso'
         and (ultima_visita is null or ultima_visita < now() - interval '30 days')
       order by ultima_visita nulls first limit 10`, [s]);
    const { rows: [pend] } = await cx.query(`
      select (select count(*) from pedido_cia where safra = $1 and produtor_id is null)::int as pedidos_sem_cliente,
             (select count(*) from rnc where safra = $1 and status in ('aberta', 'em_analise', 'contestada'))::int as rnc_abertas,
             (select count(*) from importacao where estado = 'previa')::int as importacoes_em_previa`, [s]);
    return { tot, quentes, ritmo, visitas, mes, risco, pend };
  });
  const aj = await ajustes(ctx, { safra: s });
  let contra = null;
  if (ehGestor(ctx)) contra = (await contraprestacao(ctx, { safra: s })).totais;
  const cred = await funilCredito(ctx, { safra: s });
  const vendido = Number(base.tot.vendido), potencial = Number(base.tot.potencial);
  const chips = [];
  if (aj.quantos) chips.push({ tipo: 'ajustes', texto: `${aj.quantos} ajuste(s) de CRM`, aba: 'ajustes' });
  if (base.pend.pedidos_sem_cliente) chips.push({ tipo: 'oficial', texto: `${base.pend.pedidos_sem_cliente} pedido(s) oficial(is) sem cliente`, aba: 'oficial' });
  if (cred.travados.clientes) chips.push({ tipo: 'credito', texto: `${cred.travados.clientes} cliente(s) travado(s) no crédito`, aba: 'credito' });
  if (base.pend.rnc_abertas) chips.push({ tipo: 'rnc', texto: `${base.pend.rnc_abertas} RNC aberta(s)`, aba: 'rnc' });
  if (base.pend.importacoes_em_previa) chips.push({ tipo: 'importacao', texto: `${base.pend.importacoes_em_previa} importação(ões) esperando aplicar`, aba: 'importacao' });
  const atrasadas = fazerHoje.filter((t) => t.atrasada).length;
  if (atrasadas) chips.push({ tipo: 'tarefas', texto: `${atrasadas} tarefa(s) atrasada(s)`, aba: 'agenda' });
  return {
    safra: s, escopo: minha ? 'minha' : 'consolidada',
    cartoes: {
      vendido, pipeline: Math.round(Number(base.tot.ponderado)), contraprestacaoProjetada: contra?.projetado ?? null,
      share: potencial > 0 ? Math.round((vendido / potencial) * 1000) / 10 : null,
    },
    chips, fazerHoje: fazerHoje.slice(0, 30),
    quentes: base.quentes.map((q) => ({ id: q.id, codigo: q.codigo, produtorId: q.produtor_id, produtor: q.produtor, cultivar: q.cultivar, estagio: q.estagio_nome, volume: n(q.volume), probabilidade: n(q.prob), fecharAte: q.fechar_ate })),
    ritmo: base.ritmo.map((r) => ({ semana: r.semana, sacas: Number(r.sacas) })),
    visitasPorSemana: base.visitas,
    mapaDoMes: base.mes,
    riscoRelacionamento: base.risco.map((r) => ({ produtorId: r.produtor_id, nome: r.nome, prioridade: r.prioridade, ultimaVisita: r.ultima_visita })),
  };
}

/* -------------------------------------------------------------------- lixeira */

const ORIGENS_LIXEIRA = {
  tarefa: { sql: `select id, codigo as ref, titulo as resumo, motivo_cancelamento as motivo, null::timestamptz as em from tarefa where status = 'cancelado'`, restaura: true },
  movimentacao: { sql: `select m.id, m.codigo as ref, concat(p.nome, ' · ', m.sacas::numeric(12,0), ' sc ', m.cultivar, ' (', m.tipo, ')') as resumo, m.motivo_cancelamento as motivo, m.cancelada_em as em
                          from movimentacao m join produtor p on p.id = m.produtor_id where m.cancelada_em is not null`, restaura: false },
  despesa: { sql: `select id, to_char(data, 'DD/MM/YYYY') as ref, concat(descricao, ' · ', categoria) as resumo, motivo_cancelamento as motivo, cancelada_em as em from despesa where cancelada_em is not null`, restaura: true },
  recebimento: { sql: `select id, to_char(data, 'DD/MM/YYYY') as ref, descricao as resumo, motivo_cancelamento as motivo, cancelado_em as em from recebimento where cancelado_em is not null`, restaura: true },
  aquisicao: { sql: `select id, coalesce(numero_sap, cultivar) as ref, concat(cultivar, ' · ', sacas::numeric(12,0), ' sc') as resumo, motivo_cancelamento as motivo, cancelada_em as em from aquisicao where cancelada_em is not null`, restaura: true },
  estoque_canal_entrada: { sql: `select e.id, c.nome as ref, concat(e.cultivar, ' · ', e.sacas::numeric(12,0), ' sc') as resumo, e.motivo_cancelamento as motivo, e.cancelada_em as em
                                   from estoque_canal_entrada e join parceiro c on c.id = e.canal_id where e.cancelada_em is not null`, restaura: true },
  pedido_manual: { sql: `select pm.id, pm.codigo as ref, concat(p.nome, ' · ', pm.cultivar) as resumo, pm.motivo as motivo, pm.atualizado_em as em
                           from pedido_manual pm join produtor p on p.id = pm.produtor_id where pm.status = 'cancelado'`, restaura: false },
};
const ROTULO_LIXEIRA = { tarefa: 'Tarefa', movimentacao: 'Movimentação', despesa: 'Despesa', recebimento: 'Recebimento', aquisicao: 'Aquisição', estoque_canal_entrada: 'Estoque de canal', pedido_manual: 'Pedido lançado' };

export function lixeira(ctx) {
  return comContexto(ctx, async (cx) => {
    const itens = [];
    for (const [tipo, o] of Object.entries(ORIGENS_LIXEIRA)) {
      const { rows } = await cx.query(o.sql);
      for (const r of rows) itens.push({ tipo, tipoNome: ROTULO_LIXEIRA[tipo], id: r.id, ref: r.ref, resumo: r.resumo, motivo: r.motivo, em: r.em, restauravel: o.restaura });
    }
    itens.sort((a, b) => String(b.em ?? '').localeCompare(String(a.em ?? '')));
    return { itens, nota: 'Nada é apagado. Movimentação cancelada não volta (lance de novo, o livro só acrescenta); o resto se restaura.' };
  });
}

export function restaurar(ctx, tipo, id) {
  soGestor(ctx, 'só o gestor restaura da lixeira');
  const t = umDe(tipo, Object.keys(ORIGENS_LIXEIRA), 'tipo');
  uuidValido(id, 'id');
  if (!ORIGENS_LIXEIRA[t].restaura) throw new ErroDeUso(t === 'movimentacao' ? 'movimentação cancelada não volta: lance de novo' : 'esse item não se restaura');
  return comContexto(ctx, async (cx) => {
    const sql = {
      tarefa: `update tarefa set status = 'a_fazer', motivo_cancelamento = null, versao = versao + 1 where id = $1 and status = 'cancelado' returning id`,
      despesa: 'update despesa set cancelada_em = null, motivo_cancelamento = null where id = $1 and cancelada_em is not null returning id',
      recebimento: 'update recebimento set cancelado_em = null, motivo_cancelamento = null where id = $1 and cancelado_em is not null returning id',
      aquisicao: 'update aquisicao set cancelada_em = null, motivo_cancelamento = null where id = $1 and cancelada_em is not null returning id',
      estoque_canal_entrada: 'update estoque_canal_entrada set cancelada_em = null, motivo_cancelamento = null where id = $1 and cancelada_em is not null returning id',
    }[t];
    try {
      const { rows } = await cx.query(sql, [id]);
      if (!rows.length) throw new NaoEncontrado('item na lixeira');
    } catch (e) { if (e.code === '23505') throw new Conflito('já existe um igual ativo: não dá para restaurar'); throw e; }
    if (t === 'tarefa') await historico(cx, id, 'status', 'cancelado', 'a_fazer');
    return { ok: true };
  });
}
