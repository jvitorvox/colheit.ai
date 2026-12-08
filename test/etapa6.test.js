// Etapa 6 do CRM de franquia: GD, RNC e exportações (carteira, GD e Raio-X).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { lerZip, linhasNumeradas, escreverZip, xlsxSimples, conteudo, lerPlanilha } from '../api/src/modulos/importacao/xlsx.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';

const S = '26/27';
const Q = encodeURIComponent(S);
let req, base, fechar, t, tOutra, sabo, marli, kuhn;

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  const agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  const outra = await criarTenant('Outra', '33333333000133', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  await criarUsuario(outra, 'Rival', 'rival@outra.com', 'gestor');
  ({ req, base, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tOutra = await entrar(req, 'rival@outra.com');
  const cria = async (nome) => (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome } })).corpo.id;
  sabo = await cria('José Cesar Sabo');
  marli = await cria('Marli Feldhaus');
  kuhn = await cria('Dirceu Kuhn');
  const lanca = (produtorId, linhas) => req('/comercial/lancamentos', { metodo: 'POST', token: t, corpo: { safra: S, produtorId, linhas } });
  await lanca(sabo, [{ tipo: 'venda', cultivar: 'FS695', sacas: 60 }, { tipo: 'bonificacao', cultivar: 'FS695', sacas: 20 }]); // 80: pelo corte
  await lanca(marli, [{ tipo: 'venda', cultivar: 'FS450', sacas: 400 }]);                                                    // acima do corte
  await lanca(kuhn, [{ tipo: 'bonificacao', cultivar: 'FS575', sacas: 30, rnc: true }]);                                     // RNC: fora da GD
});
after(async () => { await fechar(); await encerrar(); });

