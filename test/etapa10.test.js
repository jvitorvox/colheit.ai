// Etapa 10 do CRM de franquia: equipe e custos, comissão, rentabilidade,
// promotor (score e "sem valores") e inteligência de mercado.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
const Q = encodeURIComponent(S);
let req, base, fechar, t, tAna, tOutra, sabo, marli, ana;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  ana = await criarUsuario(agro, 'Ana', 'ana@agrolodo.com', 'consultor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, base, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tAna = await entrar(req, 'ana@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  const cria = async (nome) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  sabo = await cria('José Cesar Sabo');
  marli = await cria('Marli Feldhaus');
  await cria('Vilmar Pozzobon');
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: ana, produtorId: sabo } });
  const lanca = (corpo) => req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, ...corpo } });
  // Sabo: 200 sc, Ana com 60% da venda. Marli: 100 sc do Lucas, sem faturar, e 10 sc bonificadas.
  const l1 = await lanca({ produtorId: sabo, vendedores: [{ usuarioId: ana, participacao: 60 }], linhas: [{ tipo: 'venda', cultivar: 'FS695', sacas: 200, precoSc: 500 }] });
  assert.ok([200, 201].includes(l1.status), JSON.stringify(l1.corpo));
  await lanca({ produtorId: marli, linhas: [{ tipo: 'venda', cultivar: 'FS450', sacas: 100, precoSc: 400 }, { tipo: 'bonificacao', cultivar: 'FS450', sacas: 10 }] });
  const csv = 'Pedido SAP;Tipo de ordem;Emissor da ordem;Material;Híbrido;Qtd (sc);Faturado;NF;Data faturamento;Receita\n'
    + '4500001;ZOR;Jose Cesar Sabo;100200;FS695;200;160;9001;15/05/2026;80000\n';
  const imp = await fetch(`${base}/importacoes?tipo=vendas_oficial&safra=26%2F27&nome=v.csv`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'text/csv' }, body: csv }).then((r) => r.json());
  await req(`/importacoes/${imp.id}/aplicar`, { metodo: 'POST', token: t });
  await req(`/clientes/${sabo}/perfil`, { metodo: 'PATCH', token: t, corpo: { promotorId: ana } });
  await req(`/clientes/${marli}/perfil`, { metodo: 'PATCH', token: t, corpo: { promotorId: ana } });
});
after(async () => { await fechar(); await encerrar(); });

test('equipe: custo vazio é orçamento incompleto; só o gestor vê', async () => {
  const c = await req('/gestao/equipe', { metodo: 'POST', token: t, corpo: { nome: 'Ana', cargo: 'Promotora', usuarioId: ana, custos: [{ item: 'Salário', valor: 3000 }, { item: 'Veículo', valor: null }] } });
  assert.equal(c.status, 201, JSON.stringify(c.corpo));
  assert.equal(c.corpo.centroCusto, 'Franquia › Operação Comercial › Ana');
  assert.equal(c.corpo.custoAnual, 36000);
  assert.equal(c.corpo.incompleto, true);
  assert.equal((await req('/gestao/equipe', { token: tAna })).status, 403);
  assert.equal((await req('/gestao/equipe', { token: tOutra })).corpo.length, 0);
});

test('comissão: regra do colaborador antes da geral, gatilho faturamento, bonificação não gera', async () => {
  const eq = (await req('/gestao/equipe', { token: t })).corpo;
  await req('/gestao/comissao/regras', { metodo: 'POST', token: t, corpo: { safra: S, valorSc: 2 } });
  // Geral: faturamento. Sabo faturou 160 de 200; Ana tem 60% → 96 sc × 2.
  let c = (await req(`/gestao/comissao?safra=${Q}`, { token: t })).corpo;
  const a1 = c.porUsuario.find((u) => u.nome === 'Ana');
  assert.equal(a1.sacas, 96);
  assert.equal(a1.valor, 192);
  const lucas = c.porUsuario.find((u) => u.nome === 'Lucas');
  assert.equal(lucas.valor, 0);
  assert.ok(lucas.linhas.some((l) => l.motivo === 'bonificação não gera comissão'));
  assert.ok(lucas.linhas.some((l) => /não faturadas/.test(l.motivo ?? '')));
  // Regra própria da Ana, na venda fechada: 120 sc × 3.
  await req('/gestao/comissao/regras', { metodo: 'POST', token: t, corpo: { safra: S, colaboradorId: eq[0].id, valorSc: 3, gatilho: 'venda', produtos: ['fs695'] } });
  c = (await req(`/gestao/comissao?safra=${Q}`, { token: t })).corpo;
  assert.equal(c.porUsuario.find((u) => u.nome === 'Ana').valor, 360);
  assert.equal(c.total, 360);
  assert.equal((await req(`/gestao/comissao?safra=${Q}`, { token: tAna })).status, 403);
});

