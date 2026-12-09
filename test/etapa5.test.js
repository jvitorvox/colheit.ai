// Etapa 5 do CRM de franquia: estoque de canal (sell-out FIFO) e estoque próprio.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { cobertura } from '../api/src/modulos/estoque/service.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
let req, base, fechar, t, tAna, tOutra, sabo, marli, tentos;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  await criarUsuario(agro, 'Ana', 'ana@agrolodo.com', 'consultor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, base, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tAna = await entrar(req, 'ana@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  const cria = async (nome) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  sabo = await cria('José Cesar Sabo');
  marli = await cria('Marli Feldhaus');
  tentos = (await req('/comercial/parceiros', { metodo: 'POST', token: t, corpo: { tipo: 'canal', nome: '3 Tentos' } })).corpo.id;
});
after(async () => { await fechar(); await encerrar(); });

const lanca = (corpo) => req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, ...corpo } });
const entrada = (corpo) => req('/estoque/canal/entradas', { metodo: 'POST', token: t, corpo: { safra: S, canalId: tentos, ...corpo } });

test('sell-out: a venda no canal sai do estoque, do mais antigo; o excedente é venda nova', async () => {
  assert.equal((await entrada({ cultivar: 'fs695', sacas: 100, data: '2026-05-01' })).status, 201);
  assert.equal((await entrada({ cultivar: 'FS695', sacas: 50, data: '2026-06-01' })).status, 201);
  assert.equal((await req('/estoque/canal/entradas', { metodo: 'POST', token: tAna, corpo: { safra: S, canalId: tentos, cultivar: 'FS695', sacas: 1 } })).status, 403);
  const r = await lanca({ produtorId: sabo, canalId: tentos, linhas: [{ tipo: 'venda', cultivar: 'FS695', sacas: 120, precoSc: 500 }] });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  let pos = (await req(`/estoque/canal?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  let l = pos.canais[0].produtos[0];
  assert.equal(l.entrada, 150);
  assert.equal(l.baixado, 120);
  assert.equal(l.saldo, 30);
  const ents = (await req(`/estoque/canal/entradas?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  assert.equal(ents[0].saldo, 0);   // maio esgotou primeiro
  assert.equal(ents[1].saldo, 30);
  // Venda maior que o saldo: 30 saem do estoque, 70 são venda nova.
  const r2 = await req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, canalId: tentos, tipo: 'venda', cultivar: 'FS695', sacas: 100 } });
  assert.equal(r2.status, 201, JSON.stringify(r2.corpo));
  assert.equal(r2.corpo.estoqueCanal.saiuDoEstoque, 30);
  assert.equal(r2.corpo.estoqueCanal.vendaNova, 70);
  assert.equal(r2.corpo.movimentacao.origemVolume, 'estoque_canal');
  assert.equal(r2.corpo.estoqueCanal.excedente.origemVolume, 'nova');
  // Na carteira: sell-out fora do vendido.
  const cart = (await req(`/comercial/carteira?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  const m = cart.clientes.find((c) => c.produtorId === marli).produtos[0];
  assert.equal(m.vendido, 70);
  assert.equal(m.sellout, 30);
  const s = cart.clientes.find((c) => c.produtorId === sabo).produtos[0];
  assert.equal(s.vendido, 0);
  assert.equal(s.sellout, 120);
  // Cancelar o sell-out devolve ao estoque.
  await req(`/comercial/movimentacoes/${r2.corpo.movimentacao.id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'teste' } });
  pos = (await req(`/estoque/canal?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  l = pos.canais[0].produtos[0];
  assert.equal(l.saldo, 30);
  // Entrada com baixa ativa não se cancela.
  assert.equal((await req(`/estoque/canal/entradas/${ents[0].id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'x' } })).status, 409);
  // Outra empresa não vê.
  assert.equal((await req(`/estoque/canal?safra=${encodeURIComponent(S)}`, { token: tOutra })).corpo.canais.length, 0);
});

test('sem estoque do híbrido, nada muda; naoBaixarEstoque pula a baixa', async () => {
  const r = await lanca({ produtorId: sabo, canalId: tentos, linhas: [{ tipo: 'venda', cultivar: 'FS450', sacas: 40 }] });
  assert.equal(r.corpo.linhas[0].movimentacao.origemVolume, 'nova');
  const r2 = await req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, canalId: tentos, tipo: 'venda', cultivar: 'FS695', sacas: 10, naoBaixarEstoque: true } });
  assert.equal(r2.corpo.movimentacao.origemVolume, 'nova');
  assert.equal(r2.corpo.estoqueCanal, undefined);
});

