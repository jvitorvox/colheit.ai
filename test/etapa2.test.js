// Etapa 2 do CRM de franquia: formulário com várias linhas, origem do volume,
// vendedores da franquia, pedido manual, nome parecido e as regras novas de ajuste.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dono, encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { semelhanca } from '../api/src/modulos/comercial/service.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
let req, fechar, t, tOutra, ana, paulo, sabo, sabo2, marli, tentos, direta;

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
  tOutra = await entrar(req, 'rival@outra.com');
  const cria = async (nome) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  sabo = await cria('José Cesar Sabo');
  sabo2 = await cria('Jose Cezar Sabo');
  marli = await cria('Marli Feldhaus');
  tentos = (await req('/comercial/parceiros', { metodo: 'POST', token: t, corpo: { tipo: 'canal', nome: '3 Tentos' } })).corpo.id;
  direta = (await req('/comercial/parceiros', { metodo: 'POST', token: t, corpo: { tipo: 'canal', nome: 'Venda direta', generico: true } })).corpo.id;
});
after(async () => { await fechar(); await encerrar(); });

const form = (corpo) => req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, ...corpo } });

test('semelhança de nomes ignora acento e grafia próxima', () => {
  assert.ok(semelhanca('José Cesar Sabo', 'Jose Cezar Sabo') >= 0.4);
  assert.ok(semelhanca('José Cesar Sabo', 'Marli Feldhaus') < 0.2);
  assert.equal(semelhanca('', 'x'), 0);
});

test('formulário com várias linhas: uma transação, total no pé, vendedores com participação', async () => {
  const r = await form({ produtorId: marli, canalId: tentos, clienteId: 'apar-1',
    vendedores: [{ usuarioId: ana, participacao: 60 }, { usuarioId: paulo, participacao: 40 }],
    linhas: [{ tipo: 'venda', cultivar: 'fs695', sacas: 100, precoSc: 500 }, { tipo: 'bonificacao', cultivar: 'FS695', sacas: 10 }, { tipo: 'venda', cultivar: 'FS450', sacas: 50 }] });
  assert.equal(r.status, 201);
  assert.equal(r.corpo.linhas.length, 3);
  assert.equal(r.corpo.totalSacas, 160);
  assert.equal(r.corpo.totalValor, 50000);
  assert.equal(r.corpo.semPreco, 2);
  const m = r.corpo.linhas[0].movimentacao;
  assert.equal(m.origemVolume, 'nova');
  assert.equal(m.vendedores.length, 2);
  assert.ok(r.corpo.linhas.every((l) => l.movimentacao.lancamentoId === m.lancamentoId));
  // Reenvio do mesmo formulário não duplica.
  const de_novo = await form({ produtorId: marli, canalId: tentos, clienteId: 'apar-1',
    linhas: [{ tipo: 'venda', cultivar: 'fs695', sacas: 100, precoSc: 500 }, { tipo: 'bonificacao', cultivar: 'FS695', sacas: 10 }, { tipo: 'venda', cultivar: 'FS450', sacas: 50 }] });
  assert.ok(de_novo.corpo.linhas.every((l) => l.repetida));
});

test('linha ruim derruba o formulário inteiro, e vendedores acima de 100% são recusados', async () => {
  const antes = (await req(`/comercial/movimentacoes?safra=${S}`, { token: t })).corpo.length;
  const r = await form({ produtorId: marli, linhas: [{ tipo: 'venda', cultivar: 'FS575', sacas: 30 }, { tipo: 'venda', cultivar: 'FS575' }] });
  assert.equal(r.status, 400);
  assert.match(r.corpo.erro, /linha 2/);
  assert.equal((await req(`/comercial/movimentacoes?safra=${S}`, { token: t })).corpo.length, antes);
  const v = await form({ produtorId: marli, vendedores: [{ usuarioId: ana, participacao: 70 }, { usuarioId: paulo, participacao: 40 }], linhas: [{ tipo: 'venda', cultivar: 'FS575', sacas: 30 }] });
  assert.equal(v.status, 400);
});

test('origem do volume: estoque do canal exige canal, e a origem não se reescreve', async () => {
  const sem = await form({ produtorId: marli, origemVolume: 'estoque_canal', linhas: [{ tipo: 'venda', cultivar: 'FS575', sacas: 30 }] });
  assert.equal(sem.status, 400);
  const ok = await form({ produtorId: marli, origemVolume: 'estoque_canal', canalId: tentos, linhas: [{ tipo: 'venda', cultivar: 'FS575', sacas: 30 }] });
  assert.equal(ok.status, 201);
  const id = ok.corpo.linhas[0].movimentacao.id;
  await assert.rejects(dono.query("update movimentacao set origem_volume = 'nova' where id = $1", [id]), /não se reescreve/);
});

