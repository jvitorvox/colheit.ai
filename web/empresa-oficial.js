// Telas do grupo Oficial: pedidos da companhia (com faturamento e NF), crédito
// e a central de importação. Usa os apoios de empresa-crm.js e empresa.js.

/** Um quadro só de leitura no mesmo <dialog> das janelas. */
function quadro(titulo, ...filhos) {
  const d = $('#janela');
  d.replaceChildren();
  d.classList.add('larga');
  const fim = el('div', 'fim');
  const fechar = el('button', 'botao pequeno', 'Fechar');
  fechar.onclick = () => d.close();
  fim.append(fechar);
  d.append(el('h3', null, titulo), ...filhos, fim);
  d.addEventListener('close', () => d.classList.remove('larga'), { once: true });
  d.showModal();
}

/** Envia arquivo cru com a sessão (api() só manda JSON). */
async function enviarArquivo(caminho, arquivo) {
  const resp = await fetch(caminho, {
    method: 'POST',
    headers: { authorization: `Bearer ${estado.token}`, 'content-type': arquivo.type || 'application/octet-stream' },
    body: arquivo,
  });
  const dados = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(dados?.erro ?? `erro ${resp.status}`);
  return dados;
}

function escolherArquivo(aceita, aoEscolher) {
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = aceita;
  i.onchange = async () => { if (i.files[0]) { try { await aoEscolher(i.files[0]); } catch (e) { alerta(e.message); } } };
  i.click();
}

async function conciliarPedido(p) {
  const produtores = await api('/cadastro/produtores');
  janela(`Pedido ${p.numeroSap}: de quem é?`, [
    { nome: 'produtorId', rotulo: `Cliente${p.comprador ? ` (comprador no relatório: ${p.comprador})` : ''}`, opcoes: produtores.map((x) => [x.id, x.nome]) },
  ], (v) => api(`/oficial/pedidos/${p.id}/conciliar`, { metodo: 'POST', corpo: v }), 'Conciliar');
}

async function detalhePedidoCia(id) {
  const p = await api(`/oficial/pedidos/${id}`);
  quadro(`Pedido ${p.numeroSap} · ${p.produtor ?? 'sem cliente'}`,
    el('p', 'sub', [p.canal ? `canal ${p.canal}` : 'direto', p.tipoOrdem, p.status, p.dataPedido ? `de ${dia(p.dataPedido)}` : ''].filter(Boolean).join(' · ')),
    tabela(['Material', 'Híbrido', 'Sacas', 'Faturado', 'Receita'], p.itens.map((i) => [i.material, i.hibrido ?? '—', num(i.sacas), num(i.faturadoSc), i.receita === null ? '—' : brl(i.receita)])),
    el('h4', null, 'Faturamento'),
    p.faturamento.length ? tabela(['NF', 'Data', 'Material', 'Modalidade', 'Sacas', 'Receita'], p.faturamento.map((f) => [f.nf ?? '—', f.dataFaturamento ? dia(f.dataFaturamento) : '—', f.hibrido ?? f.material, f.modalidade ?? '—', num(f.sacas), f.receita === null ? '—' : brl(f.receita)])) : vazio('Nada faturado ainda.'),
    el('h4', null, 'Versões (cada arquivo que trouxe o pedido)'),
    tabela(['Quando', 'Arquivo', 'Linhas'], p.versoes.map((v) => [dia(v.em), v.arquivo ?? '—', String(v.dado?.length ?? 0)])));
}

