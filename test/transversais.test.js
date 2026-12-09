// Itens transversais: busca, sino com "lida", menu organizável e atualizar tudo.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
const Q = encodeURIComponent(S);
let req, fechar, t, tAna, tOutra, sabo;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  const ana = await criarUsuario(agro, 'Ana', 'ana@agrolodo.com', 'consultor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tAna = await entrar(req, 'ana@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  sabo = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'José César Sabo' } })).corpo.id;
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: ana, produtorId: sabo } });
  await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS695', volPotencial: 300, estagio: 'negociacao' } });
  const ontem = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  await req('/agenda/tarefas', { metodo: 'POST', token: tAna, corpo: { titulo: 'Ligar para o Sabo', produtorId: sabo, venceEm: ontem } });
  await req('/registro', { metodo: 'POST', token: tAna, corpo: { safra: S, texto: 'Vendi 100 sc FS695 para o Sabo.' } });
});
after(async () => { await fechar(); await encerrar(); });

test('busca: acha cliente sem acento, negócio pelo híbrido, tarefa só de quem pode', async () => {
  const b = (await req('/crm/busca?q=cesar', { token: t })).corpo;
  assert.equal(b.grupos.find((g) => g.tipo === 'cliente').itens[0].titulo, 'José César Sabo');
  assert.ok((await req('/crm/busca?q=fs695', { token: t })).corpo.grupos.some((g) => g.tipo === 'negocio'));
  assert.ok((await req('/crm/busca?q=ligar', { token: tAna })).corpo.grupos.some((g) => g.tipo === 'tarefa'));
  assert.equal((await req('/crm/busca?q=sabo', { token: tOutra })).corpo.grupos.length, 0);
  assert.equal((await req('/crm/busca?q=s', { token: t })).status, 400);
});

test('sino: avisos por pessoa; lida não volta, fato novo volta', async () => {
  let n = (await req(`/crm/notificacoes?safra=${Q}`, { token: tAna })).corpo;
  assert.deepEqual(n.avisos.map((a) => a.tipo).sort(), ['proposta', 'tarefa']);
  assert.equal(n.naoLidas, 2);
  await req('/crm/notificacoes/lidas', { metodo: 'POST', token: tAna, corpo: { chaves: n.avisos.map((a) => a.chave) } });
  assert.equal((await req(`/crm/notificacoes?safra=${Q}`, { token: tAna })).corpo.naoLidas, 0);
  await req('/registro', { metodo: 'POST', token: tAna, corpo: { safra: S, texto: 'Amanhã visitar o Sabo.' } });
  n = (await req(`/crm/notificacoes?safra=${Q}`, { token: tAna })).corpo;
  assert.equal(n.naoLidas, 1);
  assert.equal(n.avisos.find((a) => !a.lida).tipo, 'proposta');
  // O gestor vê as propostas de todos, e o que só ele vê.
  assert.ok((await req(`/crm/notificacoes?safra=${Q}`, { token: t })).corpo.avisos.some((a) => a.tipo === 'proposta'));
});

test('menu: ordem e ocultos por usuário, guardados no servidor', async () => {
  const g = await req('/crm/preferencias', { metodo: 'PUT', token: tAna, corpo: { menu: { ordem: ['agenda', 'central'], ocultos: ['mercado'] } } });
  assert.equal(g.status, 200, JSON.stringify(g.corpo));
  assert.deepEqual((await req('/crm/preferencias', { token: tAna })).corpo.menu.ocultos, ['mercado']);
  assert.deepEqual((await req('/crm/preferencias', { token: t })).corpo.menu.ocultos, []);
  assert.equal((await req('/crm/preferencias', { metodo: 'PUT', token: tAna, corpo: { menu: { ordem: ['<script>'] } } })).status, 400);
});

test('atualizar tudo: devolve o resumo recalculado', async () => {
  const a = await req('/crm/atualizar', { metodo: 'POST', token: t, corpo: { safra: S } });
  assert.equal(a.status, 200, JSON.stringify(a.corpo));
  assert.equal(typeof a.corpo.ajustes, 'number');
  assert.equal(a.corpo.contraprestacaoProjetada, 0);
  assert.equal((await req('/crm/atualizar', { metodo: 'POST', token: tAna, corpo: { safra: S } })).corpo.contraprestacaoProjetada, null);
});
