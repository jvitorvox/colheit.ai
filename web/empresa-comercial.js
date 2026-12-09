// Console da empresa — núcleo comercial do CRM de franquia (protótipo).
//
// Três telas: Negócios (com o lançamento de venda e as sugestões de vínculo),
// Gestão de carteira e Ajustes de CRM. Usa os utilitários de empresa.js
// (el, api, tabela, janela, cabecalho…), que são globais.

const sc = (n) => (n === null || n === undefined ? '—' : `${num(n)} sc`);
const pctTxt = (p) => (p === null || p === undefined ? '' : ` · ${String(p).replace('.', ',')}%`);
const ROTULO_MOV = { venda: 'Venda', gd: 'Venda GD', bonificacao: 'Bonificado', sellout: 'Sell-out' };

async function opcoesComerciais() {
  const [produtores, canais, estagios] = await Promise.all([
    api('/cadastro/produtores'),
    api('/comercial/parceiros?tipo=canal'),
    api('/comercial/estagios'),
  ]);
  return { produtores, canais, estagios };
}

/* --------------------------------------------------------------- negócios */

async function telaNegocios(main) {
  const safra = encodeURIComponent(safraAtual());
  const segs = (await api(`/planejamento/segmentos?safra=${safra}`).catch(() => ({ segmentos: [] }))).segmentos.filter((x) => x.ativo);
  if (estado.segmentoNegocios && !segs.some((x) => x.id === estado.segmentoNegocios)) estado.segmentoNegocios = '';
  const { linhas, indicadores: ind } = await api(`/comercial/negocios?safra=${safra}${estado.segmentoNegocios ? `&segmentoId=${estado.segmentoNegocios}` : ''}`);

  const novo = el('button', 'botao vazado', 'Novo negócio');
  novo.onclick = () => janelaNegocio();
  const venda = el('button', 'botao', 'Lançar venda');
  venda.onclick = () => janelaVenda();
  const canal = el('button', 'botao vazado', 'Novo canal');
  canal.onclick = () => janelaCanal();
  main.append(cabecalho('Negócios', `safra ${safraAtual()} · toda possibilidade real de venda, com ou sem pedido`,
    [...(segs.length ? [(() => { const f = el('select'); [['', 'Todos os segmentos'], ...segs.map((x) => [x.id, x.nome])].forEach(([v, r]) => { const o = el('option', null, r); o.value = v; f.append(o); });
      f.value = estado.segmentoNegocios ?? ''; f.onchange = () => { estado.segmentoNegocios = f.value; desenhar(); }; return f; })()] : []), canal, novo, venda]));

  const n = el('div', 'numeros');
  n.append(
    numeroCartao('Em aberto', num(ind.abertos)),
    numeroCartao('Volume em jogo', sc(ind.volumeEmJogo)),
    numeroCartao('Ponderado', sc(ind.ponderado), 'volume × probabilidade'),
    numeroCartao('Data vencida', num(ind.vencidos), ind.semData ? `${ind.semData} sem data` : null),
  );
  main.append(n);

  if (!linhas.length) {
    main.append(el('p', 'vazio', 'Nenhum negócio nesta safra. Abra um ou lance uma venda.'));
    return;
  }
  main.append(tabela(
    ['Código', 'Cliente', 'Produto', 'Volume', 'Prob.', 'Estágio', 'Fechar até', 'Vendido', ''],
    linhas.map((x) => {
      const editar = el('button', 'botao vazado pequeno', x.aberto ? 'Editar' : 'Ver');
      editar.onclick = (ev) => { ev.stopPropagation(); x.aberto ? janelaEditarNegocio(x) : verNegocio(x.id); };
      const data = el('span', x.vencido ? 'selo ruim' : null, dia(x.fecharAte));
      return [
        x.codigo, x.produtor, x.cultivar ?? '—', sc(x.volume), `${x.probabilidade}%`,
        el('span', x.estagio === 'fechado' ? 'selo feito' : x.aberto ? 'selo' : 'selo ruim', x.estagioNome),
        data, x.vinculadoSc ? sc(x.vinculadoSc) : '—', editar,
      ];
    }),
    (i) => verNegocio(linhas[i].id),
  ));
}

