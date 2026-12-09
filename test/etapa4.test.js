// Etapa 4 do CRM de franquia: contraprestação por componente, caixa e despesas.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { diaDePagamento } from '../api/src/modulos/financeiro/service.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
let req, base, fechar, t, tAna, tOutra, sabo, marli;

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
  const lanca = (corpo) => req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, ...corpo } });
  await lanca({ produtorId: sabo, linhas: [{ tipo: 'venda', cultivar: 'FS695', sacas: 200, precoSc: 500 }] });
  // Marli: 100 sc com preço e sem pedido; 50 sc de estoque próprio (não conta de novo).
  await lanca({ produtorId: marli, linhas: [{ tipo: 'venda', cultivar: 'FS450', sacas: 100, precoSc: 400 }] });
  await lanca({ produtorId: marli, origemVolume: 'estoque_proprio', linhas: [{ tipo: 'venda', cultivar: 'FS575', sacas: 50, precoSc: 400 }] });
  // Relatório oficial: Sabo, 200 sc; 120 faturadas em maio (dentro da janela), 40 em janeiro do ano seguinte (fora).
  const csv = 'Pedido SAP;Tipo de ordem;Emissor da ordem;Material;Híbrido;Qtd (sc);Faturado;NF;Data faturamento;Receita\n'
    + '4500001;ZOR;Jose Cesar Sabo;100200;FS695;200;120;9001;15/05/2026;60000\n'
    + '4500001;ZOR;Jose Cesar Sabo;100200;FS695;200;40;9003;10/01/2027;20000\n'
    + '4500002;ZFD;Jose Cesar Sabo;100200;FS695;10;10;9002;15/05/2026;0\n';
  const imp = await fetch(`${base}/importacoes?tipo=vendas_oficial&safra=26%2F27&nome=v.csv`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'text/csv' }, body: csv }).then((r) => r.json());
  await req(`/importacoes/${imp.id}/aplicar`, { metodo: 'POST', token: t });
});
after(async () => { await fechar(); await encerrar(); });

const contra = () => req(`/financeiro/contraprestacao?safra=${encodeURIComponent(S)}`, { token: t });

test('dia de pagamento: 5º dia útil do mês seguinte à NF', () => {
  assert.equal(diaDePagamento('2026-05-15'), '2026-06-05'); // junho/26 começa numa segunda
  assert.equal(diaDePagamento('2026-07-31'), '2026-08-07'); // agosto/26 começa num sábado
});

test('cada linha usa o % que cumpre: dentro da janela 8%, fora 7,5%; bonificação e estoque próprio ficam fora', async () => {
  const r = await contra();
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  const c = r.corpo;
  const fat = c.linhas.filter((l) => l.fonte === 'faturado');
  assert.equal(fat.length, 2); // a ZFD não entra
  const maio = fat.find((l) => l.nf === '9001');
  const jan = fat.find((l) => l.nf === '9003');
  assert.equal(maio.pctConfirmado, 8);
  assert.equal(maio.confirmado, 4800);
  assert.equal(jan.pctConfirmado, 7.5);
  assert.equal(jan.confirmado, 1500);
  assert.equal(c.totais.confirmado, 6300);
  // A faturar: 40 sc do pedido, preço pela receita do item (80000/200).
  const af = c.linhas.find((l) => l.fonte === 'a_faturar');
  assert.equal(af.sacas, 40);
  assert.equal(af.valor, 16000);
  // Sem pedido: só a venda nova da Marli (100 sc × 400); o estoque próprio não.
  const sp = c.linhas.filter((l) => l.fonte === 'sem_pedido');
  assert.deepEqual(sp.map((l) => [l.cultivar, l.sacas, l.valor]), [['FS450', 100, 40000]]);
  // Meta não definida: os componentes de meta são potencial, não projeção.
  assert.equal(c.componentes.find((x) => x.codigo === 'meta100').nota, 'meta da safra não definida');
  assert.ok(c.totais.potencial > 0);
});

test('meta atingida entra no projetado; teto de 10,5% segura a soma; safra fechada confirma', async () => {
  await req('/comercial/regras/meta_sc', { metodo: 'PUT', token: t, corpo: { safra: S, valor: 300 } }); // vendido 350 (todas as origens) de 300
  let c = (await contra()).corpo;
  assert.ok(c.meta.atingimento >= 100);
  assert.equal(c.componentes.find((x) => x.codigo === 'meta100').estado, 'a_confirmar');
  const maio = c.linhas.find((l) => l.nf === '9001');
  assert.equal(maio.pctConfirmado, 8); // meta ainda não confirma antes do fechamento
  assert.ok(maio.pct <= 10.5);
  // Componente manual confirmado + fechamento: chega no teto.
  await req('/financeiro/contraprestacao/componentes/plano_safra', { metodo: 'PUT', token: t, corpo: { safra: S, atingido: true } });
  await req('/comercial/regras/meta_sc', { metodo: 'PUT', token: t, corpo: { safra: S, valor: 250 } });
  await req('/comercial/regras/safra_fechada', { metodo: 'PUT', token: t, corpo: { safra: S, valor: true } });
  c = (await contra()).corpo;
  const m2 = c.linhas.find((l) => l.nf === '9001');
  assert.equal(m2.pctConfirmado, 10.5); // 7,5 + 0,5 + 3×0,5 + 0,5 + 0,5 = 11 → teto
  // Consultor não mexe no motor.
  assert.equal((await req('/financeiro/contraprestacao/componentes/base', { metodo: 'PUT', token: tAna, corpo: { safra: S, pct: 9 } })).status, 403);
  await req('/comercial/regras/safra_fechada', { metodo: 'PUT', token: t, corpo: { safra: S, valor: false } });
});

