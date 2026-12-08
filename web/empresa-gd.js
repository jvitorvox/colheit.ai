// Telas de Geração de Demanda, Pós-venda (RNC) e Exportações.

const ROT_STATUS_GD = {
  identificada: 'Identificada', planejada: 'Planejada', acesso_necessario: 'Acesso necessário', em_abordagem: 'Em abordagem',
  em_negociacao: 'Em negociação', confirmada: 'Confirmada', pedido_lancado: 'Pedido lançado', entregue: 'Entregue', plantada: 'Plantada',
  em_acompanhamento: 'Em acompanhamento', colhida: 'Colhida', avaliada: 'Avaliada', concluida: 'Concluída', cancelada: 'Cancelada',
  nao_aprovada: 'Não aprovada', suspensa: 'Suspensa', nao_plantada: 'Não plantada', pendente_informacao: 'Pendente de informação',
};
const COR_GD = { confirmada: 'feito', planejada: 'azul', negociacao: '', fora: 'ruim', sem: '' };

async function janelaArea(pre = {}) {
  const [produtores, canais] = [await api('/cadastro/produtores'), await api('/comercial/parceiros?tipo=canal')];
  janela(pre.id ? 'Área de GD' : 'Nova área de GD', [
    ...(pre.id ? [] : [{ nome: 'produtorId', rotulo: 'Cliente', opcoes: produtores.map((p) => [p.id, p.nome]), valor: pre.produtorId }, { nome: 'cultivar', rotulo: 'Híbrido', valor: pre.cultivar }]),
    { nome: 'fazenda', rotulo: 'Fazenda', valor: pre.fazenda ?? '', obrigatorio: false }, { nome: 'talhao', rotulo: 'Talhão', valor: pre.talhao ?? '', obrigatorio: false },
    { nome: 'volumeSc', rotulo: 'Volume (sc)', tipo: 'number', valor: pre.volumeSc ?? '', obrigatorio: false },
    { nome: 'areaHa', rotulo: 'Área (ha)', tipo: 'number', valor: pre.areaHa ?? '', obrigatorio: false },
    { nome: 'canalId', rotulo: 'Canal', opcoes: opcoesDe(canais), valor: pre.canalId ?? '', obrigatorio: false },
    { nome: 'campanha', rotulo: 'Campanha', valor: pre.campanha ?? '', obrigatorio: false },
    { nome: 'modalidade', rotulo: 'Modalidade', opcoes: [['comercial', 'Comercial'], ['subsidiada', 'Subsidiada'], ['bonificada', 'Bonificada']], valor: pre.modalidade },
    { nome: 'status', rotulo: 'Status', opcoes: Object.entries(ROT_STATUS_GD), valor: pre.status ?? 'planejada' },
    { nome: 'concorrente', rotulo: 'Concorrente no talhão', valor: pre.concorrente ?? '', obrigatorio: false },
    { nome: 'objetivo', rotulo: 'Objetivo', valor: pre.objetivo ?? '', obrigatorio: false },
  ], (v) => {
    const corpo = { ...v, volumeSc: v.volumeSc === '' ? null : Number(v.volumeSc), areaHa: v.areaHa === '' ? null : Number(v.areaHa), canalId: v.canalId || null };
    return pre.id ? api(`/gd/areas/${pre.id}`, { metodo: 'PATCH', corpo: { ...corpo, versao: pre.versao } })
      : api('/gd/areas', { metodo: 'POST', corpo: { ...corpo, safra: safraAtual() } });
  }, 'Salvar');
}