async function verNegocio(id) {
  const n = await api(`/comercial/negocios/${id}`);
  const d = $('#janela');
  d.replaceChildren(el('h3', null, `${n.codigo} — ${n.produtor}`));
  d.append(el('p', 'sub', `${n.cultivar ?? 'sem produto'} · ${sc(n.volume)} · ${n.estagioNome} · ${n.probabilidade}%`));
  if (n.movimentacoes.length) {
    d.append(el('p', 'rotulo', 'Lançamentos'));
    d.append(tabela(['', 'Tipo', 'Sacas', 'Data', 'Situação'], n.movimentacoes.map((m) => [
      m.codigo, ROTULO_MOV[m.tipo] + (m.motivoBonif ? ` · ${m.motivoBonif}` : ''), sc(m.sacas), dia(m.data),
      m.canceladaEm ? el('span', 'selo ruim', `cancelada: ${m.motivoCancelamento}`) : 'ativa',
    ])));
  }
  d.append(el('p', 'rotulo', 'Histórico'));
  d.append(tabela(['Quando', 'Campo', 'De', 'Para', 'Origem'], n.historico.map((h) => [
    new Date(h.em).toLocaleString('pt-BR'), h.campo, h.de ?? '—', h.para ?? '—', h.origem,
  ])));
  const fim = el('div', 'fim');
  const fechar = el('button', 'botao pequeno', 'Fechar');
  fechar.onclick = () => d.close();
  fim.append(fechar);
  d.append(fim);
  d.showModal();
}

async function janelaNegocio() {
  const { produtores, canais, estagios } = await opcoesComerciais();
  if (!produtores.length) { alerta('Cadastre um produtor antes.'); return; }
  janela('Novo negócio', [
    { nome: 'produtorId', rotulo: 'Cliente', opcoes: produtores.map((p) => [p.id, p.nome]) },
    { nome: 'cultivar', rotulo: 'Híbrido', dica: 'FS695', obrigatorio: false },
    { nome: 'canalId', rotulo: 'Canal', opcoes: [['', '—'], ...canais.map((c) => [c.id, c.nome])], obrigatorio: false },
    { nome: 'estagio', rotulo: 'Estágio',
      opcoes: estagios.filter((e) => e.aberto).map((e) => [e.codigo, `${e.nome} (${e.probabilidade}%)`]),
      valor: 'identificada' },
    { nome: 'volPotencial', rotulo: 'Volume potencial (sc)', tipo: 'number', obrigatorio: false },
    { nome: 'volProvavel', rotulo: 'Volume provável (sc)', tipo: 'number', obrigatorio: false },
    { nome: 'fecharAte', rotulo: 'Data para fechar', tipo: 'date', obrigatorio: false },
  ], (v) => api('/comercial/negocios', { metodo: 'POST', corpo: {
    ...v, safra: safraAtual(), canalId: v.canalId || null, cultivar: v.cultivar || null,
    volPotencial: v.volPotencial || null, volProvavel: v.volProvavel || null, fecharAte: v.fecharAte || null,
  } }), 'Abrir');
}

async function janelaEditarNegocio(n) {
  const estagios = await api('/comercial/estagios');
  janela(`${n.codigo} — ${n.produtor}`, [
    { nome: 'estagio', rotulo: 'Estágio (Fechado exige venda vinculada)',
      opcoes: estagios.map((e) => [e.codigo, e.nome]), valor: n.estagio },
    { nome: 'volProvavel', rotulo: 'Volume provável (sc)', tipo: 'number', valor: n.volProvavel ?? '', obrigatorio: false },
    { nome: 'probabilidade', rotulo: 'Probabilidade % (em branco: a do estágio)', tipo: 'number',
      valor: n.probabilidadeInformada ? n.probabilidade : '', obrigatorio: false },
    { nome: 'fecharAte', rotulo: 'Data para fechar', tipo: 'date', valor: n.fecharAte ?? '', obrigatorio: false },
    { nome: 'motivo', rotulo: 'Motivo (obrigatório para Perdido e Suspenso)', tipo: 'textarea', obrigatorio: false },
  ], (v) => api(`/comercial/negocios/${n.id}`, { metodo: 'PATCH', corpo: {
    estagio: v.estagio, volProvavel: v.volProvavel || null,
    probabilidade: v.probabilidade === '' ? null : Number(v.probabilidade),
    fecharAte: v.fecharAte || null, ...(v.motivo ? { motivo: v.motivo } : {}),
  } }), 'Salvar');
}

const janelaCanal = () => janela('Novo canal', [
  { nome: 'nome', rotulo: 'Nome', dica: '3 Tentos, C-Vale, Venda direta…' },
  { nome: 'generico', rotulo: 'Canal genérico?', opcoes: [['nao', 'Não'], ['sim', 'Sim (venda direta)']] },
], (v) => api('/comercial/parceiros', { metodo: 'POST',
  corpo: { tipo: 'canal', nome: v.nome, generico: v.generico === 'sim' } }), 'Cadastrar');

