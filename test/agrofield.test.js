// Agro Field no caderno: ensaios com testemunha e protocolo, análise de solo.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
const Q = encodeURIComponent(S);
let req, fechar, t, tAna, tOutra, sabo, marli, talhao, talhaoMarli;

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
  sabo = await cria('José Cesar Sabo');
  marli = await cria('Marli Feldhaus');
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: ana, produtorId: sabo } });
  const faz = async (produtorId, nome) => {
    const p = (await req('/cadastro/propriedades', { metodo: 'POST', token: t, corpo: { nome, produtorId, papel: 'proprietario', municipio: 'Sinop', uf: 'MT', areaHa: 500 } })).corpo;
    return (await req(`/cadastro/propriedades/${p.id}/talhoes`, { metodo: 'POST', token: t, corpo: { nome: 'T-01', areaHa: 100 } })).corpo.id;
  };
  talhao = await faz(sabo, 'Fazenda Sabo');
  talhaoMarli = await faz(marli, 'Fazenda Marli');
});
after(async () => { await fechar(); await encerrar(); });

test('ensaio: protocolo incompleto lista o que falta; completo vale e conta na meta do promotor', async () => {
  const e = await req('/agrofield/ensaios', { metodo: 'POST', token: tAna, corpo: { safra: S, produtorId: sabo, nome: 'Comparativo FS695 × P3898', tratamentos: [{ cultivar: 'fs695' }] } });
  assert.equal(e.status, 201, JSON.stringify(e.corpo));
  assert.equal(e.corpo.valido, false);
  assert.deepEqual(e.corpo.faltando, ['talhão', 'os dois híbridos', 'manejo', 'semeadura acompanhada', 'identificação física']);
  assert.equal((await req(`/agrofield/ensaios/${e.corpo.id}`, { metodo: 'PATCH', token: tAna, corpo: { talhaoId: talhaoMarli } })).status, 400);
  const ok = await req(`/agrofield/ensaios/${e.corpo.id}`, { metodo: 'PATCH', token: tAna, corpo: {
    talhaoId: talhao, manejo: 'Plantio direto, 2 aplicações de fungicida', semeaduraAcompanhada: true, identificacaoFisica: true, status: 'colhido',
    tratamentos: [{ cultivar: 'P3898', marca: 'Pioneer', testemunha: true, produtividadeScHa: 180 }, { cultivar: 'FS695', marca: 'Forseed', produtividadeScHa: 192.6 }] } });
  assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
  assert.equal(ok.corpo.valido, true);
  const fs = ok.corpo.tratamentos.find((x) => x.cultivar === 'FS695');
  assert.equal(fs.difScHa, 12.6);
  assert.equal(fs.difPct, 7);
  assert.equal((await req(`/agrofield/ensaios?safra=${Q}`, { token: t })).corpo.validos, 1);
  const p = (await req(`/promotor?safra=${Q}`, { token: tAna })).corpo;
  assert.equal(p.indicadores.find((i) => i.indicador === 'comparativos').realizado, 1);
  assert.equal((await req('/agrofield/ensaios', { metodo: 'POST', token: tAna, corpo: { safra: S, produtorId: marli, nome: 'x' } })).status, 400);
  assert.equal((await req(`/agrofield/ensaios?safra=${Q}`, { token: tOutra })).corpo.ensaios.length, 0);
});

test('análise de solo: vazio não é zero; leitura de atenção; isolada por tenant', async () => {
  const a = await req('/agrofield/solo', { metodo: 'POST', token: tAna, corpo: { produtorId: sabo, talhaoId: talhao, dataColeta: '2026-08-10', laboratorio: 'Solocria', phCacl2: '4,8', vPct: 42, alCmolcDm3: 0.2 } });
  assert.equal(a.status, 201, JSON.stringify(a.corpo));
  assert.equal(a.corpo.phCacl2, 4.8);
  assert.equal(a.corpo.pMgDm3, null);
  assert.deepEqual(a.corpo.atencao, ['pH (CaCl₂) abaixo de 5,0: solo ácido', 'saturação por bases abaixo de 50%']);
  assert.equal((await req('/agrofield/solo', { metodo: 'POST', token: tAna, corpo: { produtorId: sabo, dataColeta: '2026-08-10', vPct: 140 } })).status, 400);
  assert.equal((await req(`/agrofield/solo?produtorId=${sabo}`, { token: t })).corpo.length, 1);
  assert.equal((await req('/agrofield/solo', { token: tOutra })).corpo.length, 0);
  assert.equal((await req(`/agrofield/solo/${a.corpo.id}`, { metodo: 'DELETE', token: tAna })).status, 400);
  assert.equal((await req(`/agrofield/talhoes?produtorId=${sabo}`, { token: tAna })).corpo[0].nome, 'T-01');
});
