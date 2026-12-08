// Etapa 1 do CRM de franquia: clientes com perfil, área por safra, apelidos,
// busca sem acento, vendedores de revenda, canais e catálogo com TSI.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
let req, fechar, t, tc, tOutra, joao, irmaos, tentos, direta;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  await criarUsuario(agro, 'Paulo', 'paulo@agrolodo.com', 'consultor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tc = await entrar(req, 'paulo@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  const cria = async (nome) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  joao = await cria('João Conceição Brandalise');
  irmaos = await cria('Irmãos Dalmolin');
  tentos = (await req('/comercial/parceiros', { metodo: 'POST', token: t, corpo: { tipo: 'canal', nome: '3 Tentos' } })).corpo.id;
  direta = (await req('/comercial/parceiros', { metodo: 'POST', token: t, corpo: { tipo: 'canal', nome: 'Venda direta', generico: true } })).corpo.id;
});
after(async () => { await fechar(); await encerrar(); });

test('lista de clientes: todo produtor da carteira, prospect P5 por padrão, share não calculado sem área', async () => {
  const r = await req(`/clientes?safra=${S}`, { token: t });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.length, 2);
  const j = r.corpo.find((c) => c.id === joao);
  assert.equal(j.situacao, 'prospect');
  assert.equal(j.share, null);
  assert.ok(/^P[1-5]$/.test(j.prioridade));
});

test('busca sem acento, em qualquer ordem, por apelido', async () => {
  const a = await req(`/clientes/${joao}/apelidos`, { metodo: 'POST', token: t, corpo: { apelido: 'Joãozinho da Serra' } });
  assert.equal(a.status, 201);
  const q = (x) => req(`/clientes/busca?safra=${S}&q=${encodeURIComponent(x)}`, { token: t }).then((r) => r.corpo.map((c) => c.id));
  assert.deepEqual(await q('conceicao joao'), [joao]);
  assert.deepEqual(await q('BRANDALISE'), [joao]);
  assert.deepEqual(await q('joaozinho'), [joao]);
  assert.deepEqual(await q('dalmolin irm'), [irmaos]);
  assert.deepEqual(await q('ninguém'), []);
});

test('perfil: grava, sobe a versão e recusa versão velha com 409', async () => {
  const p1 = await req(`/clientes/${joao}/perfil`, { metodo: 'PATCH', token: t,
    corpo: { versao: 0, potencial: 'estrategico', relacionamento: 'forte', situacao: 'negociacao', canalId: tentos } });
  assert.equal(p1.status, 200);
  assert.equal(p1.corpo.versao, 1);
  const velho = await req(`/clientes/${joao}/perfil`, { metodo: 'PATCH', token: t, corpo: { versao: 0, situacao: 'perdido' } });
  assert.equal(velho.status, 409);
  assert.equal(velho.corpo.atual.versao, 1);
  const fixa = await req(`/clientes/${joao}/perfil`, { metodo: 'PATCH', token: t, corpo: { versao: 1, prioridadeFixa: 'p1' } });
  assert.equal(fixa.status, 200);
  const f = (await req(`/clientes/${joao}?safra=${S}`, { token: t })).corpo;
  assert.equal(f.prioridade, 'P1');
  assert.equal(f.prioridadeFixa, 'P1');
  assert.ok(f.prioridadeCalculada);
  assert.equal(f.canal, '3 Tentos');
  assert.equal(f.potencial, 'estrategico');
  const ruim = await req(`/clientes/${joao}/perfil`, { metodo: 'PATCH', token: t, corpo: { situacao: 'feliz' } });
  assert.equal(ruim.status, 400);
});