async function fichaAreaGd(id) {
  const a = await api(`/gd/areas/${id}`);
  const editar = botao('Editar', () => janelaArea(a), 'botao vazado pequeno');
  const avaliar = botao('Avaliação de campo', () => janela('Avaliação de campo', [
    { nome: 'fase', rotulo: 'Fase', opcoes: [['emergencia', 'Emergência'], ['vegetativo', 'Vegetativo'], ['florescimento', 'Florescimento'], ['enchimento', 'Enchimento'], ['colheita', 'Colheita']] },
    { nome: 'nota', rotulo: 'Nota (1 a 5)', tipo: 'number', obrigatorio: false }, { nome: 'produtividade', rotulo: 'Produtividade (sc/ha)', tipo: 'number', obrigatorio: false },
    { nome: 'testemunha', rotulo: 'Testemunha (sc/ha)', tipo: 'number', obrigatorio: false }, { nome: 'observacao', rotulo: 'Observação', tipo: 'textarea', obrigatorio: false },
  ], (v) => api(`/gd/areas/${id}/avaliacoes`, { metodo: 'POST', corpo: { ...v, nota: v.nota === '' ? null : Number(v.nota), produtividade: v.produtividade === '' ? null : Number(v.produtividade), testemunha: v.testemunha === '' ? null : Number(v.testemunha) } }), 'Registrar'), 'botao pequeno');
  const caixaAcoes = el('div', 'acoes'); caixaAcoes.append(editar, avaliar);
  quadro(`${a.produtor} · ${a.cultivar}`,
    el('p', 'sub', [ROT_STATUS_GD[a.status], a.fazenda, a.talhao, a.volumeSc !== null ? `${num(a.volumeSc)} sc` : null, a.areaHa !== null ? `${num(a.areaHa)} ha` : null, a.campanha, a.modalidade].filter(Boolean).join(' · ')),
    caixaAcoes,
    el('h4', null, 'Avaliações'),
    a.avaliacoes.length ? tabela(['Data', 'Fase', 'Nota', 'Produtividade', 'Testemunha', 'Ganho', 'Observação'], a.avaliacoes.map((x) => [dia(x.data), x.fase, x.nota ?? '—',
      x.produtividade ?? '—', x.testemunha ?? '—', x.ganho === null ? '—' : `${x.ganho > 0 ? '+' : ''}${num(x.ganho)} sc/ha`, x.observacao ?? ''])) : vazio('Sem avaliação ainda.'),
    el('h4', null, 'Histórico'),
    tabela(['Quando', 'Campo', 'De', 'Para', 'Quem'], a.historico.map((h) => [dia(h.em), h.campo, h.de ?? '—', ROT_STATUS_GD[h.para] ?? h.para ?? '—', h.por ?? '—'])));
}

