// Núcleo comercial do CRM de franquia: negócio, livro de movimentações,
// Gestão de carteira e Ajustes de CRM.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dono, encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
let req, fechar, t, tOutra, sabo, marli, tentos, direta;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra Franquia', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');

  const cria = async (nome) => (await req('/cadastro/produtores', {
    metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  sabo = await cria('José Cesar Sabo');
  marli = await cria('Marli Feldhaus');

  tentos = (await req('/comercial/parceiros', { metodo: 'POST', token: t,
    corpo: { tipo: 'canal', nome: '3 Tentos' } })).corpo.id;
  direta = (await req('/comercial/parceiros', { metodo: 'POST', token: t,
    corpo: { tipo: 'canal', nome: 'Venda direta', generico: true } })).corpo.id;
});

after(async () => { await fechar(); await encerrar(); });

const negocio = (corpo) => req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, ...corpo } });
const lancar = (corpo) => req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, ...corpo } });

/* --------------------------------------------------------------- negócios */

test('vários negócios por cliente e safra, com código e probabilidade do estágio', async () => {
  const a = await negocio({ produtorId: sabo, cultivar: 'fs695', volPotencial: 300, estagio: 'negociacao' });
  const b = await negocio({ produtorId: sabo, cultivar: 'FS1503', volPotencial: 200 });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.match(a.corpo.codigo, /^NEG-\d{4}-0001$/);
  assert.equal(a.corpo.cultivar, 'FS695');
  assert.equal(a.corpo.probabilidade, 30);
  assert.equal(a.corpo.ponderado, 90);
  assert.equal(b.corpo.probabilidade, 10);
});

test('o negócio não nasce fechado e não fecha sem venda', async () => {
  const r = await negocio({ produtorId: sabo, estagio: 'fechado' });
  assert.equal(r.status, 400);
  const n = await negocio({ produtorId: marli, cultivar: 'FS450', volPotencial: 100 });
  const f = await req(`/comercial/negocios/${n.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { estagio: 'fechado' } });
  assert.equal(f.status, 400);
  assert.match(f.corpo.erro, /não fecha sem venda/);
});

test('edição rápida grava de/para, e perder exige motivo', async () => {
  const n = await negocio({ produtorId: marli, cultivar: 'FS575', volPotencial: 150 });
  const r = await req(`/comercial/negocios/${n.corpo.id}`, {
    metodo: 'PATCH', token: t, corpo: { volProvavel: 120, probabilidade: 70, fecharAte: '2026-12-01' } });
  assert.equal(r.corpo.volume, 120);
  assert.equal(r.corpo.probabilidade, 70);
  assert.equal(r.corpo.vencido, true);
  const p = await req(`/comercial/negocios/${n.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { estagio: 'perdido' } });
  assert.equal(p.status, 400);
  const det = await req(`/comercial/negocios/${n.corpo.id}`, { token: t });
  const campos = det.corpo.historico.map((h) => h.campo);
  assert.ok(['vol_provavel', 'probabilidade', 'fechar_ate'].every((c) => campos.includes(c)));
  assert.equal(det.corpo.historico.find((h) => h.campo === 'probabilidade').para, '70');
});

/* ----------------------------------------------------------- movimentações */

test('venda lançada dentro do negócio fecha o negócio e informa o saldo', async () => {
  const n = await negocio({ produtorId: sabo, cultivar: 'FS500', volPotencial: 400 });
  const r = await lancar({ produtorId: sabo, cultivar: 'FS500', sacas: 300, tipo: 'venda',
    canalId: tentos, negocioId: n.corpo.id, precoSc: 1250 });
  assert.equal(r.status, 201);
  assert.equal(r.corpo.negocio.estagio, 'fechado');
  assert.equal(r.corpo.saldoEmAberto, 100);

  const s = await req(`/comercial/negocios/${n.corpo.id}/manter-saldo`, { metodo: 'POST', token: t });
  assert.equal(s.status, 201);
  assert.equal(s.corpo.volume, 100);
  assert.equal(s.corpo.saldoDe, n.corpo.id);
  assert.equal(s.corpo.aberto, true);
});

test('venda nova com negócio aberto do mesmo cliente volta como sugestão, sem vincular', async () => {
  const r = await lancar({ produtorId: sabo, cultivar: 'FS695', sacas: 300, tipo: 'venda', canalId: tentos });
  assert.equal(r.status, 201);
  assert.equal(r.corpo.movimentacao.negocioId, null);
  const s = r.corpo.sugestoes.find((x) => x.tipo === 'mesmo_cliente');
  assert.equal(s.negocio.cultivar, 'FS695');

  const v = await req(`/comercial/negocios/${s.negocio.id}/vincular`, {
    metodo: 'POST', token: t, corpo: { movimentacaoIds: [r.corpo.movimentacao.id] } });
  assert.equal(v.status, 200);
  assert.equal(v.corpo.negocio.estagio, 'fechado');
  assert.equal(v.corpo.negocio.vinculadoSc, 300);
});

