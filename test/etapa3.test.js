// Etapa 3 do CRM de franquia: relatório oficial, faturamento, crédito, NF e a
// central de importação com prévia, conciliação, aplicar e desfazer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { xlsxSimples, lerPlanilha } from '../api/src/modulos/importacao/xlsx.js';
import { lerXmlNfe, modalidade } from '../api/src/modulos/oficial/service.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
let req, base, fechar, t, tAna, tOutra, sabo, marli, kuhn, tentos;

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
  const cria = async (nome, documentos) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome, documentos } })).corpo.id;
  sabo = await cria('José Cesar Sabo', [{ tipo: 'cpf', valor: '52998224725' }]);
  marli = await cria('Marli Feldhaus');
  kuhn = await cria('Dirceu Kuhn');
  tentos = (await req('/comercial/parceiros', { metodo: 'POST', token: t, corpo: { tipo: 'canal', nome: '3 Tentos' } })).corpo.id;
  // Venda da Marli no 3 Tentos: é por ela que o pedido do canal acha o cliente.
  await req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, canalId: tentos, linhas: [{ tipo: 'venda', cultivar: 'FS695', sacas: 120 }] } });
});
after(async () => { await fechar(); await encerrar(); });

const subir = (corpo, q, token = t, tipo = 'application/octet-stream') =>
  fetch(`${base}/importacoes?${new URLSearchParams(q)}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': tipo }, body: corpo })
    .then(async (r) => ({ status: r.status, corpo: await r.json() }));

const RELATORIO = [
  ['Relatório de vendas Forseed', null, null],
  [],
  ['Pedido SAP', 'Tipo de ordem', 'Emissor da ordem', 'Material', 'Híbrido', 'Qtd (sc)', 'Faturado', 'NF', 'Data faturamento', 'Receita'],
  ['4500001', 'ZOR', 'Jose Cesar Sabo', '100200', 'FS695', 200, 150, '9001', 46000, 75000],
  ['4500001', 'ZOR', 'Jose Cesar Sabo', '100300', 'FS450', 80, null, null, null, null],
  ['4500002', 'ZOR', '3 TENTOS COMERCIO', '100200', 'FS695', 120, 0, null, null, null],
  ['4500003', 'ZFD', 'Cliente Desconhecido Ltda', '100200', 'FS695', 10, 10, '9002', '15/12/2026', 0],
  ['', '', 'linha sem pedido', '', '', 5],
];

test('xlsx simples volta igual na leitura, e a NF-e é lida do XML', () => {
  const buf = xlsxSimples('Vendas', [['a', 'b'], ['x', 1.5], [null, 'y']]);
  const l = lerPlanilha(buf);
  assert.deepEqual(l[0], ['a', 'b']);
  assert.equal(l[1][1], 1.5);
  assert.equal(modalidade('zfd'), 'bonificacao');
  const nf = lerXmlNfe(`<?xml version="1.0"?><nfeProc><NFe><infNFe Id="NFe${'1'.repeat(44)}"><ide><serie>1</serie><nNF>777</nNF><dhEmi>2026-12-01T10:00:00-03:00</dhEmi></ide>
    <emit><xNome>Forseed S.A.</xNome></emit><dest><CPF>52998224725</CPF><xNome>JOSE C SABO</xNome></dest>
    <det nItem="1"><prod><cProd>100200</cProd><xProd>FS695 &amp; TSI</xProd><uCom>SC</uCom><qCom>150.0000</qCom><vProd>75000.00</vProd></prod></det>
    <total><ICMSTot><vNF>75000.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`);
  assert.equal(nf.chave, '1'.repeat(44));
  assert.equal(nf.numero, '777');
  assert.equal(nf.emitidaEm, '2026-12-01');
  assert.equal(nf.itens[0].descricao, 'FS695 & TSI');
  assert.equal(nf.valor, 75000);
});

let impId;
test('prévia do relatório oficial: casa nome, canal e marca conflito sem gravar nada', async () => {
  const r = await subir(xlsxSimples('Vendas', RELATORIO), { tipo: 'vendas_oficial', safra: S, nome: 'vendas.xlsx' });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  impId = r.corpo.id;
  assert.equal(r.corpo.estado, 'previa');
  const d = (await req(`/importacoes/${impId}`, { token: t })).corpo;
  const por = (n) => d.linhas.find((l) => l.numero === n);
  assert.equal(por(4).produtorId, sabo);           // nome sem acento casa
  assert.equal(por(4).acao, 'criar');
  assert.equal(por(6).produtorId, marli);          // canal → só a Marli comprou FS695 lá
  assert.equal(por(6).canalId, tentos);
  assert.equal(por(7).acao, 'conflito');           // ninguém parecido
  assert.equal(por(8).acao, 'ignorar');
  assert.equal((await req(`/oficial/pedidos?safra=${S}`, { token: t })).corpo.length, 0);
  // Consultor não importa; outra empresa não enxerga.
  assert.equal((await subir(xlsxSimples('V', RELATORIO), { tipo: 'vendas_oficial', safra: S }, tAna)).status, 403);
  assert.equal((await req(`/importacoes/${impId}`, { token: tOutra })).status, 404);
});

test('aplicar grava pedido, item e faturamento; o oficial prevalece na carteira', async () => {
  const antes = (await req(`/comercial/carteira?safra=${S}`, { token: t })).corpo;
  const marliAntes = antes.clientes.find((c) => c.produtorId === marli);
  assert.equal(marliAntes.pedido, 0);
  const a = await req(`/importacoes/${impId}/aplicar`, { metodo: 'POST', token: t });
  assert.equal(a.status, 200, JSON.stringify(a.corpo));
  assert.equal(a.corpo.aplicado.pedidos, 3);
  assert.equal(a.corpo.conflitosPendentes, 1);
  const ps = (await req(`/oficial/pedidos?safra=${S}`, { token: t })).corpo;
  const p1 = ps.find((p) => p.numeroSap === '4500001');
  assert.equal(p1.sacas, 280);
  assert.equal(p1.faturado, 150);
  const cart = (await req(`/comercial/carteira?safra=${S}`, { token: t })).corpo;
  const l = cart.clientes.find((c) => c.produtorId === marli).produtos.find((x) => x.cultivar === 'FS695');
  assert.equal(l.pedido, 120);
  assert.equal(l.fontePedido, 'oficial');
  const fat = (await req(`/oficial/faturamento?safra=${S}`, { token: t })).corpo;
  assert.equal(fat.totais.venda, 150);
  assert.equal(fat.totais.bonificacao, 10);
  // Aplicar de novo é conflito.
  assert.equal((await req(`/importacoes/${impId}/aplicar`, { metodo: 'POST', token: t })).status, 409);
});

test('pedido oficial sem cliente aparece nos ajustes e se concilia', async () => {
  const aj = (await req(`/comercial/ajustes?safra=${S}`, { token: t })).corpo;
  const item = aj.itens.find((i) => i.regra === 'pedido_oficial_sem_cliente');
  assert.ok(item, JSON.stringify(aj.itens.map((i) => i.regra)));
  const c = await req(`/oficial/pedidos/${item.pedidoCiaId}/conciliar`, { metodo: 'POST', token: t, corpo: { produtorId: kuhn } });
  assert.equal(c.status, 200);
  assert.equal(c.corpo.vinculoOrigem, 'manual');
  const aj2 = (await req(`/comercial/ajustes?safra=${S}`, { token: t })).corpo;
  assert.ok(!aj2.itens.some((i) => i.regra === 'pedido_oficial_sem_cliente'));
});

test('reimportar atualiza pelo número SAP, guarda versão, e desfazer volta ao antes', async () => {
  const novo = RELATORIO.map((l) => [...l]);
  novo[3][6] = 200; // faturou o resto
  novo[3][7] = '9001';
  const r = await subir(xlsxSimples('Vendas', novo.slice(0, 4)), { tipo: 'vendas_oficial', safra: S, nome: 'vendas-2.xlsx' });
  const d = (await req(`/importacoes/${r.corpo.id}`, { token: t })).corpo;
  assert.equal(d.linhas[0].acao, 'atualizar');
  await req(`/importacoes/${r.corpo.id}/aplicar`, { metodo: 'POST', token: t });
  let p1 = (await req(`/oficial/pedidos?safra=${S}`, { token: t })).corpo.find((p) => p.numeroSap === '4500001');
  assert.equal(p1.faturado, 200);
  const det = (await req(`/oficial/pedidos/${p1.id}`, { token: t })).corpo;
  assert.equal(det.versoes.length, 2);
  // A primeira não se desfaz antes da segunda.
  assert.equal((await req(`/importacoes/${impId}/desfazer`, { metodo: 'POST', token: t })).status, 409);
  const u = await req(`/importacoes/${r.corpo.id}/desfazer`, { metodo: 'POST', token: t });
  assert.equal(u.status, 200, JSON.stringify(u.corpo));
  p1 = (await req(`/oficial/pedidos?safra=${S}`, { token: t })).corpo.find((p) => p.numeroSap === '4500001');
  assert.equal(p1.faturado, 150);
  assert.equal((await req(`/oficial/pedidos/${p1.id}`, { token: t })).corpo.versoes.length, 1);
  // Agora a primeira sai inteira.
  assert.equal((await req(`/importacoes/${impId}/desfazer`, { metodo: 'POST', token: t })).status, 200);
  assert.equal((await req(`/oficial/pedidos?safra=${S}`, { token: t })).corpo.length, 0);
});

test('conciliação na prévia resolve o mesmo comprador de uma vez', async () => {
  const linhas = [RELATORIO[2], ['4500010', 'ZOR', 'Kuhn Agro', '100200', 'FS695', 30, 0], ['4500011', 'ZOR', 'Kuhn Agro', '100200', 'FS695', 20, 0]];
  const csv = linhas.map((l) => l.map((v) => v ?? '').join(';')).join('\n');
  const r = await subir(Buffer.from(csv), { tipo: 'vendas_oficial', safra: S, nome: 'kuhn.csv' }, t, 'text/csv');
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  const d = (await req(`/importacoes/${r.corpo.id}`, { token: t })).corpo;
  assert.equal(d.linhas.filter((l) => l.acao === 'conflito').length, 2);
  const res = await req(`/importacoes/${r.corpo.id}/linhas/${d.linhas[0].numero}`, { metodo: 'PUT', token: t, corpo: { produtorId: kuhn } });
  assert.equal(res.status, 200, JSON.stringify(res.corpo));
  assert.equal(res.corpo.resolvidasJunto, 1);
  assert.equal(res.corpo.porAcao.conflito, undefined);
  const a = await req(`/importacoes/${r.corpo.id}/aplicar`, { metodo: 'POST', token: t });
  assert.equal(a.corpo.conflitosPendentes, 0);
});

test('crédito: funil, travados, garantia obrigatória para aprovar e o ajuste de crédito sem pedido', async () => {
  const sem = await req(`/oficial/credito/${sabo}`, { metodo: 'PATCH', token: t, corpo: { safra: S, etapa: 'aprovado' } });
  assert.equal(sem.status, 400);
  assert.equal(sem.corpo.campo, 'garantia');
  const ok = await req(`/oficial/credito/${sabo}`, { metodo: 'PATCH', token: t, corpo: { safra: S, etapa: 'aprovado', garantia: 'CPR', limite: 500000 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
  assert.equal(ok.corpo.historico.length, 1);
  await req(`/oficial/credito/${marli}`, { metodo: 'PATCH', token: t, corpo: { safra: S, etapa: 'analise' } });
  const f = (await req(`/oficial/credito?safra=${S}`, { token: t })).corpo;
  assert.equal(f.etapas.find((e) => e.etapa === 'aprovado').clientes, 1);
  assert.ok(f.travados.lista.some((l) => l.produtorId === marli));
  assert.ok(!f.travados.lista.some((l) => l.produtorId === sabo));
  // Sabo tem crédito aprovado e, depois do desfazer, nenhum pedido.
  const aj = (await req(`/comercial/ajustes?safra=${S}`, { token: t })).corpo;
  assert.ok(aj.itens.some((i) => i.regra === 'credito_sem_pedido' && i.produtorId === sabo));
  assert.equal((await req(`/oficial/credito/${sabo}`, { metodo: 'PATCH', token: t, corpo: { safra: S, etapa: 'recusado' } })).status, 400);
});

test('NF: XML reconhece o cliente pelo CPF; foto pede o XML; chave repetida é recusada', async () => {
  const xml = `<?xml version="1.0"?><nfeProc><NFe><infNFe Id="NFe${'3'.repeat(44)}"><ide><serie>1</serie><nNF>888</nNF><dhEmi>2026-12-02T10:00:00-03:00</dhEmi></ide>
    <emit><xNome>Forseed</xNome></emit><dest><CPF>52998224725</CPF><xNome>JOSE SABO</xNome></dest>
    <det nItem="1"><prod><cProd>1</cProd><xProd>FS695</xProd><uCom>SC</uCom><qCom>10</qCom><vProd>5000</vProd></prod></det>
    <total><ICMSTot><vNF>5000.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
  const envia = (corpo, tipo) => fetch(`${base}/oficial/notas/arquivo`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': tipo }, body: corpo })
    .then(async (r) => ({ status: r.status, corpo: await r.json() }));
  const r = await envia(xml, 'application/xml');
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  assert.equal(r.corpo.produtorId, sabo);
  assert.equal(r.corpo.clienteReconhecido, true);
  assert.equal((await envia(xml, 'application/xml')).status, 400);
  const foto = await envia(Buffer.from([0xff, 0xd8, 0xff, 0x00]), 'image/jpeg');
  assert.equal(foto.status, 400);
  assert.match(foto.corpo.erro, /IA/);
  const m = await req('/oficial/notas', { metodo: 'POST', token: t, corpo: { numero: '12', valor: 100, produtorId: marli } });
  assert.equal(m.status, 201);
  assert.equal((await req(`/oficial/notas?produtorId=${sabo}`, { token: t })).corpo.length, 1);
});

