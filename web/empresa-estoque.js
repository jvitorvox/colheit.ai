// Tela Estoques: estoque de canal (sell-in → sell-out) e estoque próprio da franquia.

const ROT_SIT_AQ = { faturado: 'Coberta pelo faturado', futuro: 'Vinculada ao estoque futuro', parcial: 'Cobertura parcial', pendente: 'Aquisição pendente' };
const ROT_ETAPA_AQ = { prevista: 'Compra prevista', pedido: 'Pedido lançado', faturado: 'Faturado', recebido: 'Recebido' };

async function estoqueCanal(main) {
  const pos = await api(`/estoque/canal?${qSafra()}`);
  const acoes = ehGestor() ? [botao('Registrar estoque', async () => {
    const canais = (await api('/comercial/parceiros?tipo=canal'));
    janela('Estoque do canal (sell-in)', [
      { nome: 'canalId', rotulo: 'Canal', opcoes: canais.map((c) => [c.id, c.nome]) },
      { nome: 'cultivar', rotulo: 'Híbrido' }, { nome: 'sacas', rotulo: 'Sacas', tipo: 'number' },
      { nome: 'data', rotulo: 'Data', tipo: 'date', obrigatorio: false }, { nome: 'observacao', rotulo: 'Observação', obrigatorio: false },
    ], (v) => api('/estoque/canal/entradas', { metodo: 'POST', corpo: { ...v, sacas: Number(v.sacas), safra: safraAtual(), data: v.data || undefined, observacao: v.observacao || undefined } }), 'Registrar');
  }, 'botao vazado')] : [];
  const barra = el('div', 'filtros'); acoes.forEach((a) => barra.append(a)); main.append(barra);
  if (!pos.canais.length) { main.append(vazio('Nenhum estoque de canal nem pedido de canal nesta safra.')); main.append(el('p', 'sub', pos.nota)); return; }
  for (const c of pos.canais) {
    main.append(secao(`${c.canal} · saldo ${num(c.saldo)} sc`,
      tabela(['Híbrido', 'Pedido do canal', 'Faturado', 'Atribuído a clientes', 'Estoque registrado', 'Sell-out', 'Saldo', 'Não explicado', 'Subir pedido'],
        c.produtos.map((p) => [p.cultivar, num(p.pedido), num(p.faturado), num(p.atribuido), num(p.entrada), num(p.baixado), el('b', null, num(p.saldo)),
          p.naoExplicado ? selo(`${num(p.naoExplicado)} sc`, 'ruim') : '—', p.subirPedido ? selo(`${num(p.subirPedido)} sc`, 'ruim') : '—']))));
  }
  const ents = await api(`/estoque/canal/entradas?${qSafra()}`);
  if (ents.length) {
    main.append(secao('Entradas e baixas (mais antiga sai primeiro)', tabela(['Data', 'Canal', 'Híbrido', 'Sacas', 'Saldo', 'Origem', 'Baixas', ''], ents.map((e) => [
      dia(e.data), e.canal, e.cultivar, num(e.sacas), num(e.saldo), e.origem === 'pedido_cia' ? `pedido ${e.numeroSap}` : 'manual',
      e.baixas.filter((b) => !b.cancelada).map((b) => `${b.codigo} ${b.produtor} ${num(b.sacas)} sc`).join(' · ') || '—',
      ehGestor() && e.saldo === e.sacas ? botao('Cancelar', () => janela('Cancelar entrada', [{ nome: 'motivo', rotulo: 'Motivo' }],
        (v) => api(`/estoque/canal/entradas/${e.id}/cancelar`, { metodo: 'POST', corpo: v }), 'Cancelar entrada'), 'botao vazado pequeno') : '',
    ]))));
  }
  main.append(el('p', 'sub', pos.nota));
}