TELAS_CRM.oficial = async function telaOficial(main) {
  const { caixa, atual } = abas('oficial', [['pedidos', 'Pedidos'], ['faturamento', 'Faturamento'], ['notas', 'Notas fiscais']]);
  const importar = botao('Importar relatório', () => { estado.aba = 'importacao'; desenhar(); }, 'botao vazado');
  main.append(cabecalho('Pedidos da companhia', `safra ${safraAtual()} · o que o relatório oficial diz; ele prevalece sobre o lançado à mão`, ehGestor() ? [importar] : []), caixa);

  if (atual === 'pedidos') {
    const ps = await api(`/oficial/pedidos?${qSafra()}`);
    if (!ps.length) { main.append(vazio('Nenhum pedido oficial nesta safra. Importe o relatório de vendas da companhia.')); return; }
    const sem = ps.filter((p) => !p.produtorId).length;
    if (sem) main.append(el('p', 'aviso', `${sem} pedido(s) sem cliente: diga de quem é cada um para que entrem na Gestão de carteira.`));
    main.append(tabela(['Pedido SAP', 'Cliente', 'Canal', 'Tipo', 'Sacas', 'Faturado', 'A faturar', 'Status', ''], ps.map((p) => [
      p.numeroSap, p.produtor ?? selo('sem cliente', 'ruim'), p.canal ?? '—', p.tipoOrdem ?? '—', num(p.sacas), num(p.faturado), num(p.aFaturar),
      p.status ?? '—', p.produtorId ? '' : botao('Conciliar', (ev) => { ev.stopPropagation(); conciliarPedido(p); }, 'botao vazado pequeno'),
    ]), (i) => detalhePedidoCia(ps[i].id)));
    return;
  }
  if (atual === 'faturamento') {
    const f = await api(`/oficial/faturamento?${qSafra()}`);
    main.append(el('div', 'numeros', ''));
    main.lastChild.append(numeroCartao('Faturado', `${num(f.totais.sacas)} sc`), numeroCartao('Venda (ZOR)', `${num(f.totais.venda)} sc`),
      numeroCartao('Bonificação (ZFD)', `${num(f.totais.bonificacao)} sc`), numeroCartao('Receita', brl(f.totais.receita)));
    if (!f.linhas.length) { main.append(vazio('Nenhuma linha de faturamento.')); return; }
    main.append(tabela(['Data', 'NF', 'Pedido', 'Cliente', 'Produto', 'Modalidade', 'Sacas', 'Receita', 'R$/sc'], f.linhas.map((l) => [
      l.dataFaturamento ? dia(l.dataFaturamento) : '—', l.nf ?? '—', l.numeroSap, l.produtor ?? '—', l.hibrido ?? l.material,
      l.modalidade ?? '—', num(l.sacas), l.receita === null ? '—' : brl(l.receita), l.precoSc === null ? '—' : brl(l.precoSc),
    ])));
    return;
  }
  const notas = await api('/oficial/notas');
  const anexar = botao('Anexar XML da NF-e', () => escolherArquivo('.xml,text/xml,application/xml', async (arq) => {
    const n = await enviarArquivo('/oficial/notas/arquivo', arq);
    alerta(n.produtorId ? `NF ${n.numero} anexada a ${n.produtor ?? 'cliente reconhecido pelo CPF/CNPJ'}.` : `NF ${n.numero} anexada sem cliente: o documento do destinatário não está cadastrado.`, 'Nota fiscal');
    desenhar();
  }));
  const manual = botao('Lançar à mão', async () => {
    const produtores = await api('/cadastro/produtores');
    janela('Lançar nota fiscal', [
      { nome: 'numero', rotulo: 'Número' }, { nome: 'chave', rotulo: 'Chave (44 dígitos)', obrigatorio: false },
      { nome: 'emitidaEm', rotulo: 'Emissão', tipo: 'date', obrigatorio: false }, { nome: 'valor', rotulo: 'Valor (R$)', tipo: 'number', obrigatorio: false },
      { nome: 'produtorId', rotulo: 'Cliente', opcoes: opcoesDe(produtores), obrigatorio: false },
    ], (v) => api('/oficial/notas', { metodo: 'POST', corpo: { ...v, produtorId: v.produtorId || undefined, chave: v.chave || undefined } }), 'Lançar');
  }, 'botao vazado');
  main.append(el('p', 'sub', 'XML é lido na hora. PDF ou foto da nota pedem leitura por IA, que está desligada: lance os campos à mão.'));
  const barra = el('div', 'filtros'); barra.append(anexar, manual); main.append(barra);
  if (!notas.length) { main.append(vazio('Nenhuma nota anexada.')); return; }
  main.append(tabela(['Número', 'Emissão', 'Cliente', 'Destinatário na nota', 'Valor', 'Itens', 'Origem'], notas.map((n) => [
    `${n.numero}${n.serie ? `/${n.serie}` : ''}`, n.emitidaEm ? dia(n.emitidaEm) : '—', n.produtor ?? selo('sem cliente', 'ruim'), n.destinatario ?? '—',
    n.valor === null ? '—' : brl(n.valor), String(n.itens?.length ?? 0), n.origem,
  ])));
};

