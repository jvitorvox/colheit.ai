// Etapa 0 do CRM de franquia: tabelas sensíveis fora do alcance da aplicação e
// regras da safra versionadas.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dono, encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

let req, fechar, t, tc, tOutra;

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
});
after(async () => { await fechar(); await encerrar(); });

test('o papel da aplicação não alcança as tabelas sensíveis', async () => {
  const appUser = process.env.APP_DB_USER;
  for (const t of ['produtor_acesso', 'codigo_acesso', 'tentativa_login', 'recuperacao_senha',
    'cadastro_pendente', 'cadastro_tentativa', 'plataforma_usuario']) {
    const { rows } = await dono.query(
      `select has_table_privilege($1, $2, 'select') as l, has_table_privilege($1, $2, 'insert') as g`, [appUser, t]);
    assert.deepEqual(rows[0], { l: false, g: false }, t);
  }
});

test('o login continua funcionando depois do revoke', async () => {
  const r = await req('/auth/login', { metodo: 'POST', corpo: { email: 'lucas@agrolodo.com', senha: 'errada' } });
  assert.ok(r.status >= 400 && r.status < 500);
  assert.ok(await entrar(req, 'lucas@agrolodo.com'));
});

test('regras da safra: padrão, mudança versionada e isolamento', async () => {
  const antes = await req('/comercial/regras?safra=26/27', { token: t });
  assert.equal(antes.status, 200);
  const gd = antes.corpo.find((r) => r.chave === 'gd_corte_sc');
  assert.equal(gd.valor, 100);
  assert.equal(gd.historico, null);

  const m = await req('/comercial/regras/gd_corte_sc', { metodo: 'PUT', token: t, corpo: { safra: '26/27', valor: 80, motivo: 'acordo da rede' } });
  assert.equal(m.status, 200);
  assert.equal(m.corpo.valor, 80);
  await req('/comercial/regras/gd_corte_sc', { metodo: 'PUT', token: t, corpo: { safra: '26/27', valor: 90 } });
  const depois = (await req('/comercial/regras?safra=26/27', { token: t })).corpo.find((r) => r.chave === 'gd_corte_sc');
  assert.equal(depois.valor, 90);
  assert.equal(depois.historico.length, 2);
  assert.equal(depois.historico[1].motivo, 'acordo da rede');

  // Outra safra e outro tenant continuam no padrão.
  assert.equal((await req('/comercial/regras?safra=25/26', { token: t })).corpo.find((r) => r.chave === 'gd_corte_sc').valor, 100);
  assert.equal((await req('/comercial/regras?safra=26/27', { token: tOutra })).corpo.find((r) => r.chave === 'gd_corte_sc').valor, 100);
});

test('regra: só gestor muda, tipo do valor conferido', async () => {
  const c = await req('/comercial/regras/gd_corte_sc', { metodo: 'PUT', token: tc, corpo: { safra: '26/27', valor: 10 } });
  assert.equal(c.status, 403);
  const tipo = await req('/comercial/regras/gd_corte_sc', { metodo: 'PUT', token: t, corpo: { safra: '26/27', valor: 'cem' } });
  assert.equal(tipo.status, 400);
  const nada = await req('/comercial/regras/inventada', { metodo: 'PUT', token: t, corpo: { safra: '26/27', valor: 1 } });
  assert.equal(nada.status, 404);
  const safra = await req('/comercial/regras?safra=2026', { token: t });
  assert.equal(safra.status, 400);
});