test('área por safra, share da mesma safra e cópia só com motivo', async () => {
  await req(`/clientes/${joao}/areas`, { metodo: 'PUT', token: t, corpo: { safra: S, ciclo: 'safrinha', hectares: 1000 } });
  await req('/comercial/movimentacoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: joao, tipo: 'venda', cultivar: 'FS695', sacas: 250, canalId: tentos } });
  const c = (await req(`/clientes?safra=${S}`, { token: t })).corpo.find((x) => x.id === joao);
  assert.equal(c.areaHa, 1000);
  assert.equal(c.share, 25);
  // Outra safra não herda a área.
  const outra = (await req('/clientes?safra=27/28', { token: t })).corpo.find((x) => x.id === joao);
  assert.equal(outra.share, null);
  const sem = await req(`/clientes/${joao}/areas/copiar`, { metodo: 'POST', token: t, corpo: { de: S, para: '27/28' } });
  assert.equal(sem.status, 400);
  const com = await req(`/clientes/${joao}/areas/copiar`, { metodo: 'POST', token: t, corpo: { de: S, para: '27/28', motivo: 'mesma área confirmada por telefone' } });
  assert.equal(com.status, 201);
  const f = (await req(`/clientes/${joao}?safra=27/28`, { token: t })).corpo;
  const copiada = f.areas.find((a) => a.safra === '27/28');
  assert.equal(copiada.origem, 'copiada');
  assert.equal(copiada.copiadaDe, S);
  assert.equal(f.areaHa, 1000);
  assert.equal(f.movimentacoes.length, 1);
});

test('vendedor de revenda, ranking e canais com cliente e produto', async () => {
  const v = await req(`/comercial/parceiros/${tentos}/vendedores`, { metodo: 'POST', token: t, corpo: { nome: 'Rodrigo' } });
  assert.equal(v.status, 201);
  const naDireta = await req(`/comercial/parceiros/${direta}/vendedores`, { metodo: 'POST', token: t, corpo: { nome: 'X' } });
  assert.equal(naDireta.status, 201);
  let canais = (await req(`/comercial/canais?safra=${S}`, { token: t })).corpo;
  assert.deepEqual(canais.semVendedor.map((x) => x.id), [joao]);
  await req(`/clientes/${joao}/perfil`, { metodo: 'PATCH', token: t, corpo: { vendedorRevendaId: v.corpo.id } });
  canais = (await req(`/comercial/canais?safra=${S}`, { token: t })).corpo;
  assert.equal(canais.semVendedor.length, 0);
  const tt = canais.canais.find((c) => c.nome === '3 Tentos');
  assert.equal(tt.vendido, 250);
  assert.equal(tt.clientes[0].produtos[0].cultivar, 'FS695');
  assert.equal(canais.ranking.find((r) => r.nome === 'Rodrigo').vendido, 250);
});

test('catálogo com híbrido, TSI e código SAP, e posição por produto', async () => {
  const p = await req('/catalogo/produtos', { metodo: 'POST', token: t, corpo: { nome: 'FS695 PRO4 60K', hibrido: 'fs695', tsi: 'PRO4', codigoSap: '700123' } });
  assert.equal(p.status, 201);
  const lista = (await req('/catalogo/produtos', { token: t })).corpo;
  assert.equal(lista[0].hibrido, 'FS695');
  assert.equal(lista[0].tsi, 'PRO4');
  const pos = (await req(`/comercial/produtos?safra=${S}`, { token: t })).corpo;
  assert.equal(pos[0].cultivar, 'FS695');
  assert.equal(pos[0].vendido, 250);
  assert.equal(pos[0].produtos[0].tsi, 'PRO4');
});

test('visão geral: matriz e listas', async () => {
  const r = (await req(`/clientes/visao-geral?safra=${S}`, { token: t })).corpo;
  assert.equal(r.matriz.length, 2);
  assert.equal(r.defender[0].id, joao);
  assert.equal(r.semArea, 1);
});

test('isolamento: outro tenant não vê nem mexe no cliente', async () => {
  assert.equal((await req(`/clientes?safra=${S}`, { token: tOutra })).corpo.length, 0);
  assert.equal((await req(`/clientes/${joao}?safra=${S}`, { token: tOutra })).status, 404);
  const m = await req(`/clientes/${joao}/perfil`, { metodo: 'PATCH', token: tOutra, corpo: { situacao: 'perdido' } });
  assert.equal(m.status, 404);
  assert.equal((await req(`/clientes/busca?q=joao`, { token: tOutra })).corpo.length, 0);
});