/**
 * Lançar venda. Com negócio escolhido, o negócio fecha sozinho. Sem negócio, a
 * API devolve as sugestões — e a tela pergunta, em vez de vincular por conta.
 */
async function janelaVenda(pre) {
  if (typeof janelaLancamento === 'function') return janelaLancamento(pre);
  const { produtores, canais } = await opcoesComerciais();
  if (!produtores.length) { alerta('Cadastre um produtor antes.'); return; }
  const abertos = (await api(`/comercial/negocios?safra=${encodeURIComponent(safraAtual())}&aberto=true`)).linhas;
  let resposta = null;
  janela('Lançar venda', [
    { nome: 'produtorId', rotulo: 'Cliente', opcoes: produtores.map((p) => [p.id, p.nome]) },
    { nome: 'tipo', rotulo: 'Tipo', opcoes: [['venda', 'Comercial'], ['gd', 'Venda GD'],
      ['bonificacao', 'Bonificado'], ['rnc', 'Bonificado · RNC'], ['sellout', 'Sell-out (estoque do canal)']] },
    { nome: 'cultivar', rotulo: 'Híbrido', dica: 'FS695' },
    { nome: 'sacas', rotulo: 'Sacas', tipo: 'number' },
    { nome: 'canalId', rotulo: 'Canal', opcoes: [['', '—'], ...canais.map((c) => [c.id, c.nome])], obrigatorio: false },
    { nome: 'precoSc', rotulo: 'R$/saco', tipo: 'number', obrigatorio: false },
    { nome: 'negocioId', rotulo: 'Somar a um negócio já aberto?',
      opcoes: [['', 'Venda nova'], ...abertos.map((n) => [n.id, `${n.codigo} · ${n.produtor} · ${n.cultivar ?? '—'} · ${sc(n.volume)}`])],
      obrigatorio: false },
  ], async (v) => {
    const corpo = {
      safra: safraAtual(), produtorId: v.produtorId, cultivar: v.cultivar, sacas: Number(v.sacas),
      tipo: v.tipo === 'rnc' ? 'bonificacao' : v.tipo, rnc: v.tipo === 'rnc',
      canalId: v.canalId || null, precoSc: v.precoSc || null, negocioId: v.negocioId || null,
      clienteId: crypto.randomUUID(),
    };
    try {
      resposta = await api('/comercial/movimentacoes', { metodo: 'POST', corpo });
    } catch (e) {
      if (!/confirme para lançar de novo/.test(e.message) || !confirm(`${e.message}\n\nLançar mesmo assim?`)) throw e;
      resposta = await api('/comercial/movimentacoes', { metodo: 'POST', corpo: { ...corpo, confirmarDuplicada: true } });
    }
  }, 'Lançar');

  // Depois que a janela fecha e a tela redesenha, pergunta o que ficou em aberto.
  const d = $('#janela');
  d.addEventListener('close', function depois() {
    d.removeEventListener('close', depois);
    if (!resposta) return;
    setTimeout(() => {
      if (resposta.sugestoes?.length) janelaSugestoes(resposta);
      else if (resposta.saldoEmAberto > 0) janelaSaldo(resposta);
    }, 50);
  });
}

function janelaSugestoes(r) {
  const d = $('#janela');
  const m = r.movimentacao;
  d.replaceChildren(el('h3', null, `${m.codigo} lançada`),
    el('p', 'sub', `${m.produtor} · ${sc(m.sacas)} ${m.cultivar}. Há negócio aberto que pode ser esta venda:`));
  r.sugestoes.forEach((s) => {
    const linha = el('div', 'cartao');
    const outro = s.tipo === 'outro_cliente';
    linha.append(el('p', null, `${s.negocio.codigo} · ${s.negocio.produtor} · ${s.negocio.cultivar ?? '—'} · ${sc(s.negocio.volume)}`
      + (outro ? ' — outro cliente, mesmo canal e volume' : '')));
    const b = el('button', 'botao pequeno', outro ? 'É deste cliente: corrigir e fechar' : 'Vincular e fechar');
    b.onclick = async () => {
      const v = await api(`/comercial/negocios/${s.negocio.id}/vincular`, { metodo: 'POST',
        corpo: { movimentacaoIds: [m.id], corrigirCliente: outro } });
      d.close();
      if (v.faltaSc > 0) janelaSaldo({ negocio: v.negocio, saldoEmAberto: v.faltaSc });
      else await desenhar();
    };
    linha.append(b);
    d.append(linha);
  });
  const fim = el('div', 'fim');
  const nao = el('button', 'botao vazado pequeno', 'É outra venda');
  nao.onclick = () => { d.close(); desenhar(); };
  fim.append(nao);
  d.append(fim);
  d.showModal();
}

