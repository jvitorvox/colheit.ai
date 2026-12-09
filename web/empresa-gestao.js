// Gestão: rentabilidade (com equipe, custos e comissão), promotor e mercado.

const pct = (v) => (v === null || v === undefined ? '—' : `${String(v).replace('.', ',')}%`);
const valorOuVazio = (v) => (v === null || v === undefined ? el('span', 'selo ruim', 'a orçar') : brl(v));

TELAS_CRM.rentabilidade = async function telaRentabilidade(main) {
  if (!ehGestor()) { main.append(cabecalho('Rentabilidade', ''), vazio('Só o gestor vê custos, comissão e rentabilidade.')); return; }
  const { caixa, atual } = abas('rentabilidade', [['resultado', 'Resultado'], ['equipe', 'Equipe e custos'], ['comissao', 'Comissão']]);
  main.append(cabecalho('Rentabilidade', `safra ${safraAtual()} · receita da contraprestação contra custos da equipe, comissão e despesas`), caixa);
  if (atual === 'equipe') return telaEquipeCustos(main);
  if (atual === 'comissao') return telaComissao(main);

  estado.simulador ??= {};
  const q = new URLSearchParams({ safra: safraAtual(), ...(estado.simulador.volumeSc ? { volumeSc: estado.simulador.volumeSc } : {}), ...(estado.simulador.receitaSc ? { receitaSc: estado.simulador.receitaSc } : {}) });
  const r = await api(`/gestao/rentabilidade?${q}`);
  if (r.orcamentoIncompleto.length || r.despesasSemValor) {
    main.append(el('p', 'aviso', `Orçamento incompleto: ${[...r.orcamentoIncompleto.map((n) => `custo de ${n}`), ...(r.despesasSemValor ? [`${r.despesasSemValor} despesa(s) sem valor`] : [])].join(', ')}. O que falta não entra como zero.`));
  }
  const n = el('div', 'numeros');
  n.append(numeroCartao('Receita projetada', brl(r.receita.projetada), r.receita.porSc ? `${brl(r.receita.porSc)} por saca vendida` : 'sem venda'),
    numeroCartao('Custos', brl(r.custos.total), `equipe ${brl(r.custos.equipe)} · comissão ${brl(r.custos.comissoes)} · despesas ${brl(r.custos.despesas)}`),
    numeroCartao('Resultado', brl(r.resultado), r.margem === null ? '' : `margem ${pct(r.margem)} · ${r.viavel ? 'viável' : 'abaixo do custo'}`),
    numeroCartao('Ponto de equilíbrio', r.pontoEquilibrioSc === null ? '—' : `${num(r.pontoEquilibrioSc)} sc`, `vendido ${num(r.planejadoRealizado.vendidoSc)} sc${r.planejadoRealizado.metaSc ? ` · meta ${num(r.planejadoRealizado.metaSc)} sc` : ''}`));
  main.append(n);

  const g = el('div', 'grade-2');
  g.append(secao('Cenários', tabela(['Cenário', 'Sacas', 'Resultado'], r.cenarios.map((c) => [c.nome, `${num(c.sc)} sc`, c.resultado === null ? '—' : brl(c.resultado)]))));
  if (r.sensibilidade.length) {
    g.append(secao('Sensibilidade (volume × receita por saca)', tabela(['Volume', 'Receita −10%', 'Atual', 'Receita +10%'], r.sensibilidade.map((s) => [
      `${s.volume > 0 ? '+' : ''}${s.volume}%`, ...s.linhas.map((l) => { const x = el('span', l.resultado < 0 ? 'negativo' : '', brl(l.resultado)); return x; })]))));
  }
  main.append(g);

  const sim = el('form', 'grade-form');
  const campoSim = (rot, chave, dica) => { const l = el('label', 'campo-l'); const i = el('input'); i.type = 'number'; i.step = 'any'; i.placeholder = dica; i.value = estado.simulador[chave] ?? ''; i.name = chave; l.append(el('span', 'rotulo', rot), i); return l; };
  const ok = el('button', 'botao', 'Simular'); ok.type = 'submit';
  sim.append(campoSim('Volume (sc)', 'volumeSc', String(r.planejadoRealizado.vendidoSc)), campoSim('Receita por saca (R$)', 'receitaSc', String(r.receita.porSc ?? '')), ok);
  sim.onsubmit = (ev) => { ev.preventDefault(); estado.simulador = { volumeSc: sim.volumeSc.value || null, receitaSc: sim.receitaSc.value || null }; desenhar(); };
  main.append(secao('Simulador', sim, ...(r.simulacao ? [el('p', null, `Com ${num(r.simulacao.volumeSc)} sc a ${brl(r.simulacao.receitaSc)}/sc: resultado ${brl(r.simulacao.resultado)}.`)] : [])));
  main.append(el('p', 'sub', r.nota));
};

