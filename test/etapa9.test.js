// Etapa 9 do CRM de franquia: sincronização central (lote do aparelho,
// idempotência, conflitos na fila central, aparelho com trabalho parado).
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
  sabo = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'José Cesar Sabo' } })).corpo.id;
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: ana, produtorId: sabo } });
});
after(async () => { await fechar(); await encerrar(); });

const lote = (itens, token = tAna, extra = {}) => req('/sync/lote', { metodo: 'POST', token, corpo: { dispositivo: 'celular-ana', descricao: 'Android', itens, ...extra } });

test('lote: executa na ordem, reenviar não duplica, tipo fora da lista é recusado', async () => {
  const itens = [
    { tipo: 'tarefa', clienteId: 'c-2', em: '2026-12-08T10:00:00Z', corpo: { titulo: 'Voltar no Sabo', produtorId: sabo, venceEm: '2026-12-10' } },
    { tipo: 'pedido_manual', clienteId: 'c-1', em: '2026-12-08T09:00:00Z', corpo: { produtorId: sabo, safra: S, cultivar: 'FS695', sacas: 120 } },
  ];
  const r = await lote(itens, tAna, { pendentes: 0 });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.equal(r.corpo.ok, 2);
  assert.deepEqual(r.corpo.resultados.map((x) => x.clienteId), ['c-1', 'c-2']);
  const de_novo = await lote(itens);
  assert.equal(de_novo.corpo.resultados.every((x) => x.repetido), true);
  assert.equal((await req(`/comercial/pedidos-manuais?safra=${Q}`, { token: t })).corpo.length, 1);
  assert.equal((await req('/agenda/tarefas?status=abertas', { token: t })).corpo.length, 1);
  assert.equal((await lote([{ tipo: 'apagar_tudo', clienteId: 'x', corpo: {} }])).status, 400);
});

test('conflito de versão vai para a fila central; aplicar passa por cima; descartar guarda', async () => {
  const tar = (await req('/agenda/tarefas?status=abertas', { token: tAna })).corpo[0];
  // No servidor alguém mudou a tarefa; o aparelho ainda tem a versão antiga.
  await req(`/agenda/tarefas/${tar.id}`, { metodo: 'PATCH', token: t, corpo: { prioridade: 'urgente' } });
  const r = await lote([{ tipo: 'tarefa_atualizar', clienteId: 'c-3', alvoId: tar.id, corpo: { versao: tar.versao, titulo: 'Voltar no Sabo com o laudo' } }]);
  assert.equal(r.corpo.conflitos, 1);
  const recusado = await lote([{ tipo: 'pedido_manual', clienteId: 'c-4', corpo: { produtorId: sabo, safra: S, cultivar: 'FS695' } }], tAna, { pendentes: 2, maisAntigoEm: '2026-12-01T08:00:00Z' });
  assert.equal(recusado.corpo.recusados, 1);

  const p = (await req('/sync/painel', { token: t })).corpo;
  assert.equal(p.problemas.length, 2);
  assert.equal(p.aparelhos[0].usuario, 'Ana');
  assert.equal(p.aparelhos[0].pendentes, 2);
  assert.equal(p.aparelhos[0].parado, true);
  assert.equal((await req('/sync/painel', { token: tOutra })).corpo.problemas.length, 0);

  const conf = p.problemas.find((x) => x.status === 'conflito');
  assert.ok(conf.atual, 'traz a versão do servidor para comparar');
  const ap = await req(`/sync/itens/${conf.id}/resolver`, { metodo: 'POST', token: t, corpo: { acao: 'aplicar' } });
  assert.equal(ap.corpo.status, 'ok', JSON.stringify(ap.corpo));
  const depois = (await req(`/agenda/tarefas/${tar.id}`, { token: t })).corpo;
  assert.equal(depois.titulo, 'Voltar no Sabo com o laudo');
  assert.equal(depois.prioridade, 'urgente');

  const rec = p.problemas.find((x) => x.status === 'recusado');
  const cor = await req(`/sync/itens/${rec.id}/resolver`, { metodo: 'POST', token: tAna, corpo: { acao: 'corrigir', corpo: { produtorId: sabo, safra: S, cultivar: 'FS695', sacas: 40 } } });
  assert.equal(cor.corpo.status, 'ok', JSON.stringify(cor.corpo));
  assert.equal((await req(`/comercial/pedidos-manuais?safra=${Q}`, { token: t })).corpo.length, 2);
  assert.equal((await req(`/sync/itens/${rec.id}/resolver`, { metodo: 'POST', token: t, corpo: { acao: 'descartar' } })).status, 409);
  assert.equal((await req('/sync/painel', { token: t })).corpo.problemas.length, 0);
});

test('pacote: o que o aparelho leva para trabalhar sem sinal', async () => {
  const p = await req(`/sync/pacote?safra=${Q}&dispositivo=celular-ana`, { token: tAna });
  assert.equal(p.status, 200, JSON.stringify(p.corpo));
  assert.equal(p.corpo.produtores.length, 1);
  assert.equal(p.corpo.tarefas.length, 1);
  assert.ok((await req('/sync/painel', { token: tAna })).corpo.aparelhos[0].ultimaLeitura);
});
