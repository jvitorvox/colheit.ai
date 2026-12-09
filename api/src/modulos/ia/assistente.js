import { comContexto } from '../../contexto.js';
import { Conflito, NaoEncontrado } from '../../http/erros.js';
import { textoObrigatorio, uuidValido } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';
import { provedorComercial } from './provedor.js';
import { resumir } from './leitor-regras.js';

// Assistente com ferramentas. Lê a carteira de quem pergunta (as mesmas
// políticas de sempre: o consultor só alcança o que é dele) e, para mudar
// qualquer coisa, só PROPÕE — a proposta vai para Aprovações como as do
// Registro. Desligado enquanto a IA do comercial estiver desligada.

const MAX_VOLTAS = 5;
const ehGestor = (ctx) => !ctx.usuario || ctx.papel === 'gestor';
const TIPOS = ['venda', 'gd', 'tarefa', 'visita', 'perdido'];

const SISTEMA = `Você é o assistente comercial de uma franquia de sementes no Brasil. Responda em português, curto e direto.
Use as ferramentas para ler dados; nunca invente número, cliente ou híbrido. Para registrar algo (venda, tarefa, visita, perda), use "propor":
a pessoa aprova depois. Diga sempre quando algo foi só proposto. Saca (sc) e hectare (ha) não se misturam.`;

function ferramentas(ctx, safra, criadas) {
  return [
    {
      nome: 'buscar_clientes', descricao: 'Procura clientes da carteira pelo nome ou apelido.',
      parametros: { type: 'object', properties: { nome: { type: 'string' } }, required: ['nome'] },
      fazer: (cx, a) => cx.query(`select distinct p.id, p.nome from produtor p left join produtor_apelido ap on ap.produtor_id = p.id
        where app.sem_acento(p.nome) ilike app.sem_acento($1) or app.sem_acento(ap.apelido) ilike app.sem_acento($1) order by p.nome limit 5`, [`%${String(a.nome ?? '').slice(0, 60)}%`]).then((r) => r.rows),
    },
    {
      nome: 'resumo_cliente', descricao: 'Negócios abertos, vendido na safra, tarefas abertas e última visita de um cliente.',
      parametros: { type: 'object', properties: { produtorId: { type: 'string' } }, required: ['produtorId'] },
      fazer: async (cx, a) => {
        const id = uuidValido(a.produtorId, 'produtorId');
        const { rows: [p] } = await cx.query('select id, nome from produtor where id = $1', [id]);
        if (!p) return { erro: 'cliente fora da carteira' };
        const neg = (await cx.query(`select n.codigo, n.cultivar, coalesce(n.vol_provavel, n.vol_potencial) volume, e.nome estagio, n.probabilidade from negocio n
          join estagio_negocio e on e.codigo = n.estagio where n.produtor_id = $1 and n.safra = $2 and e.aberto`, [id, safra])).rows;
        const { rows: [v] } = await cx.query(`select coalesce(sum(sacas) filter (where tipo in ('venda','gd')), 0) vendido, coalesce(sum(sacas) filter (where tipo = 'bonificacao'), 0) bonificado
          from movimentacao where produtor_id = $1 and safra = $2 and cancelada_em is null`, [id, safra]);
        const tar = (await cx.query(`select codigo, titulo, vence_em from tarefa where produtor_id = $1 and status not in ('concluido','cancelado') order by vence_em nulls last limit 10`, [id])).rows;
        const { rows: [vis] } = await cx.query('select max(em) ultima from visita where produtor_id = $1', [id]);
        return { cliente: p.nome, safra, negociosAbertos: neg, vendidoSc: Number(v.vendido), bonificadoSc: Number(v.bonificado), tarefasAbertas: tar, ultimaVisita: vis.ultima };
      },
    },
    {
      nome: 'carteira_resumo', descricao: 'Vendido, pipeline ponderado e clientes da carteira na safra.',
      parametros: { type: 'object', properties: {} },
      fazer: async (cx) => {
        const { rows: [t] } = await cx.query(`select count(*)::int clientes, coalesce(sum(vendido), 0) vendido, coalesce(sum(ponderado), 0) ponderado from app.clientes_comerciais($1)`, [safra]);
        return { safra, clientes: t.clientes, vendidoSc: Number(t.vendido), pipelinePonderadoSc: Math.round(Number(t.ponderado)) };
      },
    },
    {
      nome: 'tarefas_abertas', descricao: 'As tarefas abertas de quem pergunta, por data.',
      parametros: { type: 'object', properties: {} },
      fazer: (cx) => cx.query(`select t.codigo, t.titulo, t.vence_em, t.prioridade, p.nome cliente from tarefa t left join produtor p on p.id = t.produtor_id
        where t.status not in ('concluido','cancelado') and ($1::uuid is null or t.responsavel_id = $1 or t.criado_por = $1) order by t.vence_em nulls last limit 20`,
      [ehGestor(ctx) ? null : ctx.usuario]).then((r) => r.rows),
    },
    {
      nome: 'propor', descricao: 'Propõe um registro para a pessoa aprovar: venda, gd, tarefa, visita ou perdido. Não grava nada direto.',
      parametros: {
        type: 'object',
        properties: {
          tipo: { type: 'string', enum: TIPOS }, produtorId: { type: 'string' }, cultivar: { type: 'string' }, sacas: { type: 'number' },
          titulo: { type: 'string' }, venceEm: { type: 'string' }, motivo: { type: 'string' }, observacao: { type: 'string' },
        },
        required: ['tipo'],
      },
      fazer: async (cx, a) => {
        if (!TIPOS.includes(a.tipo)) return { erro: 'tipo inválido' };
        let produtor = null;
        if (a.produtorId) {
          const { rows } = await cx.query('select nome from produtor where id = $1', [uuidValido(a.produtorId, 'produtorId')]);
          if (!rows[0]) return { erro: 'cliente fora da carteira' };
          produtor = rows[0].nome;
        }
        const base = { produtorId: a.produtorId ?? null, produtor };
        const dados = a.tipo === 'venda' || a.tipo === 'gd' ? { ...base, cultivar: a.cultivar ? String(a.cultivar).toUpperCase() : null, sacas: a.sacas ?? null, data: null }
          : a.tipo === 'tarefa' ? { ...base, titulo: String(a.titulo ?? '').slice(0, 200) || 'Tarefa do assistente', tipo: 'tarefa', venceEm: a.venceEm ?? null, prioridade: 'importante' }
            : a.tipo === 'perdido' ? { ...base, motivo: String(a.motivo ?? '').slice(0, 300) || null } : { ...base, observacao: String(a.observacao ?? '').slice(0, 500) || null };
        const resumo = resumir({ tipo: a.tipo, dados });
        const { rows } = await cx.query(`insert into proposta (tenant_id, safra, tipo, dados, resumo, trecho, leitor, criado_por)
          values (app.tenant_atual(), $1, $2, $3, $4, 'assistente', 'assistente', app.usuario_atual()) returning id`, [safra, a.tipo, dados, resumo]);
        criadas.push({ id: rows[0].id, tipo: a.tipo, resumo });
        return { propostaId: rows[0].id, resumo, situacao: 'pendente de aprovação' };
      },
    },
  ];
}