test('importação de clientes: casa por CPF, cria o novo, grava área e desfaz', async () => {
  const csv = 'Nome;CPF/CNPJ;Apelido;Área (ha)\nJose Cesar Sabo;529.982.247-25;Zé Sabo;1200\nFulano Novo da Silva;;Fazenda Boa Vista;300\n';
  const r = await subir(Buffer.from(csv), { tipo: 'clientes', safra: S, nome: 'clientes.csv' }, t, 'text/csv');
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  const d = (await req(`/importacoes/${r.corpo.id}`, { token: t })).corpo;
  assert.equal(d.linhas[0].produtorId, sabo);
  assert.equal(d.linhas[1].acao, 'criar');
  const a = await req(`/importacoes/${r.corpo.id}/aplicar`, { metodo: 'POST', token: t });
  assert.deepEqual(a.corpo.aplicado, { criados: 1, areas: 2, apelidos: 2 });
  const busca = (await req('/clientes/busca?q=boa%20vista', { token: t })).corpo;
  assert.ok(JSON.stringify(busca).includes('Fulano'));
  await req(`/importacoes/${r.corpo.id}/desfazer`, { metodo: 'POST', token: t });
  const lista = (await req('/cadastro/produtores', { token: t })).corpo;
  assert.ok(!lista.some((p) => p.nome === 'Fulano Novo da Silva'));
});