test('venda em outro nome que bate com negócio de outro cliente: corrigir cria nova e cancela a original', async () => {
  const n = await negocio({ produtorId: marli, cultivar: 'FS1503', volPotencial: 210, canalId: tentos });
  const r = await lancar({ produtorId: sabo, cultivar: 'FS1503', sacas: 200, tipo: 'venda', canalId: tentos });
  const s = r.corpo.sugestoes.find((x) => x.tipo === 'outro_cliente');
  assert.equal(s.negocio.id, n.corpo.id);

  const sem = await req(`/comercial/negocios/${n.corpo.id}/vincular`, {
    metodo: 'POST', token: t, corpo: { movimentacaoIds: [r.corpo.movimentacao.id] } });
  assert.equal(sem.status, 400);

  const v = await req(`/comercial/negocios/${n.corpo.id}/vincular`, {
    metodo: 'POST', token: t, corpo: { movimentacaoIds: [r.corpo.movimentacao.id], corrigirCliente: true } });
  assert.equal(v.status, 200);
  assert.equal(v.corpo.negocio.vinculadoSc, 200);

  const det = await req(`/comercial/negocios/${n.corpo.id}`, { token: t });
  const nova = det.corpo.movimentacoes.find((m) => !m.canceladaEm);
  assert.equal(nova.produtorId, marli);
  assert.equal(nova.substituiId, r.corpo.movimentacao.id);
  const todas = await req(`/comercial/movimentacoes?safra=${encodeURIComponent(S)}&canceladas=true`, { token: t });
  const original = todas.corpo.find((m) => m.id === r.corpo.movimentacao.id);
  assert.match(original.motivoCancelamento, /cliente corrigido/);
});

test('venda direta é canal genérico: canal + volume não basta para sugerir outro cliente', async () => {
  await negocio({ produtorId: marli, cultivar: 'FS700', volPotencial: 80, canalId: direta });
  const r = await lancar({ produtorId: sabo, cultivar: 'FS700', sacas: 80, tipo: 'venda', canalId: direta });
  assert.equal(r.corpo.sugestoes.filter((x) => x.tipo === 'outro_cliente').length, 0);
});

test('reenvio com o mesmo clienteId não duplica; lançamento igual pede confirmação', async () => {
  const corpo = { produtorId: marli, cultivar: 'FS800', sacas: 50, tipo: 'bonificacao', clienteId: 'cel-1' };
  const a = await lancar(corpo);
  const b = await lancar(corpo);
  assert.equal(b.corpo.repetida, true);
  assert.equal(b.corpo.movimentacao.id, a.corpo.movimentacao.id);

  const c = await lancar({ ...corpo, clienteId: 'cel-2' });
  assert.equal(c.status, 409);
  const d = await lancar({ ...corpo, clienteId: 'cel-2', confirmarDuplicada: true });
  assert.equal(d.status, 201);
});

test('RNC é bonificação com motivo, e motivo não vale em venda', async () => {
  const r = await lancar({ produtorId: sabo, cultivar: 'FS695', sacas: 20, tipo: 'bonificacao', rnc: true });
  assert.equal(r.corpo.movimentacao.motivoBonif, 'RNC');
  const v = await lancar({ produtorId: sabo, cultivar: 'FS695', sacas: 20, tipo: 'venda', rnc: true });
  assert.equal(v.status, 400);
});

