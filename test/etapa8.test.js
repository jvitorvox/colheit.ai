// Etapa 8 do CRM de franquia: Registro (texto → propostas), adaptador de IA
// desligado por padrão, e a fila de Aprovações.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';
import { lerPorRegras, sacasDe, dataDe } from '../api/src/modulos/ia/leitor-regras.js';
import { usarProvedor, provedorComercial } from '../api/src/modulos/ia/provedor.js';

const S = '26/27';
const Q = encodeURIComponent(S);
let req, fechar, t, tAna, tOutra, ademir, pereira, negPereira;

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
  const cria = async (nome) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  ademir = await cria('Ademir Kunz');
  pereira = await cria('Grupo Pereira Agro');
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: ana, produtorId: ademir } });
  negPereira = (await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: pereira, cultivar: 'FS450', volPotencial: 400, estagio: 'negociacao', probabilidade: 40 } })).corpo.id;
});
after(async () => { usarProvedor(null); await fechar(); await encerrar(); });

test('leitor por regras: acha sacas, híbrido, cliente e data sem adivinhar', () => {
  assert.equal(sacasDe('vendi 1.200 sc'), 1200);
  assert.equal(sacasDe('uns 1,5 mil sacas'), 1500);
  assert.equal(sacasDe('sem número'), null);
  const hoje = new Date(2026, 11, 8);
  assert.equal(dataDe('amanhã cedo', hoje), '2026-12-09');
  assert.equal(dataDe('dia 15/01', hoje), '2026-01-15');
  const clientes = [{ id: 'a', nome: 'Ademir Kunz' }, { id: 'p', nome: 'Grupo Pereira Agro', apelidos: ['Pereirão'] }];
  const ps = lerPorRegras('Visitei o Ademir hoje. Vendi 300 sc FS695 para o Ademir; amanhã ligar para o Pereira. O tempo está bom.', { clientes, cultivares: ['FS695'], hoje });
  assert.deepEqual(ps.map((p) => p.tipo), ['visita', 'venda', 'tarefa']);
  assert.equal(ps[1].dados.produtorId, 'a');
  assert.equal(ps[1].dados.sacas, 300);
  assert.equal(ps[1].dados.cultivar, 'FS695');
  assert.equal(ps[2].dados.produtorId, 'p');
  assert.equal(ps[2].dados.venceEm, '2026-12-09');
  assert.equal(ps[2].dados.tipo, 'ligacao');
});

test('IA desligada por padrão: sem as três chaves não liga', () => {
  assert.equal(provedorComercial({}).ligado, false);
  assert.equal(provedorComercial({ IA_COMERCIAL: 'ligado', IA_CHAVE: 'x' }).ligado, false);
  assert.match(provedorComercial({ IA_COMERCIAL: 'ligado', IA_CHAVE: 'x' }).motivo, /sem-treino/);
  assert.equal(provedorComercial({ IA_CHAVE: 'x', IA_PLANO: 'sem-treino' }).ligado, false);
  assert.equal(provedorComercial({ IA_COMERCIAL: 'ligado', IA_CHAVE: 'x', IA_PLANO: 'sem-treino' }).ligado, true);
});