test('classificação: pelo corte, pendente, RNC fora; decisão "não é GD" e área mudam a classe', async () => {
  let v = (await req(`/gd?safra=${Q}`, { token: t })).corpo;
  const de = (pid) => v.linhas.find((l) => l.produtorId === pid);
  assert.equal(de(sabo).classe, 'corte');
  assert.equal(de(sabo).total, 80);
  assert.equal(de(marli).classe, 'pendente');
  assert.equal(de(kuhn), undefined);
  assert.equal(v.totais.realizado, 80);
  await req('/gd/decisoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS695', decisao: 'nao_e_gd', motivo: 'venda comercial' } });
  const a = await req('/gd/areas', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: marli, cultivar: 'fs450', volumeSc: 400, areaHa: 20, fazenda: 'Boa Vista', campanha: 'Safra Cheia', status: 'confirmada' } });
  assert.equal(a.status, 201, JSON.stringify(a.corpo));
  v = (await req(`/gd?safra=${Q}`, { token: t })).corpo;
  assert.equal(de(sabo).classe, 'nao_e_gd');
  assert.equal(de(marli).classe, 'planejada');
  // Avaliação de campo empurra o status e a GD vira "confirmada em campo".
  const av = await req(`/gd/areas/${a.corpo.id}/avaliacoes`, { metodo: 'POST', token: t, corpo: { fase: 'colheita', produtividade: 72, testemunha: 65, nota: 4 } });
  assert.equal(av.corpo.status, 'avaliada');
  v = (await req(`/gd?safra=${Q}`, { token: t })).corpo;
  assert.equal(de(marli).classe, 'confirmada_campo');
  const ficha = (await req(`/gd/areas/${a.corpo.id}`, { token: t })).corpo;
  assert.equal(ficha.avaliacoes[0].ganho, 7);
  assert.ok(ficha.historico.some((h) => h.para === 'avaliada'));
  // Versão velha é conflito.
  assert.equal((await req(`/gd/areas/${a.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { versao: 1, objetivo: 'x' } })).status, 409);
  assert.equal((await req(`/gd/areas?safra=${Q}`, { token: tOutra })).corpo.length, 0);
});

test('corte por híbrido, matriz com volume digitado e radar', async () => {
  await req('/gd/decisoes', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS695', decisao: 'desfazer' } });
  await req('/gd/cortes', { metodo: 'PUT', token: t, corpo: { safra: S, cultivar: 'FS695', sacas: 50 } });
  let v = (await req(`/gd?safra=${Q}`, { token: t })).corpo;
  assert.equal(v.linhas.find((l) => l.produtorId === sabo).classe, 'pendente');
  await req('/gd/cortes', { metodo: 'PUT', token: t, corpo: { safra: S, cultivar: 'FS695', sacas: null } });
  const c = await req('/gd/matriz', { metodo: 'PUT', token: t, corpo: { safra: S, produtorId: kuhn, cultivar: 'FS695', volume: 120 } });
  assert.equal(c.status, 200, JSON.stringify(c.corpo));
  let m = (await req(`/gd/matriz?safra=${Q}`, { token: t })).corpo;
  const cel = m.celulas.find((x) => x.produtorId === kuhn && x.cultivar === 'FS695');
  assert.equal(cel.planejado, 120);
  assert.equal(cel.cor, 'planejada');
  await req('/gd/matriz', { metodo: 'PUT', token: t, corpo: { safra: S, produtorId: kuhn, cultivar: 'FS695', volume: 0 } });
  m = (await req(`/gd/matriz?safra=${Q}`, { token: t })).corpo;
  assert.ok(!m.celulas.some((x) => x.produtorId === kuhn && x.cultivar === 'FS695'));
  // Radar: P1 sem contato e sem área aparece com motivo.
  await req(`/clientes/${kuhn}/perfil`, { metodo: 'PATCH', token: t, corpo: { prioridadeFixa: 'P1' } });
  const r = (await req(`/gd/radar?safra=${Q}`, { token: t })).corpo;
  const k = r.sugestoes.find((x) => x.produtorId === kuhn);
  assert.ok(k, JSON.stringify(r));
  assert.match(k.motivo, /60 dias/);
  const p = (await req(`/gd/painel?safra=${Q}`, { token: t })).corpo;
  assert.ok(p.cartoes.p1p2SemGd.some((x) => x.produtorId === kuhn));
  assert.equal(p.planejado, 400);
});

test('RNC: contestação, resolução com bonificação RNC no livro, encerrada não reabre', async () => {
  const r = await req('/gd/rnc', { metodo: 'POST', token: t, corpo: { safra: S, produtorId: sabo, cultivar: 'FS695', lote: 'L123', ocorrido: 'falha de germinação em reboleiras', volumeSc: 15 } });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  assert.equal(r.corpo.codigo, 'RNC-001');
  assert.equal((await req(`/gd/rnc/${r.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { status: 'contestada' } })).status, 400);
  await req(`/gd/rnc/${r.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { status: 'contestada', contestacao: 'sintoma heterogêneo planta a planta' } });
  const ok = await req(`/gd/rnc/${r.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { status: 'resolvida', solucao: 'bonificacao' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.corpo));
  assert.ok(ok.corpo.movimentacao);
  const movs = (await req(`/comercial/movimentacoes?safra=${Q}&produtorId=${sabo}`, { token: t })).corpo;
  const b = movs.find((x) => x.id === ok.corpo.movimentacaoId);
  assert.equal(b.tipo, 'bonificacao');
  assert.equal(b.motivoBonif, 'RNC');
  assert.equal(b.sacas, 15);
  // A bonificação RNC não entra na GD.
  const v = (await req(`/gd?safra=${Q}`, { token: t })).corpo;
  assert.equal(v.linhas.find((l) => l.produtorId === sabo).total, 80);
  assert.equal((await req(`/gd/rnc/${r.corpo.id}`, { metodo: 'PATCH', token: t, corpo: { status: 'aberta' } })).status, 409);
});

const baixar = (caminho) => fetch(base + caminho, { headers: { authorization: `Bearer ${t}` } }).then(async (r) => ({ status: r.status, buf: Buffer.from(await r.arrayBuffer()), cab: r.headers }));