async function telaEquipeCustos(main) {
  const [eq, usuarios] = await Promise.all([api('/gestao/equipe'), api('/cadastro/usuarios').catch(() => [])]);
  main.append(el('div', 'acoes', ''));
  const novo = botao('Novo colaborador', () => janela('Novo colaborador', [
    { nome: 'nome', rotulo: 'Nome' }, { nome: 'cargo', rotulo: 'Cargo', obrigatorio: false },
    { nome: 'centroCusto', rotulo: 'Centro de custo (vazio = Franquia › Operação Comercial › Nome)', obrigatorio: false },
    { nome: 'usuarioId', rotulo: 'Usuário do sistema', opcoes: opcoesDe(usuarios, (u) => u.nome, '— não usa —'), obrigatorio: false },
    { nome: 'salario', rotulo: 'Salário mensal (vazio = a orçar)', tipo: 'number', obrigatorio: false },
  ], (v) => api('/gestao/equipe', { metodo: 'POST', corpo: { nome: v.nome, cargo: v.cargo || null, centroCusto: v.centroCusto || null, usuarioId: v.usuarioId || null, custos: [{ item: 'Salário', valor: v.salario === '' ? null : v.salario }] } }), 'Salvar'));
  main.lastChild.append(novo);
  if (!eq.length) { main.append(vazio('Nenhum colaborador cadastrado.')); return; }
  for (const c of eq) {
    const linhas = c.custos.map((x) => [x.item, ({ mensal: 'mensal', anual: 'anual', unica: 'única' })[x.recorrencia], valorOuVazio(x.valor),
      botao('Valor', () => janela(`${c.nome} · ${x.item}`, [{ nome: 'valor', rotulo: 'Valor (vazio = a orçar)', tipo: 'number', valor: x.valor ?? '', obrigatorio: false }],
        (v) => api(`/gestao/custos/${x.id}`, { metodo: 'PATCH', corpo: { valor: v.valor === '' ? null : v.valor } }), 'Salvar'), 'botao vazado pequeno')]);
    const add = botao('+ custo', () => janela(`Custo · ${c.nome}`, [
      { nome: 'item', rotulo: 'Item (salário, veículo, celular…)' }, { nome: 'valor', rotulo: 'Valor (vazio = a orçar)', tipo: 'number', obrigatorio: false },
      { nome: 'recorrencia', rotulo: 'Recorrência', opcoes: [['mensal', 'Mensal'], ['anual', 'Anual'], ['unica', 'Única']] },
    ], (v) => api(`/gestao/equipe/${c.id}/custos`, { metodo: 'POST', corpo: { ...v, valor: v.valor === '' ? null : v.valor } }), 'Salvar'), 'botao vazado pequeno');
    const s = secao(`${c.nome}${c.cargo ? ` · ${c.cargo}` : ''}${c.ativo ? '' : ' (inativo)'}`, el('p', 'sub', `${c.centroCusto ?? '—'}${c.usuario ? ` · usa o sistema como ${c.usuario}` : ''} · custo no ano ${brl(c.custoAnual)}${c.incompleto ? ' · incompleto' : ''}`),
      linhas.length ? tabela(['Item', 'Recorrência', 'Valor', ''], linhas) : vazio('Sem custos.'), add);
    main.append(s);
  }
}