test('sem preço não vira zero: fica de fora e é contado', async () => {
  await req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, linhas: [{ tipo: 'venda', cultivar: 'FS999', sacas: 30 }] } });
  const c = (await contra()).corpo;
  const l = c.linhas.find((x) => x.cultivar === 'FS999');
  assert.equal(l.valor, null);
  assert.equal(l.projetado, null);
  assert.equal(c.totais.semPreco.sacas, 30);
});

test('caixa: a receber no dia de pagamento, recebido confere, despesa recorrente e a confirmar', async () => {
  let cx = (await req('/financeiro/caixa?de=2026-01-01&ate=2027-03-31', { token: t })).corpo;
  const jun = cx.aReceber.find((a) => a.data === '2026-06-05');
  assert.ok(jun, JSON.stringify(cx.aReceber));
  assert.equal(jun.valor, 4800); // só o que paga no fluxo (base + janela)
  assert.equal(jun.status, 'atrasado');
  const rec = await req('/financeiro/recebimentos', { metodo: 'POST', token: t, corpo: { data: '2026-06-05', valor: 4800, descricao: 'Contraprestação NF 9001', safra: S, nf: '9001' } });
  assert.equal(rec.status, 201, JSON.stringify(rec.corpo));
  const d1 = await req('/financeiro/despesas', { metodo: 'POST', token: t, corpo: { data: '2026-01-10', descricao: 'Aluguel', categoria: 'Estrutura', valor: 1000, recorrencia: 'mensal', recorrenteAte: '2026-06-30' } });
  assert.equal(d1.status, 201, JSON.stringify(d1.corpo));
  await req('/financeiro/despesas', { metodo: 'POST', token: t, corpo: { data: '2026-03-01', descricao: 'Evento de campo', categoria: 'Marketing' } });
  assert.equal((await req('/financeiro/despesas', { metodo: 'POST', token: tAna, corpo: { data: '2026-03-01', descricao: 'x', categoria: 'y' } })).status, 403);
  cx = (await req('/financeiro/caixa?de=2026-01-01&ate=2026-12-31', { token: t })).corpo;
  assert.equal(cx.aReceber.find((a) => a.data === '2026-06-05').status, 'recebido');
  assert.equal(cx.despesas.filter((d) => d.descricao === 'Aluguel').length, 6);
  assert.equal(cx.totais.despesas, 6000);
  assert.equal(cx.totais.despesasAConfirmar, 1);
  assert.equal(cx.totais.recebido, 4800);
  assert.equal(cx.meses.length, 12);
  // Cancelar exige motivo e tira do caixa.
  assert.equal((await req(`/financeiro/despesas/${d1.corpo.id}/cancelar`, { metodo: 'POST', token: t, corpo: {} })).status, 400);
  await req(`/financeiro/despesas/${d1.corpo.id}/cancelar`, { metodo: 'POST', token: t, corpo: { motivo: 'lançada errado' } });
  cx = (await req('/financeiro/caixa?de=2026-01-01&ate=2026-12-31', { token: t })).corpo;
  assert.equal(cx.totais.despesas, 0);
  // Outra empresa não vê nada.
  const o = (await req('/financeiro/caixa?de=2026-01-01&ate=2026-12-31', { token: tOutra })).corpo;
  assert.equal(o.recebimentos.length, 0);
  assert.equal(o.aReceber.length, 0);
});

test('importação de despesas: prévia, aplicar e desfazer', async () => {
  const csv = 'Data;Descrição;Categoria;Valor;Recorrência\n05/02/2026;Combustível;Veículos;850,50;\n01/02/2026;Internet;Estrutura;199,90;mensal\n;sem data;X;10;\n';
  const r = await fetch(`${base}/importacoes?tipo=despesas&nome=d.csv`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'text/csv' }, body: csv }).then(async (x) => ({ status: x.status, corpo: await x.json() }));
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  const a = await req(`/importacoes/${r.corpo.id}/aplicar`, { metodo: 'POST', token: t });
  assert.equal(a.corpo.aplicado.despesas, 2);
  let cx = (await req('/financeiro/caixa?de=2026-02-01&ate=2026-02-28', { token: t })).corpo;
  assert.equal(cx.totais.despesas, 1050.4);
  await req(`/importacoes/${r.corpo.id}/desfazer`, { metodo: 'POST', token: t });
  cx = (await req('/financeiro/caixa?de=2026-02-01&ate=2026-02-28', { token: t })).corpo;
  assert.equal(cx.totais.despesas, 0);
});