async function estoqueProprioTela(main) {
  const e = await api(`/estoque/proprio?${qSafra()}`);
  const acoes = ehGestor() ? [botao('Lançar aquisição', () => janela('Aquisição da franquia', [
    { nome: 'cultivar', rotulo: 'Híbrido' }, { nome: 'sacas', rotulo: 'Sacas', tipo: 'number' },
    { nome: 'etapa', rotulo: 'Etapa', opcoes: Object.entries(ROT_ETAPA_AQ) },
    { nome: 'faturadoSc', rotulo: 'Sacas faturadas', tipo: 'number', obrigatorio: false },
    { nome: 'numeroSap', rotulo: 'Nº do pedido na companhia', obrigatorio: false, dica: 'o mesmo número do relatório liga as duas' },
    { nome: 'precoSc', rotulo: 'Preço por saca', tipo: 'number', obrigatorio: false },
  ], (v) => api('/estoque/proprio/aquisicoes', { metodo: 'POST', corpo: { ...v, safra: safraAtual(), sacas: Number(v.sacas), faturadoSc: v.faturadoSc === '' ? undefined : Number(v.faturadoSc), precoSc: v.precoSc === '' ? undefined : Number(v.precoSc), numeroSap: v.numeroSap || undefined } }), 'Lançar'), 'botao vazado')] : [];
  const barra = el('div', 'filtros'); acoes.forEach((a) => barra.append(a)); main.append(barra);
  const t = e.totais;
  const n = el('div', 'numeros');
  n.append(numeroCartao('Comprado', `${num(t.comprado)} sc`, `faturado ${num(t.faturado)} sc`), numeroCartao('Destinado', `${num(t.destinado)} sc`),
    numeroCartao('A comercializar', `${num(t.aComercializar)} sc`, `efetivo ${num(t.saldoEfetivo)} · futuro ${num(t.saldoFuturo)}`),
    numeroCartao('Preciso comprar', `${num(t.precisoComprar)} sc`, t.prevista ? `${num(t.prevista)} sc em compra prevista` : undefined),
    numeroCartao('Comercializado', t.pctComercializado === null ? '—' : `${num(t.pctComercializado)}%`, t.avisoPct ?? undefined));
  main.append(n);
  if (e.candidatos.length) {
    main.append(secao('Pedido oficial parecido para ligar', tabela(['Híbrido', 'Pedido', 'Comprador', 'Sacas', 'Faturado', ''], e.candidatos.map((c) => [
      c.cultivar, c.numeroSap, c.comprador ?? '—', num(c.sacas), num(c.faturado),
      ehGestor() ? botao('É esta aquisição', async () => { await api(`/estoque/proprio/aquisicoes/${c.aquisicaoId}`, { metodo: 'PATCH', corpo: { pedidoCiaId: c.pedidoCiaId } }); desenhar(); }, 'botao vazado pequeno') : '',
    ]))));
  }
  if (!e.produtos.length) { main.append(vazio('Nenhuma aquisição nem destinação nesta safra.')); main.append(el('p', 'sub', e.nota)); return; }
  main.append(secao('Por híbrido', tabela(['Híbrido', 'Comprado', 'Faturado', 'Destinado', 'Saldo efetivo', 'Saldo futuro', 'Preciso comprar', 'Prevista', '% comercializado'],
    e.produtos.map((p) => [p.cultivar, num(p.comprado), num(p.faturado), num(p.destinado), num(p.saldoEfetivo), num(p.saldoFuturo),
      p.precisoComprar ? selo(`${num(p.precisoComprar)} sc`, 'ruim') : '0', num(p.prevista), p.pctComercializado === null ? '—' : `${num(p.pctComercializado)}%`]))));
  main.append(secao('Aquisições', tabela(['Data', 'Híbrido', 'Sacas', 'Faturado', 'Etapa', 'Pedido', ''], e.aquisicoes.map((a) => [
    dia(a.data), a.cultivar, num(a.sacas), num(a.faturado), selo(ROT_ETAPA_AQ[a.etapa], a.etapa === 'prevista' ? '' : 'feito'), a.pedidoNumero ?? a.numeroSap ?? '—',
    ehGestor() ? botao('Cancelar', () => janela('Cancelar aquisição', [{ nome: 'motivo', rotulo: 'Motivo' }], (v) => api(`/estoque/proprio/aquisicoes/${a.id}/cancelar`, { metodo: 'POST', corpo: v }), 'Cancelar'), 'botao vazado pequeno') : '',
  ]))));
  if (e.destinacoes.length) {
    main.append(secao('Destinações (revenda da franquia)', tabela(['Data', 'Código', 'Cliente', 'Híbrido', 'Sacas', 'Do faturado', 'Do futuro', 'Situação'], e.destinacoes.map((d) => [
      dia(d.data), d.codigo, d.produtor, d.cultivar, num(d.sacas), num(d.coberturaEfetivo), num(d.coberturaFuturo),
      selo(ROT_SIT_AQ[d.situacao], d.situacao === 'pendente' || d.situacao === 'parcial' ? 'ruim' : 'feito'),
    ]))));
  }
  main.append(el('p', 'sub', e.nota));
}

TELAS_CRM.estoque = async function telaEstoque(main) {
  const { caixa, atual } = abas('estoque', [['canal', 'Estoque de canal'], ['proprio', 'Estoque próprio']]);
  main.append(cabecalho('Estoques', `safra ${safraAtual()} · nada fica negativo: o que falta vira "preciso comprar" ou "subir pedido"`), caixa);
  if (atual === 'canal') await estoqueCanal(main); else await estoqueProprioTela(main);
};