test('registro: só propõe; aprovar lança, cria tarefa e registra visita; nada repete', async () => {
  const est = await req('/registro/estado', { token: t });
  assert.equal(est.corpo.ligado, false);
  assert.equal(est.corpo.leitor, 'regras');
  const r = await req('/registro', { metodo: 'POST', token: t, corpo: { safra: S, texto: 'Visitei o Ademir. Vendi 300 sc FS695 pro Ademir. Amanhã ligar para o Pereira.' } });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  assert.equal(r.corpo.propostas.length, 3);
  // Nada lançado ainda.
  assert.equal((await req(`/comercial/movimentacoes?safra=${Q}`, { token: t })).corpo.length, 0);
  const [visita, venda, tarefa] = r.corpo.propostas;

  const v = await req(`/registro/propostas/${venda.id}/aprovar`, { metodo: 'POST', token: t, corpo: { dados: { sacas: 280 } } });
  assert.equal(v.status, 200, JSON.stringify(v.corpo));
  assert.equal(v.corpo.status, 'aprovada');
  assert.match(v.corpo.resumo, /280 sc FS695/);
  const movs = (await req(`/comercial/movimentacoes?safra=${Q}`, { token: t })).corpo;
  assert.equal(movs.length, 1);
  assert.equal(Number(movs[0].sacas), 280);
  assert.equal((await req(`/registro/propostas/${venda.id}/aprovar`, { metodo: 'POST', token: t })).status, 409);

  const tf = await req(`/registro/propostas/${tarefa.id}/aprovar`, { metodo: 'POST', token: t });
  assert.equal(tf.status, 200, JSON.stringify(tf.corpo));
  const tarefas = (await req('/agenda/tarefas?status=abertas', { token: t })).corpo;
  assert.equal(tarefas.length, 1);
  assert.equal(tarefas[0].produtorId, pereira);
  assert.equal(tarefas[0].tipo, 'ligacao');

  assert.equal((await req(`/registro/propostas/${visita.id}/rejeitar`, { metodo: 'POST', token: t, corpo: { motivo: 'já registrada' } })).corpo.status, 'rejeitada');
  assert.equal((await req('/registro/propostas', { token: t })).corpo.length, 0);
  assert.equal((await req('/registro/propostas?status=todas', { token: tOutra })).corpo.length, 0);
});

test('aprovar com falha mantém pendente; perdido leva o negócio a perdido com motivo', async () => {
  const r = await req('/registro', { metodo: 'POST', token: t, corpo: { safra: S, texto: 'Vendi 100 sc para alguém. O Pereira desistiu, comprou da concorrência.' } });
  const [venda, perdido] = r.corpo.propostas;
  assert.equal(venda.dados.produtorId, null);
  const f = await req(`/registro/propostas/${venda.id}/aprovar`, { metodo: 'POST', token: t });
  assert.equal(f.status, 400);
  assert.equal(f.corpo.campo, 'produtorId');
  assert.equal((await req('/registro/propostas', { token: t })).corpo.length, 2);
  const p = await req(`/registro/propostas/${perdido.id}/aprovar`, { metodo: 'POST', token: t });
  assert.equal(p.status, 200, JSON.stringify(p.corpo));
  const n = (await req(`/comercial/negocios/${negPereira}`, { token: t })).corpo;
  assert.equal(n.estagio, 'perdido');
  const ap = await req(`/registro/aprovacoes?safra=${Q}`, { token: t });
  assert.equal(ap.status, 200, JSON.stringify(ap.corpo));
  assert.equal(ap.corpo.propostas.length, 1);
  assert.equal(ap.corpo.ia.ligado, false);
});

test('com IA ligada: usa o provedor, resolve o cliente na carteira; consultor vê só o dele', async () => {
  let recebido = null;
  usarProvedor(async (texto, extra) => { recebido = { texto, extra }; return [{ tipo: 'gd', trecho: 'área de GD com o Kunz', cliente: 'Kunz', cultivar: 'fs695', sacas: 50, confianca: 0.9 }]; });
  const r = await req('/registro', { metodo: 'POST', token: tAna, corpo: { safra: S, texto: 'Montei área de GD com o Kunz, 50 sc de FS695.' } });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  assert.equal(r.corpo.registro.leitor, 'ia');
  assert.equal(r.corpo.propostas[0].dados.produtorId, ademir);
  assert.equal(r.corpo.propostas[0].dados.cultivar, 'FS695');
  assert.ok(recebido.extra.cultivares.includes('FS695'));
  assert.equal(Object.keys(recebido.extra).join(), 'cultivares');
  assert.equal((await req('/registro/propostas', { token: tAna })).corpo.length, 1);
  usarProvedor(async () => { throw new Error('fora do ar'); });
  const q = await req('/registro', { metodo: 'POST', token: tAna, corpo: { safra: S, texto: 'Amanhã visitar o Ademir.' } });
  assert.equal(q.corpo.registro.leitor, 'regras');
  assert.match(q.corpo.registro.aviso, /IA indisponível/);
  usarProvedor(null);
});
