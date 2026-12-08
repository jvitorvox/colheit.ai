// Etapa 7 do CRM de franquia: Agenda Mestre, check-in, conclusão, Central do Dia e lixeira.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
const Q = encodeURIComponent(S);
const hoje = new Date().toISOString().slice(0, 10);
const amanha = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
const ontem = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
let req, fechar, t, tAna, tPaulo, tOutra, sabo, marli, negocio, ana, paulo;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  ana = await criarUsuario(agro, 'Ana', 'ana@agrolodo.com', 'consultor');
  paulo = await criarUsuario(agro, 'Paulo', 'paulo@agrolodo.com', 'consultor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tAna = await entrar(req, 'ana@agrolodo.com');
  tPaulo = await entrar(req, 'paulo@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  const cria = async (nome) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  sabo = await cria('José Cesar Sabo');
  marli = await cria('Marli Feldhaus');
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: ana, produtorId: sabo } });
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: paulo, produtorId: marli } });
  negocio = (await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, cultivar: 'FS695', volPotencial: 500, estagio: 'negociacao', probabilidade: 60 } })).corpo.id;
});
after(async () => { await fechar(); await encerrar(); });

const nova = (corpo, token = t) => req('/agenda/tarefas', { metodo: 'POST', token, corpo });

test('tarefa: sem duplicidade, consultor vê só as dele, mudança com de/para', async () => {
  const a = await nova({ titulo: 'Ligar para o Sabo', produtorId: sabo, venceEm: hoje, prioridade: 'urgente', clienteId: 'x1' }, tAna);
  assert.equal(a.status, 201, JSON.stringify(a.corpo));
  assert.equal(a.corpo.tarefa.status, 'agendado');
  assert.equal((await nova({ titulo: 'Ligar para o Sabo', produtorId: sabo, venceEm: hoje, clienteId: 'x1' }, tAna)).corpo.repetida, true);
  const dup = await nova({ titulo: 'ligar para o sabo', produtorId: sabo, venceEm: hoje }, tAna);
  assert.equal(dup.status, 409);
  assert.equal(dup.corpo.atual.id, a.corpo.tarefa.id);
  await nova({ titulo: 'Visita técnica', produtorId: marli, venceEm: amanha, tipo: 'visita' }, tPaulo);
  assert.equal((await req('/agenda/tarefas?status=abertas', { token: tAna })).corpo.length, 1);
  assert.equal((await req('/agenda/tarefas?status=abertas', { token: t })).corpo.length, 2);
  assert.equal((await req(`/agenda/tarefas/${a.corpo.tarefa.id}`, { token: tPaulo })).status, 404);
  assert.equal((await req('/agenda/tarefas', { token: tOutra })).corpo.length, 0);
  const m = await req(`/agenda/tarefas/${a.corpo.tarefa.id}`, { metodo: 'PATCH', token: tAna, corpo: { venceEm: amanha, subtarefas: [{ texto: 'confirmar área' }] } });
  assert.equal(m.status, 200, JSON.stringify(m.corpo));
  assert.equal(m.corpo.subtarefas.length, 1);
  const h = (await req(`/agenda/tarefas/${a.corpo.tarefa.id}`, { token: tAna })).corpo.historico;
  assert.ok(h.some((x) => x.campo === 'vence_em' && x.para === amanha));
  assert.equal((await req(`/agenda/tarefas/${a.corpo.tarefa.id}`, { metodo: 'PATCH', token: tAna, corpo: { versao: 1, titulo: 'x' } })).status, 409);
});

test('visita: check-in registra a visita do cliente; concluir com perdido leva o negócio a perdido e cria a próxima', async () => {
  const v = (await nova({ titulo: 'Visita Marli', produtorId: marli, negocioId: negocio, venceEm: ontem, tipo: 'visita' })).corpo.tarefa;
  const c = await req(`/agenda/tarefas/${v.id}/checkin`, { metodo: 'POST', token: t, corpo: { lat: -11.86, lng: -55.5 } });
  assert.equal(c.status, 200, JSON.stringify(c.corpo));
  assert.equal(c.corpo.status, 'em_andamento');
  assert.ok(c.corpo.visitaId);
  assert.equal((await req(`/agenda/tarefas/${v.id}/checkin`, { metodo: 'POST', token: t, corpo: {} })).status, 409);
  assert.equal((await req(`/agenda/tarefas/${v.id}/concluir`, { metodo: 'POST', token: t, corpo: { desfechos: ['perdido'] } })).status, 400);
  const k = await req(`/agenda/tarefas/${v.id}/concluir`, { metodo: 'POST', token: t, corpo: {
    desfechos: ['contato', 'perdido'], motivoPerda: 'fechou com concorrente', relato: 'Fechou com a concorrência por preço',
    proximaAcao: { titulo: 'Retomar na safrinha', venceEm: amanha, prioridade: 'circunstancial' } } });
  assert.equal(k.status, 200, JSON.stringify(k.corpo));
  assert.equal(k.corpo.tarefa.status, 'concluido');
  assert.equal(k.corpo.negocioPerdido, negocio);
  assert.equal(k.corpo.proximaTarefa.anteriorId, v.id);
  assert.equal(k.corpo.proximaTarefa.origem, 'conclusao');
  const n = (await req(`/comercial/negocios/${negocio}`, { token: t })).corpo;
  assert.equal(n.estagio, 'perdido');
  assert.equal((await req(`/agenda/tarefas/${v.id}`, { metodo: 'PATCH', token: t, corpo: { titulo: 'x' } })).status, 409);
});

