// Telas do grupo Financeiro: contraprestação por componente e caixa com despesas.

const ROT_FONTE = { faturado: 'Faturado', a_faturar: 'A faturar', sem_pedido: 'Vendido sem pedido' };
const ROT_QUANDO = { fluxo: 'no fluxo do faturamento', bonus: 'bônus, após o fechamento', ciclo: 'após o fechamento do ciclo' };
const ROT_EST = { confirmado: '✓ confirmado', a_confirmar: '? a confirmar', nao_atingido: '○ não atingido', por_venda: '◐ por venda' };
const brlOu = (v, vazio = 'sem preço') => (v === null || v === undefined ? vazio : brl(v));

TELAS_CRM.contra = async function telaContra(main) {
  const c = await api(`/financeiro/contraprestacao?${qSafra()}`);
  main.append(cabecalho('Contraprestação', `safra ${safraAtual()} · cada linha usa o % que cumpre · teto ${num(c.teto)}%${c.fechada ? ' · safra fechada' : ''}`));
  const n = el('div', 'numeros');
  n.append(numeroCartao('Confirmado', brl(c.totais.confirmado), 'sobre o faturado'),
    numeroCartao('Projetado', brl(c.totais.projetado), 'faturado + a faturar + sem pedido'),
    numeroCartao('Potencial', brl(c.totais.potencial), 'depende de meta ou do gestor'),
    numeroCartao('Recebido', brl(c.totais.recebido), `a receber ${brl(c.totais.aReceber)}`));
  main.append(n);
  if (c.totais.semPreco.linhas) main.append(el('p', 'aviso', `${c.totais.semPreco.linhas} linha(s), ${num(c.totais.semPreco.sacas)} sc, sem preço: ficam fora da soma até ter preço (ou um preço de referência nas Regras da safra).`));
  if (c.meta.sc === null) main.append(el('p', 'aviso', 'Meta da safra não definida: os componentes de meta aparecem só como potencial. Defina em Regras da safra.'));

  const { caixa, atual } = abas('contra', [['componentes', 'Componentes'], ['linhas', 'Por linha']]);
  main.append(caixa);
  if (atual === 'componentes') {
    main.append(tabela(['Componente', '%', 'Quando é pago', 'Estado', 'Observação', ''], c.componentes.map((x) => {
      const mudar = ehGestor() ? botao('Ajustar', () => janela(x.nome, [
        { nome: 'pct', rotulo: '% do componente', tipo: 'number', valor: String(x.pct) },
        ...(x.tipo === 'manual' ? [{ nome: 'atingido', rotulo: 'Atingido?', opcoes: [['', 'A confirmar'], ['true', 'Sim'], ['false', 'Não']], valor: x.atingido === null ? '' : String(x.atingido), obrigatorio: false }] : []),
      ], (v) => api(`/financeiro/contraprestacao/componentes/${x.codigo}`, { metodo: 'PUT', corpo: {
        safra: safraAtual(), pct: Number(v.pct), ...(x.tipo === 'manual' ? { atingido: v.atingido === '' ? null : v.atingido === 'true' } : {}),
      } }), 'Salvar'), 'botao vazado pequeno') : '';
      return [x.nome, `${num(x.pct)}%`, ROT_QUANDO[x.quando], selo(ROT_EST[x.estado], x.estado === 'confirmado' ? 'feito' : x.estado === 'nao_atingido' ? 'ruim' : ''), x.nota ?? '', mudar];
    })));
    const pf = c.totais.porFonte;
    main.append(tabela(['Base', 'Sacas', 'Valor', 'Contraprestação projetada'], Object.entries(ROT_FONTE).map(([k, r]) => [r, num(pf[k].sacas), brl(pf[k].valor), brl(pf[k].projetado)])));
    main.append(el('p', 'sub', c.nota));
    return;
  }
  if (!c.linhas.length) { main.append(vazio('Nada faturado, em pedido ou vendido nesta safra.')); return; }
  const cods = c.componentes.map((x) => x.codigo);
  main.append(tabela(['Base', 'Cliente', 'Produto', 'NF / pedido', 'Data', 'Sacas', 'Valor', ...c.componentes.map((x) => x.nome.split(' ')[0] === 'Meta' ? x.nome.replace('Meta ', 'M') : x.nome.split(' ')[0]), '%', 'Confirmado', 'Projetado', 'Pagamento'],
    c.linhas.map((l) => [ROT_FONTE[l.fonte], l.produtor, l.cultivar, l.nf ?? l.numeroSap ?? '—', l.data ? dia(l.data) : '—', num(l.sacas),
      l.estimativa && l.valor !== null ? el('span', 'sub', `≈ ${brl(l.valor)}`) : brlOu(l.valor), ...cods.map((k) => l.componentes[k]),
      `${String(l.pct).replace('.', ',')}%`, brlOu(l.confirmado, '—'), brlOu(l.projetado, '—'), l.pagamento ? dia(l.pagamento) : '—'])));
  main.append(el('p', 'sub', '≈ é valor estimado (preço médio da venda do cliente ou preço de referência). ✓ confirmado · ? a confirmar · ◐ por venda · ○ não atingido.'));
};

