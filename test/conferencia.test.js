// Etapa 11: conferência da carga (CRM antigo × colheit.ai, safra a safra).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { normalizarSafra } from '../api/src/modulos/conferencia/service.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

let req, fechar, base, t, tAna, tOutra, sabo;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  await criarUsuario(agro, 'Ana', 'ana@agrolodo.com', 'consultor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, fechar, base } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tAna = await entrar(req, 'ana@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  sabo = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'José César Sabo', documentos: [{ tipo: 'cpf', valor: '52998224725' }] } })).corpo.id;
  const marli = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'Marli Fontana' } })).corpo.id;
  const celso = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'Celso Brandalise' } })).corpo.id;
  const lanca = (safra, produtorId, linhas) => req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra, produtorId, linhas } });
  await lanca('26/27', sabo, [{ tipo: 'venda', cultivar: 'FS695', sacas: 300 }, { tipo: 'bonificacao', cultivar: 'FS695', sacas: 10 }]);
  await lanca('26/27', marli, [{ tipo: 'venda', cultivar: 'FS450', sacas: 100 }]);
  await lanca('26/27', celso, [{ tipo: 'venda', cultivar: 'FS450', sacas: 40 }]);
  await lanca('25/26', sabo, [{ tipo: 'venda', cultivar: 'FS695', sacas: 200 }]);
});
after(async () => { await fechar(); await encerrar(); });

const subir = (csv, token, q = '') => fetch(`${base}/conferencia?nome=crm.csv${q}`, {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'text/csv' }, body: csv,
}).then(async (r) => ({ status: r.status, corpo: await r.json() }));

test('safra em vários formatos vira 26/27', () => {
  assert.equal(normalizarSafra('2026/2027'), '26/27');
  assert.equal(normalizarSafra('2026/27'), '26/27');
  assert.equal(normalizarSafra('26-27'), '26/27');
  assert.equal(normalizarSafra('2026'), '26/27');
  assert.equal(normalizarSafra('x'), null);
});

test('confere safra a safra: bate, diverge, sem cliente, vazio não é zero, só no colheit.ai', async () => {
  const csv = [
    'Safra;Cliente;CPF/CNPJ;Vendido (sc);Bonificado',
    '2026/27;Sabo;529.982.247-25;300;10',
    '26/27;MARLI FONTANA;;90;',
    '26/27;Fulano Desconhecido;;50;0',
    '25/26;Jose Cesar Sabo;;200;',
  ].join('\n');
  const r = await subir(csv, t);
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  const c = r.corpo;
  assert.deepEqual(c.campos, ['vendido', 'bonificado']);
  assert.deepEqual(c.safras.map((s) => s.safra), ['25/26', '26/27']);
  const s27 = c.safras[1];
  const porNome = Object.fromEntries(s27.linhas.map((l) => [l.produtor ?? l.cliente, l]));
  assert.equal(porNome['José César Sabo'].ok, true, 'casou pelo CPF');
  assert.equal(porNome['Marli Fontana'].campos.vendido.dif, 10);
  assert.equal(porNome['Marli Fontana'].campos.bonificado.crm, null, 'vazio não é zero');
  assert.equal(porNome['Fulano Desconhecido'].produtorId, null);
  assert.deepEqual(s27.soNoColheit.map((x) => x.produtor), ['Celso Brandalise']);
  assert.equal(s27.totais.vendido.crm, 440);
  assert.equal(s27.totais.vendido.nosso, 440);
  assert.equal(c.safras[0].linhas[0].ok, true, '25/26 casou pelo nome sem acento');
  assert.equal(c.safras[0].totais.bonificado.crm, null, 'coluna vazia na safra inteira não tem total');
  assert.equal(c.resumo.semCliente, 1);
  assert.equal(c.resumo.iguais, 2);
  assert.equal(c.resumo.diferentes, 2);

  const lista = (await req('/conferencia', { token: t })).corpo;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].arquivo, 'crm.csv');
  const de = (await req(`/conferencia/${c.id}`, { token: t })).corpo;
  assert.equal(de.safras.length, 2);
  assert.equal((await req(`/conferencia/${c.id}`, { token: tOutra })).status, 404);
  assert.deepEqual((await req('/conferencia', { token: tOutra })).corpo, []);
});

test('sem coluna de safra pede a safra; só o gestor confere; arquivo sem colunas úteis é recusado', async () => {
  assert.equal((await subir('Cliente;Vendido\nSabo;300', t)).status, 400);
  const ok = await subir('Cliente;Vendido\nJose Cesar Sabo;300', t, '&safra=26%2F27');
  assert.equal(ok.status, 201);
  assert.equal(ok.corpo.safras[0].linhas[0].ok, true);
  assert.equal((await subir('Cliente;Vendido\nSabo;300', tAna, '&safra=26%2F27')).status, 403);
  assert.equal((await subir('Cliente;Cidade\nSabo;Sinop', t, '&safra=26%2F27')).status, 400);
});