async function telaComissao(main) {
  const [c, regras, eq] = await Promise.all([api(`/gestao/comissao?${qSafra()}`), api(`/gestao/comissao/regras?${qSafra()}`), api('/gestao/equipe')]);
  const nova = botao('Nova regra', () => janela('Regra de comissão', [
    { nome: 'colaboradorId', rotulo: 'Colaborador', opcoes: opcoesDe(eq, (e) => e.nome, 'Todos'), obrigatorio: false },
    { nome: 'valorSc', rotulo: 'R$ por saca', tipo: 'number' },
    { nome: 'produtos', rotulo: 'Produtos elegíveis (vírgula; vazio = todos)', obrigatorio: false },
    { nome: 'gatilho', rotulo: 'Gatilho', opcoes: [['faturamento', 'No faturamento (relatório oficial)'], ['venda', 'Na venda fechada']] },
    { nome: 'sellout', rotulo: 'Sell-out', opcoes: [['se_canal_nao_gerou', 'Sim, se a venda ao canal não gerou'], ['nao', 'Não'], ['sempre', 'Sempre']] },
    { nome: 'bonificacaoGera', rotulo: 'Bonificação gera?', opcoes: [['', 'Não'], ['1', 'Sim']], obrigatorio: false },
    { nome: 'vigenciaInicio', rotulo: 'Vigência de', tipo: 'date', obrigatorio: false }, { nome: 'vigenciaFim', rotulo: 'até', tipo: 'date', obrigatorio: false },
  ], (v) => api('/gestao/comissao/regras', { metodo: 'POST', corpo: { ...v, safra: safraAtual(), colaboradorId: v.colaboradorId || null, produtos: v.produtos ? v.produtos.split(',') : null, bonificacaoGera: !!v.bonificacaoGera, vigenciaInicio: v.vigenciaInicio || null, vigenciaFim: v.vigenciaFim || null } }), 'Salvar'));
  const n = el('div', 'numeros');
  n.append(numeroCartao('Comissão da safra', brl(c.total), `${c.porUsuario.length} pessoa(s)`), numeroCartao('Regras ativas', String(c.regras)),
    numeroCartao('Lançamentos sem regra', String(c.semRegra.length)));
  main.append(n);
  main.append(secao('Regras', regras.length ? tabela(['Quem', 'R$/sc', 'Produtos', 'Gatilho', 'Sell-out', 'Bonificação', 'Vigência', ''], regras.map((r) => [
    r.colaborador ?? 'Todos', brl(r.valorSc), r.produtos?.join(', ') ?? 'todos', r.gatilho === 'faturamento' ? 'faturamento' : 'venda',
    ({ se_canal_nao_gerou: 'se o canal não gerou', nao: 'não', sempre: 'sempre' })[r.sellout], r.bonificacaoGera ? 'gera' : 'não gera',
    r.vigenciaInicio || r.vigenciaFim ? `${r.vigenciaInicio ? dia(r.vigenciaInicio) : '…'} a ${r.vigenciaFim ? dia(r.vigenciaFim) : '…'}` : 'safra toda',
    r.ativo ? botao('Desativar', async () => { await api(`/gestao/comissao/regras/${r.id}`, { metodo: 'DELETE' }); desenhar(); }, 'botao vazado pequeno') : 'inativa',
  ])) : vazio('Sem regra: ninguém comissiona.'), nova));
  for (const u of c.porUsuario) {
    main.append(secao(`${u.nome} · ${num(u.sacas)} sc · ${brl(u.valor)}`, tabela(['Data', 'Lançamento', 'Cliente', 'Híbrido', 'Tipo', 'Sacas', 'Part.', 'Comissionadas', 'Valor', 'Observação'], u.linhas.map((l) => [
      dia(l.data), l.codigo, l.produtor, l.cultivar, l.tipo, num(l.sacasLancadas), `${num(l.participacao)}%`, num(l.sacasComissao), brl(l.valor), l.motivo ?? '']))));
  }
}