test('exportações: carteira e planilha de GD (realizado e planejamento separados), com histórico', async () => {
  const c = await baixar(`/exportacoes/carteira.xlsx?safra=${Q}`);
  assert.equal(c.status, 200);
  const lc = lerPlanilha(c.buf);
  assert.equal(lc[0][0], 'Cliente');
  const p = lerPlanilha((await baixar(`/exportacoes/gd.xlsx?safra=${Q}&natureza=planejamento`)).buf);
  assert.ok(p.slice(1).every((l) => l[1] === 'Planejamento'));
  const rz = lerPlanilha((await baixar(`/exportacoes/gd.xlsx?safra=${Q}&natureza=realizado`)).buf);
  const sab = rz.filter((l) => l[2] === 'José Cesar Sabo');
  assert.deepEqual(sab.map((l) => [l[6], l[10]]), [[60, 'comercial'], [20, 'bonificada']]);
  const h = (await req('/exportacoes', { token: t })).corpo;
  assert.equal(h.length, 3);
});

test('Raio-X: só as linhas da franquia mudam, fórmula fica, vazio mantém o modelo, cliente novo vai para o fim', async () => {
  // Modelo: aba Base com três franqueados; a nossa é "LUCAS LODO". AI é fórmula.
  const linhas = [['Franquia', 'Cliente'], ['LUCAS LODO', 'JOSE CESAR SABO'], ['OUTRO FRANQUEADO', 'José Cesar Sabo'], ['LUCAS LODO', 'Cliente Sem CRM']];
  let modelo = xlsxSimples('Base', linhas);
  const ent = lerZip(modelo);
  const sheet = conteudo(ent.get('xl/worksheets/sheet1.xml')).toString('utf8')
    .replace('<row r="2">', '<row r="2"><c r="AI2"><f>SUM(AJ2:AK2)</f><v>0</v></c>'.replace('<row r="2">', '<row r="2">'))
    .replace(/<row r="2">(<c r="AI2">.*?<\/c>)(.*?)<\/row>/, '<row r="2">$2$1<c r="AJ2"><v>999</v></c></row>')
    .replace('<row r="4">', '<row r="4">');
  modelo = escreverZip(ent, new Map([['xl/worksheets/sheet1.xml', Buffer.from(sheet)]]));
  const sobe = await fetch(`${base}/exportacoes/raio-x/modelo?valorFranquia=LUCAS%20LODO&nome=modelo.xlsx`, { method: 'PUT', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/octet-stream' }, body: modelo })
    .then(async (r) => ({ status: r.status, corpo: await r.json() }));
  assert.equal(sobe.status, 200, JSON.stringify(sobe.corpo));
  assert.equal(sobe.corpo.linhasDaFranquia, 2);
  const r = await baixar(`/exportacoes/raio-x.xlsx?safra=${Q}`);
  assert.equal(r.status, 200);
  if (process.env.DUMP) (await import('node:fs')).writeFileSync(process.env.DUMP, r.buf);
  const resumo = JSON.parse(decodeURIComponent(r.cab.get('x-resumo')));
  assert.equal(resumo.vinculadas, 1);
  assert.equal(resumo.linhasDoModeloSemCliente, 1);
  const { linhas: out } = linhasNumeradas(lerZip(r.buf), 'Base');
  const l2 = out.find((l) => l.numero === 2).celulas;
  assert.equal(l2.AK.valor, 60);          // venda fechada do Sabo
  assert.equal(l2.AI.formula, true);      // fórmula preservada
  assert.equal(l2.AN.valor, 80);          // GD realizado (venda + bonificação, sem RNC)
  const l3 = out.find((l) => l.numero === 3).celulas;
  assert.equal(l3.AK, undefined);         // outro franqueado intacto
  const l4 = out.find((l) => l.numero === 4).celulas;
  assert.equal(l4.AK, undefined);         // sem cliente no CRM: mantém o modelo
  const fim = out.filter((l) => l.numero > 4).map((l) => l.celulas.B.valor);
  assert.ok(fim.includes('Marli Feldhaus'));
  // O workbook pede recálculo ao abrir.
  assert.match(conteudo(lerZip(r.buf).get('xl/workbook.xml')).toString('utf8'), /fullCalcOnLoad="1"/);
});