TELAS_CRM.gd = async function telaGd(main) {
  const { caixa, atual } = abas('gd', [['painel', 'Painel'], ['classificacao', 'Classificação'], ['matriz', 'Matriz'], ['areas', 'Áreas'], ['radar', 'Radar']]);
  main.append(cabecalho('Geração de Demanda', `safra ${safraAtual()} · GD é visão dos lançamentos: não cria venda nem soma de novo`, [botao('Nova área', () => janelaArea(), 'botao vazado')]), caixa);

  if (atual === 'painel') {
    const p = await api(`/gd/painel?${qSafra()}`);
    const n = el('div', 'numeros');
    n.append(numeroCartao('Planejado', `${num(p.planejado)} sc`), numeroCartao('Realizado', `${num(p.realizado)} sc`), numeroCartao('Restante a executar', `${num(p.restante)} sc`),
      numeroCartao('Áreas', `${p.cartoes.planejadas + p.cartoes.emNegociacao + p.cartoes.confirmadas}`, `${p.cartoes.planejadas} planejadas · ${p.cartoes.emNegociacao} em negociação · ${p.cartoes.confirmadas} confirmadas`));
    main.append(n);
    const lista = (titulo, itens, txt) => secao(`${titulo} (${itens.length})`, itens.length ? tabela(['Cliente', ''], itens.slice(0, 12).map((x) => [x.nome, txt(x)])) : vazio('Nenhum.'));
    const g = el('div', 'grade-2');
    g.append(lista('P1/P2 sem GD', p.cartoes.p1p2SemGd, (x) => `${x.prioridade}${x.areaHa ? ` · ${num(x.areaHa)} ha` : ''}`),
      lista('Não acessados (≥ 300 ha)', p.cartoes.naoAcessados, (x) => `${num(x.areaHa)} ha`),
      lista('Expansão (Forseed < 30%)', p.cartoes.expansao, (x) => `${String(x.share).replace('.', ',')}%`),
      secao('Planejado por híbrido', p.planejadoPorHibrido.length ? tabela(['Híbrido', 'Sacas'], p.planejadoPorHibrido.map((x) => [x.cultivar, num(x.sacas)])) : vazio('Nada planejado.')));
    main.append(g);
    return;
  }
  if (atual === 'classificacao') {
    const v = await api(`/gd?${qSafra()}`);
    const n = el('div', 'numeros');
    n.append(numeroCartao('GD realizada', `${num(v.totais.realizado)} sc`), numeroCartao('Pendente', `${num(v.totais.pendente)} sc`, 'acima do corte, sem área'));
    main.append(n, el('p', 'sub', v.nota));
    if (!v.linhas.length) { main.append(vazio('Nenhum lançamento nesta safra.')); return; }
    main.append(tabela(['Cliente', 'Híbrido', 'Volume', 'Corte', 'Classe', ''], v.linhas.sort((a, b) => (a.classe === 'pendente' ? -1 : 0) - (b.classe === 'pendente' ? -1 : 0)).map((l) => {
      const ac = el('div', 'acoes');
      const decide = (d, motivo) => botao(d === 'e_gd' ? 'É GD' : d === 'nao_e_gd' ? 'Não é GD' : 'Desfazer', async () => {
        await api('/gd/decisoes', { metodo: 'POST', corpo: { safra: safraAtual(), produtorId: l.produtorId, cultivar: l.cultivar, decisao: d, motivo } }); desenhar();
      }, 'botao vazado pequeno');
      if (l.classe === 'pendente') ac.append(decide('e_gd'), decide('nao_e_gd', 'reclassificado como venda comercial'));
      else if (l.decisao) ac.append(decide('desfazer'));
      return [l.produtor, l.cultivar, num(l.total), num(l.corte), selo(l.classeNome, l.classe === 'pendente' ? 'ruim' : l.classe === 'nao_e_gd' ? '' : 'feito'), ac];
    })));
    return;
  }
  if (atual === 'matriz') {
    const m = await api(`/gd/matriz?${qSafra()}`);
    if (!m.clientes.length) { main.append(vazio('Nenhuma GD planejada ou realizada. Use "Nova área" ou o Radar.')); return; }
    const cel = new Map(m.celulas.map((c) => [`${c.produtorId}:${c.cultivar}`, c]));
    const t = el('table', 'tabela matriz-gd');
    const th = el('tr'); th.append(el('th', null, 'Cliente'), ...m.hibridos.map((h) => el('th', null, h)));
    t.append(th);
    for (const c of m.clientes) {
      const tr = el('tr'); tr.append(el('td', null, c.nome));
      for (const h of m.hibridos) {
        const x = cel.get(`${c.id}:${h}`);
        const td = el('td', `cel-gd ${x?.cor ?? 'sem'}`);
        const i = el('input'); i.type = 'number'; i.value = x?.planejado || ''; i.placeholder = x?.realizado ? `${num(x.realizado)} ✓` : '';
        i.title = x ? `planejado ${num(x.planejado)} · realizado ${num(x.realizado)}` : 'digite o volume planejado';
        i.onchange = async () => { try { await api('/gd/matriz', { metodo: 'PUT', corpo: { safra: safraAtual(), produtorId: c.id, cultivar: h, volume: i.value === '' ? 0 : Number(i.value) } }); desenhar(); } catch (e) { alerta(e.message); } };
        td.append(i); tr.append(td);
      }
      t.append(tr);
    }
    main.append(t, el('p', 'sub', 'Verde = confirmada · azul = planejada · laranja = em negociação · cinza = sem GD. Digite o volume planejado na célula; zero cancela a área só planejada.'));
    return;
  }
  if (atual === 'areas') {
    const as = await api(`/gd/areas?${qSafra()}`);
    if (!as.length) { main.append(vazio('Nenhuma área de GD nesta safra.')); return; }
    main.append(tabela(['Cliente', 'Híbrido', 'Fazenda / talhão', 'Volume', 'Área', 'Campanha', 'Modalidade', 'Status'], as.map((a) => [
      a.produtor, a.cultivar, [a.fazenda, a.talhao].filter(Boolean).join(' / ') || '—', a.volumeSc === null ? '—' : `${num(a.volumeSc)} sc`, a.areaHa === null ? '—' : `${num(a.areaHa)} ha`,
      a.campanha ?? '—', a.modalidade, selo(ROT_STATUS_GD[a.status], COR_GD[a.cor]),
    ]), (k) => fichaAreaGd(as[k].id)));
    return;
  }
  const r = await api(`/gd/radar?${qSafra()}`);
  main.append(el('p', 'sub', 'Até 15 sugestões com motivo e objetivo. Nada é criado até você decidir.'));
  if (!r.sugestoes.length) { main.append(vazio('Nenhuma sugestão agora.')); return; }
  main.append(tabela(['Cliente', 'Prioridade', 'Por quê', 'Objetivo', ''], r.sugestoes.map((s) => [s.nome, s.prioridade ?? '—', s.motivo, s.objetivo,
    botao('Planejar área', () => janelaArea({ produtorId: s.produtorId, objetivo: s.objetivo, status: 'identificada' }), 'botao vazado pequeno')])));
};

/* ------------------------------------------------------------------ RNC */

const ROT_RNC = { aberta: 'Aberta', em_analise: 'Em análise', contestada: 'Contestada', resolvida: 'Resolvida', improcedente: 'Improcedente' };