test('concluir com venda pede o lançamento do cliente', async () => {
  const v = (await nova({ titulo: 'Fechar pedido Sabo', produtorId: sabo, venceEm: hoje })).corpo.tarefa;
  const k = await req(`/agenda/tarefas/${v.id}/concluir`, { metodo: 'POST', token: t, corpo: { desfechos: ['venda'] } });
  assert.deepEqual(k.corpo.abrirLancamento, { produtorId: sabo, negocioId: null, tipo: 'venda' });
});

test('Central do Dia: cartões, chips, fazer hoje priorizado, quentes, risco; consultor só a dele', async () => {
  await nova({ titulo: 'Atrasada', produtorId: sabo, venceEm: ontem, prioridade: 'circunstancial' });
  await nova({ titulo: 'Urgente de hoje', venceEm: hoje, prioridade: 'urgente' });
  await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS450', volPotencial: 800, estagio: 'negociacao', probabilidade: 70 } });
  await req(`/clientes/${sabo}/perfil`, { metodo: 'PATCH', token: t, corpo: { prioridadeFixa: 'P1' } });
  const c = await req(`/agenda/central?safra=${Q}`, { token: t });
  assert.equal(c.status, 200, JSON.stringify(c.corpo));
  assert.equal(c.corpo.fazerHoje[0].prioridade, 'urgente');
  assert.ok(c.corpo.fazerHoje.some((x) => x.titulo === 'Atrasada' && x.atrasada));
  assert.ok(c.corpo.chips.some((x) => x.tipo === 'tarefas'));
  assert.ok(c.corpo.quentes.some((q) => q.cultivar === 'FS450'));
  assert.ok(c.corpo.riscoRelacionamento.some((r) => r.produtorId === sabo));
  assert.equal(c.corpo.mapaDoMes.length >= 28, true);
  assert.equal(typeof c.corpo.cartoes.contraprestacaoProjetada, 'number');
  const ca = (await req(`/agenda/central?safra=${Q}`, { token: tAna })).corpo;
  assert.equal(ca.escopo, 'minha');
  assert.equal(ca.cartoes.contraprestacaoProjetada, null);
  assert.ok(ca.fazerHoje.every((x) => x.responsavel === 'Ana'));
});

test('lixeira: cancelado aparece com motivo; tarefa e despesa voltam; movimentação não', async () => {
  const v = (await nova({ titulo: 'Para cancelar', venceEm: amanha })).corpo.tarefa;
  assert.equal((await req(`/agenda/tarefas/${v.id}/cancelar`, { metodo: 'POST', token: t, corpo: {} })).status, 400);
  await req(`/agenda/tarefas/${v.id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'cliente pediu' } });
  const d = (await req('/financeiro/despesas', { metodo: 'POST', token: t, corpo: { data: hoje, descricao: 'Café', categoria: 'Estrutura', valor: 10 } })).corpo;
  await req(`/financeiro/despesas/${d.id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'duplicada' } });
  const mov = (await req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, tipo: 'venda', cultivar: 'FS695', sacas: 10 } })).corpo.movimentacao;
  await req(`/comercial/movimentacoes/${mov.id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'errada' } });
  const l = (await req('/agenda/lixeira', { token: t })).corpo;
  assert.ok(l.itens.some((i) => i.tipo === 'tarefa' && i.motivo === 'cliente pediu'));
  assert.ok(l.itens.some((i) => i.tipo === 'movimentacao' && !i.restauravel));
  assert.equal((await req(`/agenda/lixeira/tarefa/${v.id}/restaurar`, { metodo: 'POST', token: tAna })).status, 403);
  assert.equal((await req(`/agenda/lixeira/tarefa/${v.id}/restaurar`, { metodo: 'POST', token: t })).status, 200);
  assert.equal((await req(`/agenda/lixeira/despesa/${d.id}/restaurar`, { metodo: 'POST', token: t })).status, 200);
  assert.equal((await req(`/agenda/lixeira/movimentacao/${mov.id}/restaurar`, { metodo: 'POST', token: t })).status, 400);
  assert.equal((await req(`/agenda/tarefas/${v.id}`, { token: t })).corpo.status, 'a_fazer');
});