test('rentabilidade: custos, ponto de equilíbrio em sacas, cenários, sensibilidade e simulador', async () => {
  const r = await req(`/gestao/rentabilidade?safra=${Q}&volumeSc=400`, { token: t });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.equal(r.corpo.custos.equipe, 36000);
  assert.equal(r.corpo.custos.comissoes, 360);
  assert.deepEqual(r.corpo.orcamentoIncompleto, ['Ana']);
  assert.ok(r.corpo.receita.porSc > 0);
  assert.equal(r.corpo.pontoEquilibrioSc, Math.ceil(r.corpo.custos.total / r.corpo.receita.porSc));
  assert.ok(r.corpo.cenarios.length >= 2);
  assert.equal(r.corpo.sensibilidade.length, 5);
  assert.equal(r.corpo.simulacao.volumeSc, 400);
  assert.equal((await req(`/gestao/rentabilidade?safra=${Q}`, { token: tAna })).status, 403);
});

test('promotor: score pelos pesos, metas do gestor, lançamentos, e sem R$ para quem não vê valores', async () => {
  let p = (await req(`/promotor?safra=${Q}`, { token: tAna })).corpo;
  const vendas = p.indicadores.find((i) => i.indicador === 'vendas');
  assert.equal(vendas.realizado, 120);
  assert.equal(vendas.pontos, 7.2);           // 30 × 120/500
  assert.equal(p.influenciadasSc, 100);       // Marli: cliente dela, venda do Lucas
  assert.equal(p.indicadores.find((i) => i.indicador === 'carteira').realizado, 2);
  assert.ok(p.roi, 've_valores padrão: vê o próprio ROI');
  await req(`/promotor/usuarios/${ana}/valores`, { metodo: 'PATCH', token: t, corpo: { veValores: false } });
  p = (await req(`/promotor?safra=${Q}`, { token: tAna })).corpo;
  assert.equal(p.roi, null);
  assert.equal(p.mostraValores, false);
  assert.equal((await req(`/promotor?safra=${Q}&usuarioId=${ana}`, { token: t })).corpo.roi.contribuicao, 4800);
  // Evento incompleto não conta.
  await req('/promotor/lancamentos', { metodo: 'POST', token: tAna, corpo: { safra: S, indicador: 'eventos', quantidade: 2, descricao: 'Dia de campo' } });
  await req('/promotor/lancamentos', { metodo: 'POST', token: tAna, corpo: { safra: S, indicador: 'eventos', completo: false } });
  p = (await req(`/promotor?safra=${Q}`, { token: tAna })).corpo;
  const ev = p.indicadores.find((i) => i.indicador === 'eventos');
  assert.equal(ev.realizado, 2);
  assert.equal(ev.incompletos, 1);
  assert.equal((await req('/promotor/metas', { metodo: 'PUT', token: tAna, corpo: { safra: S, usuarioId: ana, indicador: 'vendas', alvo: 100 } })).status, 403);
  const m = await req('/promotor/metas', { metodo: 'PUT', token: t, corpo: { safra: S, usuarioId: ana, indicador: 'vendas', alvo: 100 } });
  assert.equal(m.corpo.indicadores.find((i) => i.indicador === 'vendas').pontos, 30);   // limitado ao peso
  const lucasId = (await req('/cadastro/usuarios', { token: t })).corpo.find((u) => u.nome === 'Lucas').id;
  assert.equal((await req(`/promotor?safra=${Q}&usuarioId=${lucasId}`, { token: tAna })).status, 403);
  const eq = (await req(`/promotor/equipe?safra=${Q}`, { token: t })).corpo;
  assert.equal(eq[0].nome, 'Ana');
});

test('mercado: declarado marcado, perdas pelo motivo, espaços em branco, evolução', async () => {
  await req(`/clientes/${sabo}/concorrentes`, { metodo: 'PUT', token: t, corpo: { safra: S, marca: 'Pioneer', participacao: 40 } });
  const n = (await req('/comercial/negocios', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, cultivar: 'FS575', volPotencial: 300, estagio: 'negociacao' } })).corpo;
  await req(`/comercial/negocios/${n.id}`, { metodo: 'PATCH', token: t, corpo: { estagio: 'perdido', motivo: 'Preço' } });
  const m = await req(`/mercado?safra=${Q}`, { token: t });
  assert.equal(m.status, 200, JSON.stringify(m.corpo));
  assert.equal(m.corpo.declarado[0].marca, 'Pioneer');
  assert.equal(m.corpo.declarado[0].fonte, 'declarado');
  assert.equal(m.corpo.perdas[0].motivo, 'Preço');
  assert.deepEqual(m.corpo.espacosEmBranco.map((b) => b.nome), ['Vilmar Pozzobon']);
  assert.equal(m.corpo.evolucao.length, 5);
  assert.equal(m.corpo.evolucao[4].vendidoSc, 300);
  assert.equal(m.corpo.evolucao[0].vendidoSc, null);
  assert.equal(m.corpo.penetracao.compraram, 2);
});