TELAS_CRM.rnc = async function telaRnc(main) {
  const lista = await api(`/gd/rnc?${qSafra()}`);
  const nova = botao('Registrar RNC', async () => {
    const produtores = await api('/cadastro/produtores');
    janela('Não conformidade', [
      { nome: 'produtorId', rotulo: 'Cliente', opcoes: produtores.map((p) => [p.id, p.nome]) }, { nome: 'cultivar', rotulo: 'Híbrido' },
      { nome: 'lote', rotulo: 'Lote', obrigatorio: false }, { nome: 'pedido', rotulo: 'Pedido', obrigatorio: false },
      { nome: 'volumeSc', rotulo: 'Volume afetado (sc)', tipo: 'number', obrigatorio: false }, { nome: 'ocorrido', rotulo: 'O que ocorreu', tipo: 'textarea' },
    ], (v) => api('/gd/rnc', { metodo: 'POST', corpo: { ...v, safra: safraAtual(), volumeSc: v.volumeSc === '' ? null : Number(v.volumeSc) } }), 'Registrar');
  });
  main.append(cabecalho('Pós-venda e RNC', `safra ${safraAtual()} · a solução comercial da RNC é bonificação (motivo RNC), fora da GD`, [nova]));
  if (!lista.length) { main.append(vazio('Nenhuma RNC registrada nesta safra.')); return; }
  main.append(tabela(['Código', 'Cliente', 'Híbrido', 'Lote', 'Volume', 'O que ocorreu', 'Status', 'Solução', ''], lista.map((r) => {
    const ac = el('div', 'acoes');
    if (!['resolvida', 'improcedente'].includes(r.status)) {
      ac.append(botao('Contestar', () => janela(`Contestação · ${r.codigo}`, [{ nome: 'contestacao', rotulo: 'Argumento técnico', tipo: 'textarea', valor: r.contestacao ?? '', dica: 'heterogeneidade planta a planta; severidade × vigor…' }],
        (v) => api(`/gd/rnc/${r.id}`, { metodo: 'PATCH', corpo: { status: 'contestada', contestacao: v.contestacao } }), 'Salvar'), 'botao vazado pequeno'));
      ac.append(botao('Resolver', () => janela(`Resolver ${r.codigo}`, [
        { nome: 'solucao', rotulo: 'Solução', opcoes: [['bonificacao', 'Bonificação (lança no livro)'], ['outra', 'Outra'], ['sem_solucao', 'Sem solução comercial']] },
        { nome: 'sacas', rotulo: 'Sacas de bonificação', tipo: 'number', valor: r.volumeSc ?? '', obrigatorio: false },
        { nome: 'solucaoDetalhe', rotulo: 'Detalhe', obrigatorio: false },
      ], (v) => api(`/gd/rnc/${r.id}`, { metodo: 'PATCH', corpo: { status: 'resolvida', solucao: v.solucao, sacas: v.sacas === '' ? undefined : Number(v.sacas), solucaoDetalhe: v.solucaoDetalhe || undefined } }), 'Resolver'), 'botao pequeno'));
      ac.append(botao('Improcedente', () => janela(`Improcedente · ${r.codigo}`, [{ nome: 'solucaoDetalhe', rotulo: 'Por quê', tipo: 'textarea' }],
        (v) => api(`/gd/rnc/${r.id}`, { metodo: 'PATCH', corpo: { status: 'improcedente', solucao: 'sem_solucao', solucaoDetalhe: v.solucaoDetalhe } }), 'Encerrar'), 'botao vazado pequeno'));
    }
    return [r.codigo, r.produtor, r.cultivar, r.lote ?? '—', r.volumeSc === null ? '—' : `${num(r.volumeSc)} sc`, r.ocorrido,
      selo(ROT_RNC[r.status], r.status === 'resolvida' ? 'feito' : r.status === 'improcedente' ? '' : 'ruim'),
      r.solucao ? `${r.solucao === 'bonificacao' ? 'Bonificação' : r.solucao === 'outra' ? 'Outra' : 'Sem solução'}${r.movimentacao ? ` (${r.movimentacao})` : ''}` : '—', ac];
  })));
};

/* ------------------------------------------------------------ Exportações */

async function baixarArquivo(caminho, nomePadrao) {
  const resp = await fetch(caminho, { headers: { authorization: `Bearer ${estado.token}` } });
  if (!resp.ok) { const d = await resp.json().catch(() => null); throw new Error(d?.erro ?? `erro ${resp.status}`); }
  const nome = resp.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? nomePadrao;
  const resumo = resp.headers.get('x-resumo');
  const url = URL.createObjectURL(await resp.blob());
  const a = document.createElement('a'); a.href = url; a.download = nome; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return resumo ? JSON.parse(decodeURIComponent(resumo)) : null;
}

