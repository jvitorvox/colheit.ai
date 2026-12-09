import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito, traduzirErroDeBanco } from '../../http/erros.js';
import { textoObrigatorio, umDe, uuidValido } from '../cadastro/validar.js';
import * as comercial from '../comercial/service.js';
import * as agenda from '../agenda/service.js';
import * as registro from '../ia/service.js';

// Sincronização central.
//
// O aparelho trabalha sem sinal e entrega depois, em lote. Cada item tem um
// clienteId gerado no aparelho; reenviar o mesmo devolve a resposta guardada,
// então o lote pode ser repetido quantas vezes a rede pedir. O que chega em
// conflito (a ficha mudou no servidor) ou recusado fica na fila central até
// alguém aplicar mesmo assim, corrigir ou descartar.

/** O que um aparelho pode entregar. Nada de caminho livre: só estas portas. */
const TIPOS = {
  pedido_manual: { nome: 'Pedido lançado', fazer: (ctx, c) => comercial.lancarPedido(ctx, c) },
  lancamento: { nome: 'Lançamento de venda', fazer: (ctx, c) => comercial.lancarFormulario(ctx, c) },
  negocio_atualizar: { nome: 'Negócio (edição)', alvo: true, fazer: (ctx, c, id) => comercial.atualizarNegocio(ctx, id, c) },
  tarefa: { nome: 'Tarefa nova', fazer: (ctx, c) => agenda.criar(ctx, c) },
  tarefa_atualizar: { nome: 'Tarefa (edição)', alvo: true, fazer: (ctx, c, id) => agenda.atualizar(ctx, id, c) },
  tarefa_checkin: { nome: 'Check-in', alvo: true, fazer: (ctx, c, id) => agenda.checkin(ctx, id, c) },
  tarefa_concluir: { nome: 'Conclusão de tarefa', alvo: true, fazer: (ctx, c, id) => agenda.concluir(ctx, id, c) },
  registro: { nome: 'Registro do dia', fazer: (ctx, c) => registro.registrar(ctx, c) },
};
const LIMITE_LOTE = 200;
const ehGestor = (ctx) => !ctx.usuario || ctx.papel === 'gestor';

export const tipos = () => Object.entries(TIPOS).map(([k, t]) => ({ tipo: k, nome: t.nome, alvo: !!t.alvo }));

function fmt(i) {
  return {
    id: i.id, clienteId: i.cliente_id, tipo: i.tipo, tipoNome: TIPOS[i.tipo]?.nome ?? i.tipo, alvoId: i.alvo_id, corpo: i.corpo,
    feitoEm: i.feito_em, status: i.status, erro: i.erro, atual: i.atual, resposta: i.resposta, tentativas: i.tentativas,
    recebidoEm: i.recebido_em, usuario: i.usuario ?? null, dispositivo: i.dispositivo, resolvidoEm: i.resolvido_em,
  };
}

/** Executa um item e diz como terminou. Erro desconhecido sobe (o lote para ali). */
async function executar(ctx, tipo, corpo, alvoId) {
  try {
    const resposta = await TIPOS[tipo].fazer(ctx, corpo, alvoId);
    return { status: 'ok', resposta };
  } catch (e0) {
    const e = traduzirErroDeBanco(e0);
    if (e.status === 409) return { status: 'conflito', erro: e.message, atual: e.atual ?? null };
    if (e.status >= 400 && e.status < 500) return { status: 'recusado', erro: e.message };
    throw e0;
  }
}

async function guardar(ctx, d, it, r) {
  return comContexto(ctx, async (cx) => (await cx.query(`
    insert into sync_item (tenant_id, usuario_id, dispositivo, cliente_id, tipo, alvo_id, corpo, feito_em, status, erro, atual, resposta)
    values (app.tenant_atual(), app.usuario_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    on conflict (tenant_id, cliente_id) do update set status = excluded.status, erro = excluded.erro, atual = excluded.atual,
      resposta = excluded.resposta, corpo = excluded.corpo, tentativas = sync_item.tentativas + 1, recebido_em = now()
    returning *`, [d, it.clienteId, it.tipo, it.alvoId, it.corpo, it.em, r.status, r.erro ?? null, r.atual ?? null, r.resposta ?? null])).rows[0]);
}