test('venda em outro nome: nome parecido dá confiança alta; na venda direta é obrigatório', async () => {
  const n = await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS1503', volPotencial: 300, canalId: direta, estagio: 'negociacao' } });
  const nMarli = await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, cultivar: 'FS1503', volPotencial: 300, canalId: direta, estagio: 'negociacao' } });
  const v = await req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo2, tipo: 'venda', cultivar: 'FS1503', sacas: 290, canalId: direta } });
  const outros = v.corpo.sugestoes.filter((x) => x.tipo === 'outro_cliente');
  assert.deepEqual(outros.map((x) => x.negocio.id), [n.corpo.id]);
  assert.equal(outros[0].confianca, 'alta');
  assert.ok(!outros.some((x) => x.negocio.id === nMarli.corpo.id));
  // "Não é esta": não sugere de novo.
  await req(`/comercial/negocios/${n.corpo.id}/nao-relacionar`, { metodo: 'POST', token: t, corpo: { movimentacaoId: v.corpo.movimentacao.id } });
  const c = (await req(`/comercial/negocios/${n.corpo.id}`, { token: t })).corpo;
  assert.equal(c.comercial, 'Em negociação');
});

test('ajuste: fechado aqui e a venda do cliente está em outro negócio', async () => {
  const a = await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS800', volPotencial: 100 } });
  const b = await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS800', volPotencial: 100 } });
  const v = await req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, tipo: 'venda', cultivar: 'FS800', sacas: 100, negocioId: a.corpo.id } });
  assert.equal(v.corpo.negocio.estagio, 'fechado');
  // b fecha "na mão": pelo dono, para simular o dado antigo do artefato.
  await dono.query("update negocio set estagio = 'fechado' where id = $1", [b.corpo.id]);
  const aj = (await req(`/comercial/ajustes?safra=${S}`, { token: t })).corpo.itens;
  const item = aj.find((i) => i.regra === 'fechado_venda_em_outro_negocio' && i.negocioId === b.corpo.id);
  assert.ok(item);
  assert.deepEqual(item.acoes, ['encerrar_duplicado', 'juntar_aqui', 'reabrir']);
  assert.ok(!aj.some((i) => i.regra === 'fechado_sem_venda' && i.negocioId === b.corpo.id));
});

test('ajuste: fechado aqui e a venda foi lançada em outro nome', async () => {
  const n = await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS900', volPotencial: 200, canalId: tentos } });
  await dono.query("update negocio set estagio = 'fechado' where id = $1", [n.corpo.id]);
  await req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo2, tipo: 'venda', cultivar: 'FS900', sacas: 200, canalId: tentos } });
  const aj = (await req(`/comercial/ajustes?safra=${S}`, { token: t })).corpo.itens;
  const item = aj.find((i) => i.regra === 'fechado_venda_outro_nome' && i.negocioId === n.corpo.id);
  assert.ok(item);
  assert.equal(item.confianca, 'alta');
  // Corrigir o cliente pelo vínculo existente fecha o caso.
  const r = await req(`/comercial/negocios/${n.corpo.id}/vincular`, { metodo: 'POST', token: t, corpo: { movimentacaoIds: [item.movimentacaoId], corrigirCliente: true } });
  assert.equal(r.status, 200);
  const depois = (await req(`/comercial/ajustes?safra=${S}`, { token: t })).corpo.itens;
  assert.ok(!depois.some((i) => i.negocioId === n.corpo.id && i.regra.startsWith('fechado')));
});

test('pedido manual: lança, muda status, faturado não passa do pedido, cancelar exige motivo', async () => {
  const p = await req('/comercial/pedidos-manuais', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, cultivar: 'fs695', sacas: 100, clienteId: 'pm-1' } });
  assert.equal(p.status, 201);
  assert.match(p.corpo.pedido.codigo, /^PM-0001$/);
  assert.equal((await req('/comercial/pedidos-manuais', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, cultivar: 'fs695', sacas: 100, clienteId: 'pm-1' } })).corpo.repetido, true);
  const id = p.corpo.pedido.id;
  const parcial = await req(`/comercial/pedidos-manuais/${id}`, { metodo: 'PATCH', token: t, corpo: { status: 'parcial', faturadoSc: 40 } });
  assert.equal(parcial.corpo.faturadoSc, 40);
  assert.equal((await req(`/comercial/pedidos-manuais/${id}`, { metodo: 'PATCH', token: t, corpo: { faturadoSc: 140 } })).status, 400);
  const fat = await req(`/comercial/pedidos-manuais/${id}`, { metodo: 'PATCH', token: t, corpo: { status: 'faturado' } });
  assert.equal(fat.corpo.faturadoSc, 100);
  assert.equal((await req(`/comercial/pedidos-manuais/${id}`, { metodo: 'PATCH', token: t, corpo: { status: 'cancelado' } })).status, 400);
  assert.equal((await req(`/comercial/pedidos-manuais?safra=${S}`, { token: tOutra })).corpo.length, 0);
});

test('negócios compatíveis para o "somar a um negócio já aberto?"', async () => {
  const n = await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, cultivar: 'FS333', volPotencial: 50 } });
  const c = await req(`/comercial/negocios-compativeis?produtorId=${marli}&safra=${S}&cultivar=fs333`, { token: t });
  assert.deepEqual(c.corpo.map((x) => x.id), [n.corpo.id]);
});