TELAS_CRM.promotor = async function telaPromotor(main) {
  let usuarioId = estado.promotorDe ?? '';
  const acoes = [];
  let ranking = null;
  if (ehGestor()) {
    ranking = await api(`/promotor/equipe?${qSafra()}`);
    if (!usuarioId && ranking.length) usuarioId = ranking[0].usuarioId;
    const s = el('select');
    ranking.forEach((r) => { const o = el('option', null, r.nome); o.value = r.usuarioId; s.append(o); });
    s.value = usuarioId; s.onchange = () => { estado.promotorDe = s.value; desenhar(); };
    if (ranking.length) acoes.push(s);
  }
  const p = await api(`/promotor?${qSafra()}${usuarioId ? `&usuarioId=${usuarioId}` : ''}`);
  acoes.push(botao('Lançar evento, comparativo…', () => janela('Lançamento do promotor', [
    { nome: 'indicador', rotulo: 'O quê', opcoes: p.indicadores.filter((i) => i.fonte === 'lancamento').map((i) => [i.indicador, i.nome]) },
    { nome: 'quantidade', rotulo: 'Quantidade', tipo: 'number', valor: 1 }, { nome: 'data', rotulo: 'Data', tipo: 'date', obrigatorio: false },
    { nome: 'descricao', rotulo: 'Descrição', obrigatorio: false },
    { nome: 'completo', rotulo: 'Completo? (evento só conta concluído e completo)', opcoes: [['1', 'Sim'], ['', 'Não, ainda falta']], obrigatorio: false },
  ], (v) => api('/promotor/lancamentos', { metodo: 'POST', corpo: { ...v, safra: safraAtual(), usuarioId: p.usuario.id, completo: !!v.completo, data: v.data || null } }), 'Lançar'), 'botao vazado'));
  main.append(cabecalho(`Promotor · ${p.usuario.nome}`, `safra ${p.safra}${p.mostraValores ? '' : ' · sem valores em R$'}`, acoes));
  const n = el('div', 'numeros');
  n.append(numeroCartao('Score', `${String(p.score).replace('.', ',')} / ${p.pesoTotal}`), numeroCartao('Vendas individuais', `${num(p.indicadores[0].realizado)} sc`, `influenciadas ${num(p.influenciadasSc)} sc à parte`),
    numeroCartao('Áreas completas', String(p.areasCompletas), 'cadastro, Av1–Av4, colheita e resultado'));
  if (p.roi) n.append(numeroCartao('ROI', p.roi.roi === null ? '—' : `${String(p.roi.roi).replace('.', ',')}×`, `${brl(p.roi.contribuicao)} de contribuição (${brl(p.roi.contribuicaoSc)}/sc)${p.roi.custoAnual === null ? ' · sem custo cadastrado' : ` · custo ${brl(p.roi.custoAnual)}`}`));
  main.append(n);
  main.append(secao('Metas', tabela(['Indicador', 'Meta', 'Realizado', '%', 'Peso', 'Pontos', ''], p.indicadores.map((i) => [
    `${i.nome}${i.incompletos ? ` · ${i.incompletos} incompleto(s)` : ''}`, `${num(i.alvo)}${i.metaPropria ? '' : ' (padrão)'}`, num(i.realizado), pct(i.pct), num(i.peso), String(i.pontos).replace('.', ','),
    ehGestor() ? botao('Meta', () => janela(`Meta · ${i.nome}`, [{ nome: 'alvo', rotulo: 'Meta', tipo: 'number', valor: i.alvo }, { nome: 'peso', rotulo: 'Peso no score', tipo: 'number', valor: i.peso }],
      (v) => api('/promotor/metas', { metodo: 'PUT', corpo: { safra: safraAtual(), usuarioId: p.usuario.id, indicador: i.indicador, alvo: v.alvo, peso: v.peso } }), 'Salvar'), 'botao vazado pequeno') : '',
  ]))));
  if (ranking?.length) {
    main.append(secao('Equipe', tabela(['Quem', 'Score', 'Vendas', 'Influenciadas', 'Vê R$?', ''], ranking.map((r) => [r.nome, String(r.score).replace('.', ','), `${num(r.vendas)} sc`, `${num(r.influenciadasSc)} sc`, r.veValores ? 'sim' : 'não',
      botao(r.veValores ? 'Ocultar R$' : 'Mostrar R$', async () => { await api(`/promotor/usuarios/${r.usuarioId}/valores`, { metodo: 'PATCH', corpo: { veValores: !r.veValores } }); desenhar(); }, 'botao vazado pequeno')]))));
  }
};