function validarItem(i, n) {
  if (!i || typeof i !== 'object') throw new ErroDeUso(`item ${n}: inválido`, 'itens');
  const tipo = umDe(i.tipo, Object.keys(TIPOS), `itens[${n}].tipo`);
  const clienteId = textoObrigatorio(i.clienteId, `itens[${n}].clienteId`, 80);
  const alvoId = TIPOS[tipo].alvo ? uuidValido(i.alvoId, `itens[${n}].alvoId`) : null;
  const em = i.em && !Number.isNaN(Date.parse(i.em)) ? new Date(i.em).toISOString() : null;
  const corpo = i.corpo && typeof i.corpo === 'object' ? i.corpo : {};
  // O clienteId do item vale para a escrita que aceita um: o reenvio não duplica.
  if (!TIPOS[tipo].alvo && corpo.clienteId === undefined) corpo.clienteId = clienteId;
  return { tipo, clienteId, alvoId, em, corpo };
}

/**
 * Recebe um lote do aparelho, na ordem em que as coisas aconteceram.
 * `pendentes` e `maisAntigoEm` são o que AINDA ficou no aparelho depois deste
 * lote — é com isso que o gestor vê trabalho parado no bolso de alguém.
 */
export async function receberLote(ctx, corpo = {}) {
  const dispositivo = textoObrigatorio(corpo.dispositivo, 'dispositivo', 80);
  const lista = Array.isArray(corpo.itens) ? corpo.itens : [];
  if (lista.length > LIMITE_LOTE) throw new ErroDeUso(`no máximo ${LIMITE_LOTE} itens por lote`, 'itens');
  const itens = lista.map(validarItem).sort((a, b) => String(a.em ?? '').localeCompare(String(b.em ?? '')));
  const resultados = [];
  let parou = null;
  for (const it of itens) {
    const ja = await comContexto(ctx, async (cx) => (await cx.query('select * from sync_item where cliente_id = $1', [it.clienteId])).rows[0]);
    if (ja && ['ok', 'descartado'].includes(ja.status)) { resultados.push({ ...fmt(ja), repetido: true }); continue; }
    let r;
    try { r = await executar(ctx, it.tipo, it.corpo, it.alvoId); } catch (e) { parou = { clienteId: it.clienteId, erro: 'falha no servidor: tente de novo' }; console.error('sync', e); break; }
    resultados.push({ ...fmt(await guardar(ctx, dispositivo, it, r)), repetido: false });
  }
  const pendentes = Math.max(0, Number(corpo.pendentes) || 0);
  const maisAntigo = corpo.maisAntigoEm && !Number.isNaN(Date.parse(corpo.maisAntigoEm)) ? new Date(corpo.maisAntigoEm).toISOString() : null;
  await comContexto(ctx, (cx) => cx.query(`
    insert into sync_dispositivo (tenant_id, usuario_id, dispositivo, descricao, pendentes, mais_antigo_em, ultimo_envio)
    values (app.tenant_atual(), app.usuario_atual(), $1, $2, $3, $4, now())
    on conflict (tenant_id, usuario_id, dispositivo) do update set descricao = coalesce(excluded.descricao, sync_dispositivo.descricao),
      pendentes = excluded.pendentes, mais_antigo_em = excluded.mais_antigo_em, ultimo_envio = now()`,
  [dispositivo, corpo.descricao ? String(corpo.descricao).slice(0, 120) : null, pendentes, maisAntigo]));
  const conta = (s) => resultados.filter((x) => x.status === s).length;
  return { recebidos: resultados.length, ok: conta('ok'), conflitos: conta('conflito'), recusados: conta('recusado'), parou, resultados };
}

/** O que o aparelho precisa para trabalhar sem sinal. */
export function pacote(ctx, { safra, dispositivo } = {}) {
  const s = comercial.safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const { rows: produtores } = await cx.query('select id, nome from produtor order by nome');
    const { rows: negocios } = await cx.query(`
      select n.id, n.codigo, n.produtor_id, p.nome produtor, n.cultivar, coalesce(n.vol_provavel, n.vol_potencial) volume, n.estagio, n.probabilidade
        from negocio n join estagio_negocio e on e.codigo = n.estagio join produtor p on p.id = n.produtor_id
       where n.safra = $1 and e.aberto order by p.nome`, [s]);
    const { rows: tarefas } = await cx.query(`
      select t.id, t.codigo, t.titulo, t.tipo, t.status, t.prioridade, t.produtor_id, p.nome produtor, t.vence_em, t.hora, t.versao
        from tarefa t left join produtor p on p.id = t.produtor_id
       where t.status not in ('concluido', 'cancelado') and ($1::uuid is null or t.responsavel_id = $1 or t.criado_por = $1)
       order by t.vence_em nulls last`, [ehGestor(ctx) ? null : ctx.usuario]);
    if (dispositivo && ctx.usuario) {
      await cx.query(`
        insert into sync_dispositivo (tenant_id, usuario_id, dispositivo, ultima_leitura) values (app.tenant_atual(), app.usuario_atual(), $1, now())
        on conflict (tenant_id, usuario_id, dispositivo) do update set ultima_leitura = now()`, [String(dispositivo).slice(0, 80)]);
    }
    return {
      safra: s, geradoEm: new Date().toISOString(), produtores,
      negocios: negocios.map((n) => ({ id: n.id, codigo: n.codigo, produtorId: n.produtor_id, produtor: n.produtor, cultivar: n.cultivar, volume: n.volume === null ? null : Number(n.volume), estagio: n.estagio, probabilidade: n.probabilidade })),
      tarefas: tarefas.map((t) => ({ id: t.id, codigo: t.codigo, titulo: t.titulo, tipo: t.tipo, status: t.status, prioridade: t.prioridade, produtorId: t.produtor_id, produtor: t.produtor, venceEm: t.vence_em, hora: t.hora, versao: t.versao })),
    };
  });
}