/* ------------------------------------------------------------------ crédito */

const ROT_CRED = { nao_solicitado: 'Não solicitado', documentacao: 'Documentação', analise: 'Em análise', garantia: 'Garantia',
  aprovado: 'Aprovado', liberado: 'Liberado', recusado: 'Recusado' };

async function janelaCredito(l) {
  janela(`Crédito · ${l.produtor}`, [
    { nome: 'etapa', rotulo: 'Etapa', opcoes: Object.entries(ROT_CRED), valor: l.etapa },
    { nome: 'garantia', rotulo: 'Garantia (obrigatória para aprovar)', valor: l.garantia ?? '', obrigatorio: false, dica: 'CPR, aval, penhor…' },
    { nome: 'limite', rotulo: 'Limite (R$)', tipo: 'number', valor: l.limite === null ? '' : String(l.limite), obrigatorio: false },
    { nome: 'observacao', rotulo: 'Observação (motivo, se recusado)', obrigatorio: false },
  ], (v) => api(`/oficial/credito/${l.produtorId}`, { metodo: 'PATCH', corpo: { safra: safraAtual(), etapa: v.etapa, garantia: v.garantia || undefined, limite: v.limite === '' ? undefined : Number(v.limite), observacao: v.observacao || undefined } }), 'Salvar');
}

TELAS_CRM.credito = async function telaCredito(main) {
  const f = await api(`/oficial/credito?${qSafra()}`);
  main.append(cabecalho('Crédito', `safra ${safraAtual()} · travado é volume vendido ou em negociação sem crédito liberado`));
  const funil = el('div', 'numeros');
  f.etapas.filter((e) => e.etapa !== 'nao_solicitado' || e.clientes).forEach((e) => funil.append(numeroCartao(ROT_CRED[e.etapa], String(e.clientes), `${num(e.volume)} sc`)));
  main.append(funil);
  main.append(el('p', f.travados.clientes ? 'aviso' : 'sub', f.travados.clientes
    ? `${f.travados.clientes} cliente(s) com ${num(f.travados.volume)} sc travadas no crédito.` : 'Nenhum volume travado no crédito.'));
  if (!f.linhas.length) { main.append(vazio('Nenhum cliente com volume ou crédito nesta safra.')); return; }
  main.append(tabela(['Cliente', 'Etapa', 'Garantia', 'Limite', 'Vendido', 'Em negociação', 'Pedido', 'Faturado', ''], f.linhas.map((l) => [
    l.produtor, selo(ROT_CRED[l.etapa], l.etapa === 'recusado' ? 'ruim' : ['aprovado', 'liberado'].includes(l.etapa) ? 'feito' : ''),
    l.garantia ?? '—', l.limite === null ? '—' : brl(l.limite), num(l.vendido), num(l.emNegociacao), num(l.pedido), num(l.faturado),
    botao('Mudar', (ev) => { ev.stopPropagation(); janelaCredito(l); }, 'botao vazado pequeno'),
  ]), async (i) => {
    const h = await api(`/oficial/credito/${f.linhas[i].produtorId}?${qSafra()}`);
    quadro(`Crédito · ${f.linhas[i].produtor}`, h.historico.length
      ? tabela(['Quando', 'De', 'Para', 'Quem', 'Observação'], h.historico.map((x) => [dia(x.em), ROT_CRED[x.de] ?? x.de ?? '—', ROT_CRED[x.para], x.por ?? '—', x.observacao ?? '']))
      : vazio('Sem histórico.'));
  }));
};