export function estadoAssistente() {
  const p = provedorComercial();
  return { ligado: !!(p.ligado && p.conversar), motivo: p.ligado && !p.conversar ? 'o provedor não conversa com ferramentas' : p.motivo ?? null };
}

/** Uma pergunta. Continua a conversa se vier `conversaId`. */
export async function perguntar(ctx, corpo = {}) {
  const p = provedorComercial();
  if (!p.ligado || !p.conversar) throw new Conflito(`assistente desligado: ${p.motivo ?? 'provedor sem conversa'}`);
  const pergunta = textoObrigatorio(corpo.pergunta, 'pergunta', 2000);
  const safra = safraValida(corpo.safra);
  return comContexto(ctx, async (cx) => {
    let conversa = null;
    if (corpo.conversaId) {
      const { rows } = await cx.query('select * from assistente_conversa where id = $1 and usuario_id is not distinct from $2', [uuidValido(corpo.conversaId, 'conversaId'), ctx.usuario ?? null]);
      conversa = rows[0];
      if (!conversa) throw new NaoEncontrado('conversa');
    }
    const mensagens = [...(conversa?.mensagens ?? []), { papel: 'usuario', texto: pergunta }];
    const criadas = [];
    const fs = ferramentas(ctx, safra, criadas);
    const usadas = [];
    let resposta = null;
    for (let i = 0; i < MAX_VOLTAS && resposta === null; i++) {
      const r = await p.conversar({ sistema: SISTEMA, mensagens, ferramentas: fs.map(({ nome, descricao, parametros }) => ({ nome, descricao, parametros })) });
      if (r.chamadas?.length) {
        mensagens.push({ papel: 'assistente', chamadas: r.chamadas });
        const resultados = [];
        for (const c of r.chamadas) {
          const f = fs.find((x) => x.nome === c.nome);
          let resultado;
          try { resultado = f ? await f.fazer(cx, c.args ?? {}) : { erro: `ferramenta desconhecida: ${c.nome}` }; } catch (e) { resultado = { erro: String(e.message).slice(0, 200) }; }
          resultados.push({ nome: c.nome, resultado });
          usadas.push(c.nome);
        }
        mensagens.push({ papel: 'ferramenta', resultados });
      } else resposta = r.texto || '(sem resposta)';
    }
    if (resposta === null) resposta = 'Não consegui concluir em poucas consultas. Reformule a pergunta, por favor.';
    mensagens.push({ papel: 'assistente', texto: resposta });
    const guardar = mensagens.slice(-40);
    let id = conversa?.id;
    if (id) await cx.query('update assistente_conversa set mensagens = $2, atualizado_em = now() where id = $1', [id, JSON.stringify(guardar)]);
    else id = (await cx.query(`insert into assistente_conversa (tenant_id, usuario_id, safra, mensagens) values (app.tenant_atual(), app.usuario_atual(), $1, $2) returning id`, [safra, JSON.stringify(guardar)])).rows[0].id;
    return { conversaId: id, resposta, ferramentas: usadas, propostas: criadas };
  });
}