test('o livro não se reescreve nem se apaga, nem pelo papel da aplicação', async () => {
  const r = await lancar({ produtorId: sabo, cultivar: 'FS900', sacas: 10, tipo: 'venda' });
  const id = r.corpo.movimentacao.id;
  await assert.rejects(dono.query('update movimentacao set sacas = 99 where id = $1', [id]), /não se reescreve/);
  await assert.rejects(dono.query('delete from movimentacao where id = $1', [id]), /não se apaga/);

  const c = await req(`/comercial/movimentacoes/${id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'lançada errado' } });
  assert.ok(c.corpo.canceladaEm);
  await assert.rejects(dono.query('update movimentacao set cancelada_em = null where id = $1', [id]), /não se desfaz/);
});

/* ------------------------------------------------------ Gestão de carteira */

test('carteira: total = vendido + bonificado, sell-out fora, sem pedido por híbrido', async () => {
  await lancar({ produtorId: sabo, cultivar: 'FS695', sacas: 50, tipo: 'sellout', canalId: tentos });
  // Pedido de 200 sc de FS695 para o Sabo, faturado (etapa 4) — carga pelo dono.
  const ped = await req('/pedidos', { metodo: 'POST', token: t, corpo: {
    numero: 'PD-1', safra: S, produtorId: sabo, itens: [{ cultivar: 'FS695', quantidade: 200 }] } });
  assert.equal(ped.status, 201);
  await dono.query('update pedido set etapa = 4 where id = $1', [ped.corpo.id]);

  const r = await req(`/comercial/carteira?safra=${encodeURIComponent(S)}`, { token: t });
  assert.equal(r.status, 200);
  const sabo695 = r.corpo.clientes.find((c) => c.produtorId === sabo).produtos.find((p) => p.cultivar === 'FS695');
  // 300 de venda (vinculada antes) + 20 bonificadas RNC; 50 de sell-out fora.
  assert.equal(sabo695.vendido, 300);
  assert.equal(sabo695.bonificado, 20);
  assert.equal(sabo695.total, 320);
  assert.equal(sabo695.sellout, 50);
  assert.equal(sabo695.pedido, 200);
  assert.equal(sabo695.faturado, 200);
  assert.equal(sabo695.semPedido, 120);

  // Um pedido a mais num híbrido não abate o que falta em outro.
  const s = r.corpo.clientes.find((c) => c.produtorId === sabo);
  assert.equal(s.semPedido, s.produtos.reduce((t, p) => t + p.semPedido, 0));
  assert.equal(s.pct.vendido, Math.round((s.vendido / s.total) * 1000) / 10);

  // Filtro por híbrido recalcula os totais só com o que sobrou.
  const f = await req(`/comercial/carteira?safra=${encodeURIComponent(S)}&cultivar=FS695`, { token: t });
  assert.ok(f.corpo.clientes.every((c) => c.produtos.every((p) => p.cultivar === 'FS695')));
  assert.equal(f.corpo.totais.total, f.corpo.hibridos[0].total);
});

test('GD automática é visão: até 100 sc por cliente + safra + híbrido, sem RNC', async () => {
  const r = await req(`/comercial/carteira?safra=${encodeURIComponent(S)}`, { token: t });
  const marli800 = r.corpo.clientes.find((c) => c.produtorId === marli).produtos.find((p) => p.cultivar === 'FS800');
  assert.equal(marli800.gdAutomatica, true);
  const sabo695 = r.corpo.clientes.find((c) => c.produtorId === sabo).produtos.find((p) => p.cultivar === 'FS695');
  assert.equal(sabo695.gdAutomatica, false);
});

/* ---------------------------------------------------------- Ajustes de CRM */

test('ajustes de CRM apontam o que não fecha, e "não é a mesma" fica registrado', async () => {
  const n = await negocio({ produtorId: marli, cultivar: 'FS999', volPotencial: 60 });
  const m = await lancar({ produtorId: marli, cultivar: 'FS999', sacas: 60, tipo: 'venda' });

  const a = await req(`/comercial/ajustes?safra=${encodeURIComponent(S)}`, { token: t });
  const regras = new Set(a.corpo.itens.map((i) => i.regra));
  assert.ok(regras.has('venda_sem_negocio'));
  assert.ok(regras.has('duplicada'));

  const item = a.corpo.itens.find((i) => i.regra === 'venda_sem_negocio' && i.negocioId === n.corpo.id);
  assert.equal(item.movimentacaoId, m.corpo.movimentacao.id);
  await req('/comercial/ajustes/descartar', { metodo: 'POST', token: t,
    corpo: { regra: item.regra, chave: item.chave, motivo: 'outra venda' } });
  const b = await req(`/comercial/ajustes?safra=${encodeURIComponent(S)}`, { token: t });
  assert.ok(!b.corpo.itens.some((i) => i.chave === item.chave));
});

test('fechado com a venda cancelada depois volta como ajuste', async () => {
  const n = await negocio({ produtorId: sabo, cultivar: 'FS111', volPotencial: 40 });
  const m = await lancar({ produtorId: sabo, cultivar: 'FS111', sacas: 40, tipo: 'venda', negocioId: n.corpo.id });
  await req(`/comercial/movimentacoes/${m.corpo.movimentacao.id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'desistiu' } });
  const a = await req(`/comercial/ajustes?safra=${encodeURIComponent(S)}`, { token: t });
  const item = a.corpo.itens.find((i) => i.regra === 'fechado_sem_venda' && i.negocioId === n.corpo.id);
  assert.match(item.descricao, /venda foi cancelada/);
  assert.ok(item.acoes.includes('reabrir'));
});

/* -------------------------------------------------------------- isolamento */

test('outra franquia não vê nada disso', async () => {
  const q = encodeURIComponent(S);
  const n = await req(`/comercial/negocios?safra=${q}`, { token: tOutra });
  assert.equal(n.corpo.linhas.length, 0);
  const m = await req(`/comercial/movimentacoes?safra=${q}`, { token: tOutra });
  assert.equal(m.corpo.length, 0);
  const c = await req(`/comercial/carteira?safra=${q}`, { token: tOutra });
  assert.equal(c.corpo.clientes.length, 0);
  const p = await req('/comercial/parceiros', { token: tOutra });
  assert.equal(p.corpo.length, 0);
  const l = await req('/comercial/movimentacoes', { metodo: 'POST', token: tOutra,
    corpo: { safra: S, produtorId: sabo, cultivar: 'FS695', sacas: 1, tipo: 'venda' } });
  assert.equal(l.status, 400);
});