/* ---------------------------------------------------------------- importação */

const ROT_ACAO_IMP = { criar: 'Criar', atualizar: 'Atualizar', sem_mudanca: 'Sem mudança', conflito: 'Conflito', ignorar: 'Ignorar' };
const ROT_EST_IMP = { previa: 'Prévia', aplicada: 'Aplicada', desfeita: 'Desfeita', descartada: 'Descartada' };

async function telaUmaImportacao(main, id) {
  const imp = await api(`/importacoes/${id}`);
  const voltar = botao('Voltar', () => { estado.importacao = null; desenhar(); }, 'botao vazado');
  const acoes = [voltar];
  const faz = (rota, pergunta) => async () => {
    if (pergunta && !confirm(pergunta)) return;
    try { const r = await api(`/importacoes/${id}/${rota}`, { metodo: 'POST' }); if (r.conflitosPendentes) alerta(`${r.conflitosPendentes} linha(s) entraram sem cliente: concilie em Pedidos da companhia.`, 'Importação'); desenhar(); } catch (e) { alerta(e.message); }
  };
  if (imp.estado === 'previa' && ehGestor()) acoes.push(botao('Descartar', faz('descartar'), 'botao vazado'), botao('Aplicar', faz('aplicar')));
  if (imp.estado === 'aplicada' && ehGestor()) acoes.push(botao('Desfazer importação', faz('desfazer', 'Desfazer tudo o que esta importação gravou?'), 'botao vazado'));
  main.append(cabecalho(imp.arquivo, `${imp.tipoNome}${imp.safra ? ` · safra ${imp.safra}` : ''} · ${ROT_EST_IMP[imp.estado]} · ${dia(imp.criadoEm)}${imp.por ? ` por ${imp.por}` : ''}`, acoes));

  const por = imp.resumo?.porAcao ?? {};
  const n = el('div', 'numeros');
  Object.entries(ROT_ACAO_IMP).forEach(([k, r]) => n.append(numeroCartao(r, String(por[k] ?? 0))));
  main.append(n);
  if (imp.resumo?.colunas) {
    main.append(el('p', 'sub', `Colunas reconhecidas: ${Object.entries(imp.resumo.colunas).map(([c, h]) => `${h} → ${c}`).join(' · ')}`
      + (imp.resumo.naoReconhecidas?.length ? `. Fora: ${imp.resumo.naoReconhecidas.join(', ')}` : '')));
  }

  const { caixa, atual } = abas('importacaoLinhas', [['conflito', 'Conflitos'], ['todas', 'Todas as linhas']]);
  main.append(caixa);
  const linhas = atual === 'conflito' ? imp.linhas.filter((l) => l.acao === 'conflito') : imp.linhas;
  if (!linhas.length) { main.append(vazio(atual === 'conflito' ? 'Nenhum conflito: pode aplicar.' : 'Sem linhas.')); return; }
  const resumoDado = (d) => imp.tipo === 'vendas_oficial'
    ? `${d.numeroSap} · ${d.comprador ?? '—'} · ${d.hibrido ?? d.material} · ${num(d.sacas)} sc${d.nf ? ` · NF ${d.nf}` : ''}`
    : `${d.nome ?? '—'}${d.documento ? ` · ${d.documento}` : ''}${d.hectares !== null && d.hectares !== undefined ? ` · ${num(d.hectares)} ha` : ''}`;
  main.append(tabela(['Linha', 'O que veio', 'Cliente', 'Ação', 'Por quê', ''], linhas.map((l) => {
    const caixaAcoes = el('div', 'acoes');
    if (imp.estado === 'previa' && l.acao === 'conflito' && ehGestor()) {
      l.sugestoes.forEach((s) => caixaAcoes.append(botao(s.nome, async () => {
        try { await api(`/importacoes/${id}/linhas/${l.numero}`, { metodo: 'PUT', corpo: { produtorId: s.id } }); desenhar(); } catch (e) { alerta(e.message); }
      }, 'botao vazado pequeno')));
      caixaAcoes.append(botao('Outro…', async () => {
        const produtores = await api('/cadastro/produtores');
        janela(`Linha ${l.numero}`, [{ nome: 'produtorId', rotulo: 'Cliente', opcoes: produtores.map((p) => [p.id, p.nome]) }],
          (v) => api(`/importacoes/${id}/linhas/${l.numero}`, { metodo: 'PUT', corpo: v }), 'Usar');
      }, 'botao vazado pequeno'));
      if (imp.tipo === 'clientes') caixaAcoes.append(botao('Criar novo', async () => { await api(`/importacoes/${id}/linhas/${l.numero}`, { metodo: 'PUT', corpo: { acao: 'criar' } }); desenhar(); }, 'botao vazado pequeno'));
      caixaAcoes.append(botao('Ignorar', async () => { await api(`/importacoes/${id}/linhas/${l.numero}`, { metodo: 'PUT', corpo: { acao: 'ignorar' } }); desenhar(); }, 'botao vazado pequeno'));
    }
    return [String(l.numero), resumoDado(l.dado), l.produtor ?? (l.canal ? `canal ${l.canal}` : '—'),
      selo(ROT_ACAO_IMP[l.acao], l.acao === 'conflito' ? 'ruim' : l.acao === 'ignorar' ? '' : 'feito'), l.motivo ?? '', caixaAcoes];
  })));
}