TELAS_CRM.exportar = async function telaExportar(main) {
  const [hist, modelo] = [await api('/exportacoes'), await api('/exportacoes/raio-x/modelo')];
  main.append(cabecalho('Exportações', `safra ${safraAtual()} · cada download fica registrado`));
  const tenta = (fn) => async () => { try { await fn(); desenhar(); } catch (e) { alerta(e.message); } };
  const g = el('div', 'grade-2');
  g.append(secao('Gestão de carteira', el('p', 'sub', 'Cliente × híbrido: total, vendido, bonificado, pedido, faturado, sem pedido, a faturar e sell-out.'),
    botao('Baixar .xlsx', tenta(() => baixarArquivo(`/exportacoes/carteira.xlsx?${qSafra()}`, 'carteira.xlsx')))));
  const b1 = botao('Planejamento', tenta(() => baixarArquivo(`/exportacoes/gd.xlsx?${qSafra()}&natureza=planejamento`, 'gd.xlsx')), 'botao vazado');
  const b2 = botao('Realizado', tenta(() => baixarArquivo(`/exportacoes/gd.xlsx?${qSafra()}&natureza=realizado`, 'gd.xlsx')), 'botao vazado');
  const cx = el('div', 'acoes'); cx.append(b1, b2);
  g.append(secao('Planilha de GD', el('p', 'sub', 'Colunas A–M da companhia. Realizado e planejamento nunca se misturam; venda e bonificação em linhas separadas.'), cx));
  const rx = el('div', 'acoes');
  if (modelo) rx.append(botao('Baixar Raio-X', tenta(async () => {
    const r = await baixarArquivo(`/exportacoes/raio-x.xlsx?${qSafra()}`, 'raio-x.xlsx');
    if (r) setTimeout(() => alerta(`${r.vinculadas} linha(s) da franquia preenchidas, ${r.acrescentadas} cliente(s) acrescentado(s) no fim, ${r.linhasDoModeloSemCliente} linha(s) do modelo sem cliente no CRM (mantidas).`, 'Raio-X'), 0);
  })));
  if (ehGestor()) rx.append(botao(modelo ? 'Trocar modelo' : 'Enviar modelo oficial', () => janela('Modelo do Raio-X', [
    { nome: 'valorFranquia', rotulo: 'Como a franquia aparece no modelo', valor: modelo?.cfg.valorFranquia ?? '', dica: 'LUCAS LODO' },
    { nome: 'aba', rotulo: 'Aba', valor: modelo?.cfg.aba ?? 'Base' },
    { nome: 'colunaFranquia', rotulo: 'Coluna da franquia', valor: modelo?.cfg.colunaFranquia ?? 'A' },
    { nome: 'colunaCliente', rotulo: 'Coluna do cliente', valor: modelo?.cfg.colunaCliente ?? 'B' },
    { nome: 'linhaInicio', rotulo: 'Primeira linha de dados', tipo: 'number', valor: String(modelo?.cfg.linhaInicio ?? 2) },
  ], (v) => new Promise((ok, falha) => escolherArquivo('.xlsx', async (arq) => {
    try {
      const resp = await fetch(`/exportacoes/raio-x/modelo?${new URLSearchParams({ ...v, nome: arq.name })}`, { method: 'PUT', headers: { authorization: `Bearer ${estado.token}`, 'content-type': 'application/octet-stream' }, body: arq });
      const d = await resp.json(); if (!resp.ok) throw new Error(d?.erro ?? `erro ${resp.status}`);
      setTimeout(() => alerta(`Modelo guardado: ${d.linhasDaFranquia} linha(s) da franquia na aba ${d.cfg.aba}.`, 'Raio-X'), 0); ok();
    } catch (e) { falha(e); }
  })), 'Escolher arquivo'), 'botao vazado'));
  g.append(secao('Raio-X oficial', el('p', 'sub', modelo
    ? `Modelo: ${modelo.nome} (${dia(modelo.enviadoEm)}). Cada download é uma cópia: só a aba ${modelo.cfg.aba}, só as linhas de ${modelo.cfg.valorFranquia}; fórmulas e tabela dinâmica ficam.`
    : 'Envie o modelo oficial uma vez. O CRM nunca altera o original: cada download é uma cópia preenchida.'), rx));
  main.append(g);
  main.append(secao('Histórico', hist.length ? tabela(['Quando', 'Arquivo', 'Linhas', 'Por'], hist.map((h) => [dia(h.em), h.arquivo, String(h.linhas), h.por ?? '—'])) : vazio('Nenhuma exportação ainda.')));
};
