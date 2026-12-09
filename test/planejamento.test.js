// Portfólio em segmentos, planejamento com versões e metas em cascata.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
const Q = encodeURIComponent(S);
let req, fechar, t, tAna, tOutra, sabo, tentos, rod, ana;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  ana = await criarUsuario(agro, 'Ana', 'ana@agrolodo.com', 'consultor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tAna = await entrar(req, 'ana@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  sabo = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'José Cesar Sabo' } })).corpo.id;
  tentos = (await req('/comercial/parceiros', { metodo: 'POST', token: t, corpo: { tipo: 'canal', nome: '3 Tentos' } })).corpo.id;
  rod = (await req(`/comercial/parceiros/${tentos}/vendedores`, { metodo: 'POST', token: t, corpo: { nome: 'Rodrigo' } })).corpo.id;
  await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS695', volPotencial: 500, estagio: 'negociacao', probabilidade: 50, canalId: tentos } });
  await req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, canalId: tentos, vendedorRevendaId: rod, vendedores: [{ usuarioId: ana, participacao: 100 }], linhas: [{ tipo: 'venda', cultivar: 'FS695', sacas: 120 }, { tipo: 'venda', cultivar: 'FS450', sacas: 30 }] } });
});
after(async () => { await fechar(); await encerrar(); });

let premium;
test('segmentos: pipeline em sacas e R$, filtro em Negócios, híbrido fora do portfólio aparece', async () => {
  premium = (await req('/planejamento/segmentos', { metodo: 'POST', token: t, corpo: { safra: S, nome: 'Premium', cultivares: ['fs695'], precoSc: 600 } })).corpo;
  assert.deepEqual(premium.cultivares, ['FS695']);
  assert.equal((await req('/planejamento/segmentos', { metodo: 'POST', token: tAna, corpo: { safra: S, nome: 'X' } })).status, 403);
  const s = (await req(`/planejamento/segmentos?safra=${Q}`, { token: t })).corpo;
  assert.equal(s.segmentos[0].ponderadoSc, 250);
  assert.equal(s.segmentos[0].pipelineRs, 150000);
  assert.equal(s.segmentos[0].vendidoSc, 120);
  assert.deepEqual(s.semSegmento, ['FS450']);
  assert.equal((await req(`/comercial/negocios?safra=${Q}&segmentoId=${premium.id}`, { token: t })).corpo.linhas.length, 1);
});

test('metas em cascata: hierarquia validada, patamares do potencial ao faturado, falta distribuir', async () => {
  const p1 = (await req('/planejamento', { metodo: 'POST', token: t, corpo: { safra: S } })).corpo;
  assert.equal(p1.versao, 1);
  const geral = (await req(`/planejamento/${p1.id}/metas`, { metodo: 'POST', token: t, corpo: { nivel: 'geral', sacas: 1000 } })).corpo.id;
  const canal = (await req(`/planejamento/${p1.id}/metas`, { metodo: 'POST', token: t, corpo: { nivel: 'canal', paiId: geral, canalId: tentos, sacas: 600 } })).corpo.id;
  assert.equal((await req(`/planejamento/${p1.id}/metas`, { metodo: 'POST', token: t, corpo: { nivel: 'vendedor_revenda', paiId: geral, vendedorRevendaId: rod, sacas: 100 } })).status, 400);
  await req(`/planejamento/${p1.id}/metas`, { metodo: 'POST', token: t, corpo: { nivel: 'vendedor_revenda', paiId: canal, vendedorRevendaId: rod, sacas: 200 } });
  await req(`/planejamento/${p1.id}/metas`, { metodo: 'POST', token: t, corpo: { nivel: 'usuario', paiId: canal, usuarioId: ana, sacas: 300 } });
  const a = (await req(`/planejamento/${p1.id}/metas`, { token: t })).corpo;
  const g = a.metas[0];
  assert.equal(g.semDistribuir, 400);
  assert.equal(g.patamares.vendido, 150);
  assert.equal(g.patamares.potencial, 500);
  assert.equal(g.patamares.provavel, 250);
  assert.equal(g.patamares.faturado, 0);
  const c = g.filhos[0];
  assert.equal(c.nome, '3 Tentos');
  assert.equal(c.semDistribuir, 100);
  assert.equal(c.filhos.find((f) => f.nivel === 'vendedor_revenda').patamares.vendido, 150);
  assert.equal(c.filhos.find((f) => f.nivel === 'usuario').patamares.vendido, 150);
  assert.equal(c.filhos.find((f) => f.nivel === 'vendedor_revenda').patamares.potencial, null);
});

test('versões: vigente não muda; nova versão copia a árvore; vigente anterior é arquivada', async () => {
  const [p1] = (await req(`/planejamento?safra=${Q}`, { token: t })).corpo;
  assert.equal((await req(`/planejamento/${p1.id}/vigente`, { metodo: 'POST', token: t })).corpo.status, 'vigente');
  const geral = (await req(`/planejamento/${p1.id}/metas`, { token: t })).corpo.metas[0];
  assert.equal((await req(`/planejamento/metas/${geral.id}`, { metodo: 'PATCH', token: t, corpo: { sacas: 2000 } })).status, 409);
  const p2 = (await req('/planejamento', { metodo: 'POST', token: t, corpo: { safra: S, nome: 'Revisão de março' } })).corpo;
  assert.equal(p2.versao, 2);
  assert.equal(p2.copiadoDe, p1.id);
  const m2 = (await req(`/planejamento/${p2.id}/metas`, { token: t })).corpo;
  assert.equal(m2.metas[0].filhos[0].filhos.length, 2);
  assert.equal((await req(`/planejamento/metas/${m2.metas[0].id}`, { metodo: 'PATCH', token: t, corpo: { sacas: 1200 } })).status, 200);
  await req(`/planejamento/${p2.id}/vigente`, { metodo: 'POST', token: t });
  const lista = (await req(`/planejamento?safra=${Q}`, { token: t })).corpo;
  assert.deepEqual(lista.map((p) => p.status), ['vigente', 'arquivado']);
  assert.equal((await req(`/planejamento/${p1.id}/metas`, { token: t })).corpo.metas[0].sacas, 1000);
  assert.equal((await req(`/planejamento?safra=${Q}`, { token: tOutra })).corpo.length, 0);
});