function janelaSaldo(r) {
  const d = $('#janela');
  d.replaceChildren(el('h3', null, `${r.negocio.codigo} fechado`),
    el('p', 'sub', `A venda ficou ${sc(r.saldoEmAberto)} abaixo do negócio. O restante continua em aberto?`));
  const fim = el('div', 'fim');
  const encerrar = el('button', 'botao vazado pequeno', 'Encerrar o restante');
  encerrar.onclick = () => { d.close(); desenhar(); };
  const manter = el('button', 'botao pequeno', 'Manter saldo como oportunidade');
  manter.onclick = async () => {
    await api(`/comercial/negocios/${r.negocio.id}/manter-saldo`, { metodo: 'POST' });
    d.close(); await desenhar();
  };
  fim.append(encerrar, manter);
  d.append(fim);
  d.showModal();
}

/* ------------------------------------------------------ Gestão de carteira */

async function telaGestaoCarteira(main) {
  const safra = encodeURIComponent(safraAtual());
  const filtro = estado.filtroCarteira ?? '';
  const c = await api(`/comercial/carteira?safra=${safra}${filtro}`);

  const sem = el('button', filtro.includes('sem_pedido') ? 'botao' : 'botao vazado', 'Só sem pedido');
  sem.onclick = () => { estado.filtroCarteira = filtro.includes('sem_pedido') ? '' : '&situacao=sem_pedido'; desenhar(); };
  main.append(cabecalho('Gestão de carteira', `safra ${safraAtual()} · ${c.nota}`, [sem]));

  const t = c.totais;
  const n = el('div', 'numeros');
  n.append(
    numeroCartao('Total', sc(t.total), 'vendido + bonificado'),
    numeroCartao('Vendido', sc(t.vendido), `${pctTxt(t.pct.vendido).slice(3) || '—'} do total`),
    numeroCartao('Em carteira (pedido)', sc(t.pedido), pctTxt(t.pct.pedido).slice(3) || null),
    numeroCartao('Faturado', sc(t.faturado), pctTxt(t.pct.faturado).slice(3) || null),
    numeroCartao('Sem pedido', sc(t.semPedido), 'produto a produto'),
  );
  main.append(n);

  if (!c.clientes.length) { main.append(el('p', 'vazio', 'Nenhuma venda nesta safra.')); return; }

  const COLS = ['Total', 'Vendido', 'Bonificado', 'Em carteira', 'Faturado', 'Sem pedido', 'A faturar'];
  const celulas = (x) => [
    sc(x.total), sc(x.vendido) + pctTxt(x.pct?.vendido), sc(x.bonificado) + pctTxt(x.pct?.bonificado),
    sc(x.pedido) + pctTxt(x.pct?.pedido), sc(x.faturado) + pctTxt(x.pct?.faturado),
    sc(x.semPedido) + pctTxt(x.pct?.semPedido), sc(x.aFaturar) + pctTxt(x.pct?.aFaturar),
  ];

  const cartao = el('div', 'cartao');
  cartao.append(el('p', 'rotulo', 'Por cliente — clique para abrir os produtos'));
  const abertos = estado.carteiraAberta ?? (estado.carteiraAberta = new Set());
  const linhas = [];
  const chaves = [];
  c.clientes.forEach((cl) => {
    linhas.push([el('b', null, cl.produtor), ...celulas(cl)]);
    chaves.push(cl.produtorId);
    if (abertos.has(cl.produtorId)) {
      cl.produtos.forEach((p) => {
        linhas.push([`↳ ${p.cultivar}${p.gdAutomatica ? ' · GD' : ''}${p.sellout ? ` · sell-out ${num(p.sellout)}` : ''}`, ...celulas(p)]);
        chaves.push(null);
      });
    }
  });
  cartao.append(tabela(['Cliente', ...COLS], linhas, (i) => {
    const k = chaves[i];
    if (!k) return;
    if (abertos.has(k)) abertos.delete(k); else abertos.add(k);
    desenhar();
  }));
  main.append(cartao);

  const h = el('div', 'cartao');
  h.append(el('p', 'rotulo', 'Por híbrido'));
  h.append(tabela(['Híbrido', ...COLS],
    [...c.hibridos.map((x) => [x.cultivar, ...celulas(x)]), [el('b', null, 'Total'), ...celulas(t)]]));
  main.append(h);
}

/* ---------------------------------------------------------- Ajustes de CRM */