/** Painel: aparelhos (com o que ficou neles) e a fila central de problemas. */
export function painel(ctx) {
  return comContexto(ctx, async (cx) => {
    const meu = ehGestor(ctx) ? null : ctx.usuario;
    const { rows: aparelhos } = await cx.query(`
      select d.*, u.nome usuario from sync_dispositivo d join usuario u on u.id = d.usuario_id
       where ($1::uuid is null or d.usuario_id = $1) order by d.pendentes desc, d.ultimo_envio desc nulls last`, [meu]);
    const { rows: problemas } = await cx.query(`
      select i.*, u.nome usuario from sync_item i left join usuario u on u.id = i.usuario_id
       where i.status in ('conflito', 'recusado') and ($1::uuid is null or i.usuario_id = $1) order by i.recebido_em`, [meu]);
    const { rows: [sem] } = await cx.query(`
      select count(*) filter (where status = 'ok')::int ok, count(*) filter (where status = 'conflito')::int conflitos,
             count(*) filter (where status = 'recusado')::int recusados, count(*) filter (where status = 'descartado')::int descartados
        from sync_item where recebido_em > now() - interval '7 days' and ($1::uuid is null or usuario_id = $1)`, [meu]);
    const agora = Date.now();
    return {
      semana: sem,
      aparelhos: aparelhos.map((d) => ({
        usuario: d.usuario, usuarioId: d.usuario_id, dispositivo: d.dispositivo, descricao: d.descricao, pendentes: d.pendentes,
        maisAntigoEm: d.mais_antigo_em, ultimoEnvio: d.ultimo_envio, ultimaLeitura: d.ultima_leitura,
        // Trabalho parado no aparelho há mais de um dia é o que o gestor precisa ver primeiro.
        parado: d.pendentes > 0 && d.mais_antigo_em && agora - new Date(d.mais_antigo_em).getTime() > 864e5,
      })),
      problemas: problemas.map(fmt),
    };
  });
}

/**
 * Resolve um item da fila central: `aplicar` (de novo, passando por cima da
 * versão e da trava de duplicado), `corrigir` (com corpo novo) ou `descartar`.
 */
export async function resolver(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const acao = umDe(corpo.acao, ['aplicar', 'corrigir', 'descartar'], 'acao');
  const item = await comContexto(ctx, async (cx) => (await cx.query('select * from sync_item where id = $1', [id])).rows[0]);
  if (!item || (!ehGestor(ctx) && item.usuario_id !== ctx.usuario)) throw new NaoEncontrado('item');
  if (!['conflito', 'recusado'].includes(item.status)) throw new Conflito(`item já ${item.status}`, fmt(item));
  let r;
  let novoCorpo = item.corpo;
  if (acao === 'descartar') r = { status: 'descartado', erro: item.erro };
  else {
    if (acao === 'corrigir') {
      if (!corpo.corpo || typeof corpo.corpo !== 'object') throw new ErroDeUso('mande o corpo corrigido', 'corpo');
      novoCorpo = { ...corpo.corpo, clienteId: item.corpo.clienteId };
    } else {
      novoCorpo = { ...item.corpo, confirmarDuplicada: true };
      delete novoCorpo.versao;
    }
    r = await executar(ctx, item.tipo, novoCorpo, item.alvo_id);
  }
  return comContexto(ctx, async (cx) => fmt((await cx.query(`
    update sync_item set status = $2, erro = $3, atual = $4, resposta = $5, corpo = $6, tentativas = tentativas + 1,
           resolvido_por = case when $2 in ('ok', 'descartado') then app.usuario_atual() end,
           resolvido_em = case when $2 in ('ok', 'descartado') then now() end
     where id = $1 returning *`, [id, r.status, r.erro ?? null, r.atual ?? null, r.resposta ?? null, novoCorpo])).rows[0]));
}