TELAS_CRM.mercado = async function telaMercado(main) {
  const m = await api(`/mercado?${qSafra()}`);
  main.append(cabecalho('Inteligência de mercado', `safra ${m.safra} · share em hectare, venda em saca`));
  const n = el('div', 'numeros');
  n.append(numeroCartao('Share na carteira', pct(m.penetracao.sharePct), `${m.penetracao.compraram} de ${m.penetracao.carteira} clientes compraram`),
    numeroCartao('Share na carteira acessada', pct(m.penetracao.shareAcessadaPct), `${m.penetracao.acessados} visitados em 12 meses`),
    numeroCartao('Espaços em branco', String(m.espacosEmBranco.length), 'sem negócio nem venda na safra'));
  main.append(n);
  const g = el('div', 'grade-2');
  g.append(secao('Marcas no campo (talhões do caderno)', m.campo ? tabela(['Marca', 'Área (ha)', 'Share'], m.campo.marcas.map((x) => [x.marca, num(x.areaHa ?? x.area_ha ?? 0), pct(x.share ?? x.pct)])) : vazio('Sem talhões com marca nesta safra.')));
  g.append(secao('Concorrência declarada pelos clientes', m.declarado.length ? tabela(['Marca', 'Clientes', 'Participação média'], m.declarado.map((d) => [d.marca, num(d.clientes), pct(d.participacaoMedia)])) : vazio('Nada declarado.')));
  g.append(secao('Perdas pelo motivo', m.perdas.length ? tabela(['Motivo', 'Negócios', 'Sacas'], m.perdas.map((p) => [p.motivo, num(p.negocios), p.sacas === null ? '—' : `${num(p.sacas)} sc`])) : vazio('Nenhuma perda registrada.')));
  g.append(secao('Oportunidades futuras (ponderado)', m.oportunidadesFuturas.length ? tabela(['Mês', 'Negócios', 'Sacas ponderadas'], m.oportunidadesFuturas.map((o) => [o.mes.split('-').reverse().join('/'), num(o.negocios), `${num(o.ponderadoSc)} sc`])) : vazio('Sem negócio com data futura.')));
  main.append(g);
  main.append(secao('Evolução', tabela(['Safra', 'Vendido', 'Bonificado', 'Clientes', 'Área da carteira'], m.evolucao.map((e) => [e.safra, e.vendidoSc === null ? '—' : `${num(e.vendidoSc)} sc`, e.bonificadoSc === null ? '—' : `${num(e.bonificadoSc)} sc`, e.clientes ?? '—', e.areaHa === null ? '—' : `${num(e.areaHa)} ha`]))));
  if (m.espacosEmBranco.length) main.append(secao('Espaços em branco', tabela(['Cliente', 'Área', 'Situação', 'Potencial'], m.espacosEmBranco.map((b) => [b.nome, b.hectares === null ? '—' : `${num(b.hectares)} ha`, b.situacao ?? '—', b.potencial ?? '—']))));
};