/* --------------------------------------------------------------------- caixa */

const ROT_STATUS_CX = { previsto: 'Previsto', recebido: 'Recebido', atrasado: 'Atrasado', conferir: 'Conferir' };
const mesTxt = (m) => { const [a, mm] = m.split('-'); return `${['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][Number(mm) - 1]}/${a.slice(2)}`; };

TELAS_CRM.caixa = async function telaCaixa(main) {
  estado.caixaAno ??= new Date().getFullYear();
  const ano = estado.caixaAno;
  const cx = await api(`/financeiro/caixa?de=${ano}-01-01&ate=${ano}-12-31`);
  const anoSel = el('select');
  [ano - 1, ano, ano + 1].forEach((a) => { const o = el('option', null, String(a)); o.value = a; anoSel.append(o); });
  anoSel.value = ano; anoSel.onchange = () => { estado.caixaAno = Number(anoSel.value); desenhar(); };
  const acoes = ehGestor() ? [
    botao('Recebimento', () => janela('Lançar recebimento', [
      { nome: 'data', rotulo: 'Data', tipo: 'date' }, { nome: 'valor', rotulo: 'Valor (R$)', tipo: 'number' },
      { nome: 'descricao', rotulo: 'Descrição' }, { nome: 'origem', rotulo: 'Origem', opcoes: [['contraprestacao', 'Contraprestação'], ['revenda', 'Revenda (estoque próprio)'], ['outro', 'Outro']] },
      { nome: 'nf', rotulo: 'NF de referência', obrigatorio: false },
    ], (v) => api('/financeiro/recebimentos', { metodo: 'POST', corpo: { ...v, valor: Number(v.valor), safra: safraAtual(), nf: v.nf || undefined } }), 'Lançar'), 'botao vazado'),
    botao('Despesa', () => janela('Lançar despesa', [
      { nome: 'data', rotulo: 'Data', tipo: 'date' }, { nome: 'descricao', rotulo: 'Descrição' }, { nome: 'categoria', rotulo: 'Categoria', dica: 'Estrutura, Veículos, Marketing…' },
      { nome: 'centroCusto', rotulo: 'Centro de custo', obrigatorio: false, dica: 'AgroLodo › Operação Comercial › Nome' },
      { nome: 'valor', rotulo: 'Valor (R$) · vazio = a confirmar', tipo: 'number', obrigatorio: false },
      { nome: 'recorrencia', rotulo: 'Recorrência', opcoes: [['nenhuma', 'Nenhuma'], ['mensal', 'Mensal'], ['anual', 'Anual']] },
      { nome: 'recorrenteAte', rotulo: 'Recorrente até', tipo: 'date', obrigatorio: false },
    ], (v) => api('/financeiro/despesas', { metodo: 'POST', corpo: { ...v, valor: v.valor === '' ? null : Number(v.valor), recorrenteAte: v.recorrenteAte || undefined, centroCusto: v.centroCusto || undefined } }), 'Lançar')),
  ] : [];
  main.append(cabecalho('Caixa e despesas', `${ano} · a receber, recebido, despesas e saldo`, [anoSel, ...acoes]));
  const n = el('div', 'numeros');
  n.append(numeroCartao('A receber', brl(cx.totais.aReceber)), numeroCartao('Recebido', brl(cx.totais.recebido)),
    numeroCartao('Despesas', brl(cx.totais.despesas), cx.totais.despesasAConfirmar ? `${cx.totais.despesasAConfirmar} sem valor (a confirmar)` : undefined),
    numeroCartao('Saldo', brl(cx.totais.saldo)));
  main.append(n);

  const { caixa, atual } = abas('caixa', [['mes', 'Projeção mensal'], ['receber', 'A receber'], ['despesas', 'Despesas'], ['recebimentos', 'Recebimentos']]);
  main.append(caixa);
  if (atual === 'mes') {
    main.append(tabela(['Mês', 'A receber', 'Recebido', 'Despesas', 'Saldo do mês', 'Acumulado'], cx.meses.map((m) => [mesTxt(m.mes), brl(m.aReceber), brl(m.recebido), brl(m.despesas), brl(m.saldo), brl(m.acumulado)])));
  } else if (atual === 'receber') {
    if (!cx.aReceber.length) main.append(vazio('Nada a receber no período: a contraprestação aparece aqui quando há NF no relatório oficial.'));
    else main.append(tabela(['Pagamento', 'Safra', 'NFs', 'Previsto', 'Recebido no mês', 'Status'], cx.aReceber.map((a) => [dia(a.data), a.safra, a.nfs.join(', ') || '—', brl(a.valor), brl(a.recebido),
      selo(ROT_STATUS_CX[a.status], a.status === 'recebido' ? 'feito' : a.status === 'atrasado' || a.status === 'conferir' ? 'ruim' : '')])));
  } else if (atual === 'despesas') {
    if (!cx.despesas.length) main.append(vazio('Nenhuma despesa no período.'));
    else main.append(tabela(['Data', 'Descrição', 'Categoria', 'Centro de custo', 'Valor', 'Recorrência', ''], cx.despesas.map((d) => [dia(d.data), d.descricao, d.categoria, d.centroCusto ?? '—',
      d.aConfirmar ? selo('a confirmar') : brl(d.valor), d.recorrencia === 'nenhuma' ? '—' : d.recorrencia,
      ehGestor() ? botao('Cancelar', () => janela(`Cancelar ${d.descricao}`, [{ nome: 'motivo', rotulo: 'Motivo' }],
        (v) => api(`/financeiro/despesas/${d.id}/cancelar`, { metodo: 'POST', corpo: v }), 'Cancelar despesa'), 'botao vazado pequeno') : ''])));
  } else {
    if (!cx.recebimentos.length) main.append(vazio('Nenhum recebimento lançado no período.'));
    else main.append(tabela(['Data', 'Descrição', 'Origem', 'NF', 'Valor', 'Por', ''], cx.recebimentos.map((r) => [dia(r.data), r.descricao, r.origem, r.nf ?? '—', brl(r.valor), r.por ?? '—',
      ehGestor() ? botao('Cancelar', () => janela(`Cancelar ${r.descricao}`, [{ nome: 'motivo', rotulo: 'Motivo' }],
        (v) => api(`/financeiro/recebimentos/${r.id}/cancelar`, { metodo: 'POST', corpo: v }), 'Cancelar recebimento'), 'botao vazado pequeno') : ''])));
  }
  main.append(el('p', 'sub', cx.nota));
};