test('pedido oficial do canal vira estoque do canal pelo faturado', async () => {
  const csv = 'Pedido SAP;Tipo de ordem;Emissor da ordem;Material;Híbrido;Qtd (sc);Faturado;NF;Data faturamento\n'
    + '4600001;ZOR;3 TENTOS LTDA;100500;FS575;300;200;7001;10/06/2026\n';
  const imp = await fetch(`${base}/importacoes?tipo=vendas_oficial&safra=26%2F27&nome=c.csv`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'text/csv' }, body: csv }).then((r) => r.json());
  await req(`/importacoes/${imp.id}/aplicar`, { metodo: 'POST', token: t });
  const p = (await req(`/oficial/pedidos?safra=${encodeURIComponent(S)}`, { token: t })).corpo.find((x) => x.numeroSap === '4600001');
  assert.equal(p.produtorId, null);
  const e = await req(`/estoque/canal/entradas/do-pedido/${p.id}`, { metodo: 'POST', token: t });
  assert.equal(e.status, 201, JSON.stringify(e.corpo));
  assert.equal((await req(`/estoque/canal/entradas/do-pedido/${p.id}`, { metodo: 'POST', token: t })).status, 409);
  const pos = (await req(`/estoque/canal?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  const l = pos.canais[0].produtos.find((x) => x.cultivar === 'FS575');
  assert.equal(l.entrada, 200);
  assert.equal(l.pedido, 300);
});

test('cobertura do estoque próprio: vínculo explícito primeiro, faturado antes do futuro, nunca negativo', () => {
  const aqs = [{ id: 'a1', cultivar: 'X', sacas: 100, faturado: 60, etapa: 'faturado' }, { id: 'a2', cultivar: 'X', sacas: 50, faturado: 0, etapa: 'prevista' }];
  const ds = [{ id: 'd1', cultivar: 'X', sacas: 50 }, { id: 'd2', cultivar: 'X', sacas: 30 }, { id: 'd3', cultivar: 'X', sacas: 40 }];
  const { destinacoes: c, saldo } = cobertura(aqs, ds, [{ aquisicaoId: 'a1', movimentacaoId: 'd3', parcela: 'futuro', sacas: 40 }]);
  assert.deepEqual(c.map((d) => [d.id, d.situacao, d.semCobertura]), [['d1', 'faturado', 0], ['d2', 'parcial', 20], ['d3', 'futuro', 0]]);
  assert.deepEqual(saldo.get('a1'), { cultivar: 'X', efetivo: 0, futuro: 0 });
});

test('estoque próprio: aquisição, destinação, preciso comprar e ligação com o oficial', async () => {
  const a = await req('/estoque/proprio/aquisicoes', { metodo: 'POST', token: t, corpo: { safra: S, cultivar: 'fs1503', sacas: 200, etapa: 'pedido' } });
  assert.equal(a.status, 201, JSON.stringify(a.corpo));
  await req('/estoque/proprio/aquisicoes', { metodo: 'POST', token: t, corpo: { safra: S, cultivar: 'FS1503', sacas: 100 } }); // prevista: não é estoque
  await lanca({ produtorId: marli, origemVolume: 'estoque_proprio', linhas: [{ tipo: 'venda', cultivar: 'FS1503', sacas: 150, precoSc: 600 }] });
  await lanca({ produtorId: sabo, origemVolume: 'estoque_proprio', linhas: [{ tipo: 'venda', cultivar: 'FS1503', sacas: 80 }] });
  let e = (await req(`/estoque/proprio?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  let p = e.produtos.find((x) => x.cultivar === 'FS1503');
  assert.equal(p.comprado, 200);
  assert.equal(p.prevista, 100);
  assert.equal(p.saldoFuturo, 0);
  assert.equal(p.precisoComprar, 30);
  assert.equal(p.pctComercializado, null);
  assert.match(e.totais.avisoPct, /conciliação pendente/);
  assert.deepEqual(e.destinacoes.map((d) => d.situacao), ['futuro', 'parcial']);
  // Mesmo número do relatório = mesma aquisição; o faturado vem do oficial.
  const csv = 'Pedido SAP;Tipo de ordem;Emissor da ordem;Material;Híbrido;Qtd (sc);Faturado;NF;Data faturamento\n'
    + '4700001;ZOR;AGROLODO FRANQUIA;100900;FS1503;200;200;8001;01/07/2026\n';
  const imp = await fetch(`${base}/importacoes?tipo=vendas_oficial&safra=26%2F27&nome=a.csv`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'text/csv' }, body: csv }).then((r) => r.json());
  await req(`/importacoes/${imp.id}/aplicar`, { metodo: 'POST', token: t });
  e = (await req(`/estoque/proprio?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  assert.ok(e.candidatos.some((c) => c.numeroSap === '4700001'));
  await req(`/estoque/proprio/aquisicoes/${a.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { numeroSap: '4700001' } });
  e = (await req(`/estoque/proprio?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  p = e.produtos.find((x) => x.cultivar === 'FS1503');
  assert.equal(p.faturado, 200);
  assert.equal(e.aquisicoes.find((x) => x.id === a.corpo.id).etapa, 'faturado');
  assert.equal(e.destinacoes[0].situacao, 'faturado');
  // Compra de mais 30: some o "preciso comprar" e o % aparece.
  await req('/estoque/proprio/aquisicoes', { metodo: 'POST', token: t, corpo: { safra: S, cultivar: 'FS1503', sacas: 30, etapa: 'faturado', faturadoSc: 30 } });
  e = (await req(`/estoque/proprio?safra=${encodeURIComponent(S)}`, { token: t })).corpo;
  p = e.produtos.find((x) => x.cultivar === 'FS1503');
  assert.equal(p.precisoComprar, 0);
  assert.equal(p.pctComercializado, 100);
});