TELAS_CRM.importacao = async function telaImportacao(main) {
  if (estado.importacao) { await telaUmaImportacao(main, estado.importacao); return; }
  const [tipos, lista] = [await api('/importacoes/tipos'), await api('/importacoes')];
  const nova = botao('Importar arquivo', () => {
    janela('Importar arquivo', [
      { nome: 'tipo', rotulo: 'O que é o arquivo', opcoes: tipos.map((x) => [x.id, x.nome]) },
      { nome: 'safra', rotulo: 'Safra', opcoes: [['', '—'], ...SAFRAS.map((s) => [s, s])], valor: safraAtual(), obrigatorio: false },
      { nome: 'aba', rotulo: 'Aba da planilha (se não for a primeira)', obrigatorio: false },
    ], async (v) => new Promise((ok, falha) => {
      escolherArquivo('.xlsx,.csv,text/csv', async (arq) => {
        try {
          const q = new URLSearchParams({ tipo: v.tipo, nome: arq.name, ...(v.safra ? { safra: v.safra } : {}), ...(v.aba ? { aba: v.aba } : {}) });
          const imp = await enviarArquivo(`/importacoes?${q}`, arq);
          estado.importacao = imp.id;
          ok();
        } catch (e) { falha(e); }
      });
    }), 'Escolher arquivo');
  });
  main.append(cabecalho('Importação', 'prévia antes de gravar · conflitos resolvidos por você · desfazer pela importação inteira', ehGestor() ? [nova] : []));
  main.append(el('p', 'sub', `Tipos aceitos: ${tipos.map((x) => x.nome).join(', ')}. Planilha .xlsx ou CSV; o cabeçalho é achado sozinho entre as primeiras linhas.`));
  if (!lista.length) { main.append(vazio('Nenhuma importação ainda.')); return; }
  main.append(tabela(['Quando', 'Arquivo', 'Tipo', 'Safra', 'Linhas', 'Conflitos', 'Estado', 'Por'], lista.map((i) => [
    dia(i.criadoEm), i.arquivo, i.tipoNome, i.safra ?? '—', String(i.linhas), i.conflitos ? selo(String(i.conflitos), 'ruim') : '0',
    selo(ROT_EST_IMP[i.estado], i.estado === 'aplicada' ? 'feito' : ''), i.por ?? '—',
  ]), (k) => { estado.importacao = lista[k].id; desenhar(); }));
};