const ROTULO_ACAO = {
  vincular_e_fechar: 'Vincular e fechar', nao_e_a_mesma: 'Não é a mesma',
  registrar_venda: 'Registrar venda', reabrir: 'Reabrir', marcar_perdido: 'Marcar como perdido',
  manter_saldo: 'Manter saldo', encerrar_restante: 'Encerrar o restante',
  cancelar_uma: 'Cancelar a segunda', nao_e_duplicada: 'Não é duplicada',
  encerrar_duplicado: 'Encerrar este (duplicado)', juntar_aqui: 'Juntar a venda aqui',
  corrigir_cliente: 'Corrigir cliente e fechar', nao_e_esta: 'Não é esta venda',
  conciliar: 'Dizer de quem é', lancar_pedido: 'Lançar pedido',
};

async function telaAjustes(main) {
  const a = await api(`/comercial/ajustes?safra=${encodeURIComponent(safraAtual())}`);
  main.append(cabecalho('Ajustes de CRM', `safra ${safraAtual()} · nada muda sozinho: cada item espera a sua decisão`));
  if (!a.itens.length) { main.append(el('p', 'vazio', 'Nada a ajustar. Vendas e negócios batem.')); return; }

  const descartar = (i, motivo) => api('/comercial/ajustes/descartar', { metodo: 'POST',
    corpo: { regra: i.regra, chave: i.chave, motivo } });
  const executar = {
    vincular_e_fechar: (i) => api(`/comercial/negocios/${i.negocioId}/vincular`, { metodo: 'POST',
      corpo: { movimentacaoIds: [i.movimentacaoId] } }),
    nao_e_a_mesma: (i) => descartar(i, 'não é a mesma'),
    nao_e_duplicada: (i) => descartar(i, 'não é duplicada'),
    encerrar_restante: (i) => descartar(i, 'restante encerrado'),
    manter_saldo: (i) => api(`/comercial/negocios/${i.negocioId}/manter-saldo`, { metodo: 'POST' }),
    reabrir: (i) => api(`/comercial/negocios/${i.negocioId}`, { metodo: 'PATCH', corpo: { estagio: 'negociacao', origem: 'ajuste' } }),
    marcar_perdido: (i) => api(`/comercial/negocios/${i.negocioId}`, { metodo: 'PATCH',
      corpo: { estagio: 'perdido', motivo: 'venda cancelada', origem: 'ajuste' } }),
    cancelar_uma: (i) => api(`/comercial/movimentacoes/${i.movimentacaoIds[1]}/cancelar`, { metodo: 'POST',
      corpo: { motivo: 'duplicada (Ajustes de CRM)' } }),
    registrar_venda: () => janelaVenda(),
    encerrar_duplicado: (i) => api(`/comercial/negocios/${i.negocioId}`, { metodo: 'PATCH',
      corpo: { estagio: 'suspenso', motivo: 'duplicado (Ajustes de CRM)', origem: 'ajuste' } }),
    juntar_aqui: (i) => api(`/comercial/negocios/${i.negocioId}/vincular`, { metodo: 'POST', corpo: { movimentacaoIds: [i.movimentacaoId] } }),
    corrigir_cliente: (i) => api(`/comercial/negocios/${i.negocioId}/vincular`, { metodo: 'POST', corpo: { movimentacaoIds: [i.movimentacaoId], corrigirCliente: true } }),
    conciliar: async (i) => {
      const produtores = await api('/cadastro/produtores');
      janela('De quem é este pedido?', [{ nome: 'produtorId', rotulo: 'Cliente', opcoes: produtores.map((p) => [p.id, p.nome]) }],
        (v) => api(`/oficial/pedidos/${i.pedidoCiaId}/conciliar`, { metodo: 'POST', corpo: v }), 'Conciliar');
    },
    lancar_pedido: (i) => janelaPedidoManual({ produtorId: i.produtorId }),
    nao_e_esta: async (i) => {
      await api(`/comercial/negocios/${i.negocioId}/nao-relacionar`, { metodo: 'POST', corpo: { movimentacaoId: i.movimentacaoId } });
      await descartar(i, 'não é esta venda');
    },
  };

  main.append(tabela(['O que não fecha', 'Ação'], a.itens.map((i) => {
    const caixa = el('div', 'acoes');
    i.acoes.forEach((ac) => {
      const b = el('button', 'botao vazado pequeno', ROTULO_ACAO[ac] ?? ac);
      b.onclick = async () => {
        try { await executar[ac](i); if (!['registrar_venda', 'conciliar', 'lancar_pedido'].includes(ac)) await desenhar(); } catch (e) { alerta(e.message); }
      };
      caixa.append(b);
    });
    return [i.descricao, caixa];
  })));
}
