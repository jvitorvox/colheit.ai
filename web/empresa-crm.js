// Console da empresa — as telas do CRM de franquia além do núcleo comercial.
//
// Cada tela entra em TELAS_CRM, que o empresa.js lê para montar o menu e
// despachar. Usa os utilitários globais de empresa.js (el, api, tabela,
// janela, cabecalho, numeroCartao, safraAtual…), que existem na hora em que
// a tela é desenhada.

const TELAS_CRM = (globalThis.TELAS_CRM = {});
const qSafra = () => `safra=${encodeURIComponent(safraAtual())}`;
const ehGestor = () => estado.eu?.papel === 'gestor';
const botao = (texto, fn, cls = 'botao') => { const b = el('button', cls, texto); b.onclick = fn; return b; };
const selo = (texto, cls = '') => el('span', `selo ${cls}`.trim(), texto);
const vazio = (texto) => el('p', 'vazio', texto);
const secao = (titulo, ...filhos) => { const s = el('section', 'cartao'); s.append(el('h3', null, titulo), ...filhos); return s; };

/* -------------------------------------------------------- regras da safra */

const valorRegra = (v) => (typeof v === 'boolean' ? (v ? 'Sim' : 'Não') : typeof v === 'number' ? num(v) : String(v ?? '—'));

TELAS_CRM.regras = async function telaRegras(main) {
  const regras = await api(`/comercial/regras?${qSafra()}`);
  main.append(cabecalho('Regras da safra', `safra ${safraAtual()} · o que muda de uma safra para outra é dado, não código`));
  main.append(tabela(['Regra', 'Valor', 'Padrão da rede', 'Mudanças', ''], regras.map((r) => {
    const mudar = ehGestor() ? botao('Mudar', () => janela(`Mudar: ${r.descricao}`, [
      typeof r.padrao === 'boolean'
        ? { nome: 'valor', rotulo: 'Novo valor', opcoes: [['true', 'Sim'], ['false', 'Não']] }
        : { nome: 'valor', rotulo: 'Novo valor', valor: String(r.valor), tipo: typeof r.padrao === 'number' ? 'number' : 'text' },
      { nome: 'motivo', rotulo: 'Motivo', tipo: 'textarea', obrigatorio: false },
    ], async (v) => {
      const valor = typeof r.padrao === 'number' ? Number(v.valor) : typeof r.padrao === 'boolean' ? v.valor === 'true' : v.valor;
      await api(`/comercial/regras/${r.chave}`, { metodo: 'PUT', corpo: { safra: safraAtual(), valor, motivo: v.motivo } });
    }), 'botao vazado pequeno') : '';
    return [r.descricao, valorRegra(r.valor), valorRegra(r.padrao), r.historico ? `${r.historico.length} · última ${dia(r.historico[0].em)}` : '—', mudar];
  })));
  main.append(el('p', 'sub', 'Uma mudança vale daqui para frente. O que já foi lançado mantém a regra com que nasceu.'));
};

/* ----------------------------------------------------------------- apoio */

// Abas dentro de uma tela: a escolha fica em estado.abasCrm[tela].
function abas(tela, opcoes) {
  estado.abasCrm ??= {};
  const atual = estado.abasCrm[tela] ?? opcoes[0][0];
  const caixa = el('div', 'abas-crm');
  opcoes.forEach(([id, nome]) => {
    const b = el('button', id === atual ? 'ativa' : '', nome);
    b.onclick = () => { estado.abasCrm[tela] = id; desenhar(); };
    caixa.append(b);
  });
  return { caixa, atual };
}

const opcoesDe = (lista, rotulo = (x) => x.nome, vazio = 'Nenhum') => [['', vazio], ...lista.map((x) => [x.id, rotulo(x)])];
const ROT_SIT = { cliente: 'Cliente atual', perdido: 'Perdido', prospect: 'Prospect', negociacao: 'Em negociação',
  futura: 'Oportunidade futura', pos_venda: 'Pós-venda', problema: 'Problema' };
const ROT_REL = { forte: 'Forte', bom: 'Bom', desenvolvimento: 'Em desenvolvimento', baixo: 'Baixo', sem_acesso: 'Sem acesso' };
const ROT_POT = { estrategico: 'Estratégico', alto: 'Alto', medio: 'Médio', baixo: 'Baixo' };
const corPrio = (p) => ({ P1: 'ruim', P2: 'ruim', P3: '', P4: 'feito', P5: 'feito' }[p] ?? '');
const scTxt = (v) => (v === null || v === undefined ? '—' : `${num(v)} sc`);
const pctOuPendente = (v, pendente = 'não calculado') => (v === null || v === undefined ? pendente : `${String(v).replace('.', ',')}%`);

/* --------------------------------------------------------------- clientes */

TELAS_CRM.clientes = async function telaClientes(main) {
  if (estado.fichaCliente) return fichaCliente(main, estado.fichaCliente);
  const { caixa, atual } = abas('clientes', [['lista', 'Lista'], ['visao', 'Visão geral da carteira']]);
  main.append(cabecalho('Clientes', `safra ${safraAtual()} · busca por qualquer parte do nome, sem acento, também por fazenda, cidade e apelido`));
  main.append(caixa);
  if (atual === 'visao') return visaoGeralCarteira(main);

  const f = estado.filtroClientes ??= { q: '', prioridade: '', situacao: '' };
  const barra = el('form', 'filtros');
  const q = el('input'); q.placeholder = 'Buscar cliente'; q.value = f.q; q.type = 'search';
  const pr = el('select'); [['', 'Prioridade'], ...['P1', 'P2', 'P3', 'P4', 'P5'].map((p) => [p, p])].forEach(([v, r]) => { const o = el('option', null, r); o.value = v; pr.append(o); });
  pr.value = f.prioridade;
  const si = el('select'); [['', 'Situação'], ...Object.entries(ROT_SIT)].forEach(([v, r]) => { const o = el('option', null, r); o.value = v; si.append(o); });
  si.value = f.situacao;
  const ir = el('button', 'botao pequeno', 'Filtrar');
  barra.append(q, pr, si, ir);
  barra.onsubmit = (ev) => { ev.preventDefault(); Object.assign(f, { q: q.value, prioridade: pr.value, situacao: si.value }); desenhar(); };
  pr.onchange = si.onchange = () => barra.requestSubmit();
  main.append(barra);

  const params = new URLSearchParams({ safra: safraAtual() });
  if (f.q) params.set('q', f.q);
  if (f.prioridade) params.set('prioridade', f.prioridade);
  if (f.situacao) params.set('situacao', f.situacao);
  const lista = await api(`/clientes?${params}`);
  if (!lista.length) { main.append(vazio('Nenhum cliente com esse filtro.')); return; }
  main.append(tabela(['Prior.', 'Cliente', 'Cidade', 'Canal', 'Situação', 'Relacionamento', 'Área', 'Vendido', 'Share', 'Negócios'],
    lista.map((c) => [
      selo(c.prioridade, corPrio(c.prioridade)),
      (() => { const d = el('div'); d.append(el('b', null, c.nome)); if (c.apelidos.length) d.append(el('div', 'sub', c.apelidos.join(', '))); return d; })(),
      c.municipio ?? '—', c.canal ?? '—', ROT_SIT[c.situacao] ?? c.situacao, ROT_REL[c.relacionamento] ?? '—',
      c.areaHa === null ? '—' : `${num(c.areaHa)} ha`, scTxt(c.vendido), pctOuPendente(c.share),
      c.negociosAbertos ? `${c.negociosAbertos}${c.vencidos ? ` · ${c.vencidos} vencido` : ''}` : '—',
    ]), (i) => { estado.fichaCliente = lista[i].id; desenhar(); }));
};

async function visaoGeralCarteira(main) {
  const v = await api(`/clientes/visao-geral?${qSafra()}`);
  const n = el('div', 'numeros');
  n.append(numeroCartao('Clientes', num(v.matriz.length)), numeroCartao('A defender', num(v.defender.length), 'share ≥ 20%'),
    numeroCartao('Espaço em branco', num(v.espacoEmBranco.length), '≥ 1.000 ha e share < 20%'),
    numeroCartao('Sem área da safra', num(v.semArea), 'share não calculado'));
  main.append(n);
  // Matriz área × share, em SVG, com rótulo em cada ponto.
  const pts = v.matriz.filter((c) => c.areaHa !== null);
  const caixa = el('div', 'cartao');
  caixa.append(el('p', 'rotulo', 'Matriz área da safra × participação'));
  if (!pts.length) caixa.append(vazio('Informe a área da safra na ficha dos clientes para desenhar a matriz.'));
  else {
    const W = 760, H = 300, m = { l: 44, r: 16, t: 14, b: 30 };
    const maxA = Math.max(...pts.map((c) => c.areaHa), 1000), maxS = Math.max(50, ...pts.map((c) => c.share ?? 0));
    const x = (a) => m.l + (a / maxA) * (W - m.l - m.r), y = (s) => H - m.b - ((s ?? 0) / maxS) * (H - m.t - m.b);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'matriz');
    const add = (tag, at, txt) => { const e = document.createElementNS(NS, tag); Object.entries(at).forEach(([k, val]) => e.setAttribute(k, val)); if (txt) e.textContent = txt; svg.append(e); };
    add('line', { x1: m.l, y1: y(20), x2: W - m.r, y2: y(20), class: 'guia' });
    add('line', { x1: x(1000), y1: m.t, x2: x(1000), y2: H - m.b, class: 'guia' });
    add('text', { x: m.l, y: H - 8, class: 'eixo' }, 'área da safra (ha) →');
    add('text', { x: 4, y: m.t + 8, class: 'eixo' }, 'share');
    pts.forEach((c) => {
      add('circle', { cx: x(c.areaHa), cy: y(c.share), r: 6, class: (c.share ?? 0) >= 20 ? 'ponto bom' : 'ponto' });
      add('text', { x: x(c.areaHa) + 9, y: y(c.share) - 7, class: 'nome' }, c.nome.split(' ')[0]);
    });
    caixa.append(svg);
  }
  main.append(caixa);
  const lista = (titulo, itens, det) => secao(titulo, itens.length ? tabela(['Cliente', ''], itens.map((c) => [c.nome, det(c)]), (i) => { estado.fichaCliente = itens[i].id; desenhar(); }) : vazio('Ninguém.'));
  const duas = el('div', 'duas');
  duas.append(
    lista('Quem visitar', v.quemVisitar, (c) => (c.ultimaVisita ? `última ${dia(c.ultimaVisita)}` : 'nunca visitado')),
    lista('Espaço em branco', v.espacoEmBranco, (c) => `${num(c.areaHa)} ha · ${pctOuPendente(c.share)}`),
    lista('A defender', v.defender, (c) => `share ${pctOuPendente(c.share)}`),
    lista('A recuperar', v.recuperar, () => 'perdido'),
  );
  main.append(duas);
}

async function fichaCliente(main, id) {
  const [c, canais, assessorias, pools, vendedores, usuarios] = await Promise.all([
    api(`/clientes/${id}?${qSafra()}`), api('/comercial/parceiros?tipo=canal'), api('/comercial/parceiros?tipo=assessoria'),
    api('/comercial/parceiros?tipo=pool'), api('/comercial/vendedores'), api('/cadastro/usuarios').catch(() => []),
  ]);
  const voltar = botao('← Clientes', () => { estado.fichaCliente = null; desenhar(); }, 'botao vazado pequeno');
  const editar = botao('Editar ficha', () => janela(`Ficha · ${c.nome}`, [
    { nome: 'situacao', rotulo: 'Situação', opcoes: Object.entries(ROT_SIT), valor: c.situacao },
    { nome: 'potencial', rotulo: 'Potencial', opcoes: [['', '—'], ...Object.entries(ROT_POT)], valor: c.potencial ?? '', obrigatorio: false },
    { nome: 'relacionamento', rotulo: 'Relacionamento', opcoes: [['', '—'], ...Object.entries(ROT_REL)], valor: c.relacionamento ?? '', obrigatorio: false },
    { nome: 'prioridadeFixa', rotulo: `Prioridade fixada (calculada: ${c.prioridadeCalculada})`, opcoes: [['', 'Usar a calculada'], ...['P1', 'P2', 'P3', 'P4', 'P5'].map((p) => [p, p])], valor: c.prioridadeFixa ?? '', obrigatorio: false },
    { nome: 'canalId', rotulo: 'Canal principal', opcoes: opcoesDe(canais), valor: c.canalId ?? '', obrigatorio: false },
    { nome: 'vendedorRevendaId', rotulo: 'Vendedor da revenda', opcoes: opcoesDe(vendedores, (v) => `${v.nome} · ${v.canal}`), valor: c.vendedorRevendaId ?? '', obrigatorio: false },
    { nome: 'assessoriaId', rotulo: 'Assessoria', opcoes: opcoesDe(assessorias), valor: c.assessoriaId ?? '', obrigatorio: false },
    { nome: 'poolId', rotulo: 'Pool de compra', opcoes: opcoesDe(pools), valor: c.poolId ?? '', obrigatorio: false },
    { nome: 'promotorId', rotulo: 'Promotor responsável', opcoes: opcoesDe(usuarios), valor: c.promotorId ?? '', obrigatorio: false },
    { nome: 'abertura', rotulo: 'Abertura / acesso', valor: c.abertura ?? '', obrigatorio: false },
    { nome: 'observacao', rotulo: 'Observação', tipo: 'textarea', valor: c.observacao ?? '', obrigatorio: false },
  ], (v) => api(`/clientes/${id}/perfil`, { metodo: 'PATCH', corpo: { ...v, versao: c.versao } }), 'Salvar'), 'botao');
  const area = botao('Área da safra', () => janela(`Área · safra ${safraAtual()}`, [
    { nome: 'ciclo', rotulo: 'Ciclo', opcoes: [['safra', 'Safra'], ['safrinha', 'Safrinha']] },
    { nome: 'propriedadeId', rotulo: 'Fazenda', opcoes: opcoesDe(c.propriedades, (p) => p.nome, 'Toda a área do cliente'), obrigatorio: false },
    { nome: 'hectares', rotulo: 'Hectares', tipo: 'number' },
  ], (v) => api(`/clientes/${id}/areas`, { metodo: 'PUT', corpo: { ...v, safra: safraAtual() } }), 'Gravar'), 'botao vazado');
  const copiar = botao('Copiar área', () => janela('Copiar área de outra safra', [
    { nome: 'de', rotulo: 'Da safra', opcoes: SAFRAS.map((s) => [s, s]) },
    { nome: 'motivo', rotulo: 'Motivo (fica registrado)', tipo: 'textarea' },
  ], (v) => api(`/clientes/${id}/areas/copiar`, { metodo: 'POST', corpo: { ...v, para: safraAtual() } }), 'Copiar'), 'botao vazado');
  const apelido = botao('Apelido', () => janela('Novo apelido', [{ nome: 'apelido', rotulo: 'Apelido' }],
    (v) => api(`/clientes/${id}/apelidos`, { metodo: 'POST', corpo: v }), 'Adicionar'), 'botao vazado');
  main.append(voltar);
  main.append(cabecalho(c.nome, [c.municipio, c.canal, c.apelidos.length ? `"${c.apelidos.join('", "')}"` : null].filter(Boolean).join(' · ') || 'sem cidade nem canal', [apelido, copiar, area, editar]));
  const n = el('div', 'numeros');
  n.append(numeroCartao('Prioridade', c.prioridade, c.prioridadeFixa ? `fixada · calculada ${c.prioridadeCalculada}` : `${c.pontos} pontos`),
    numeroCartao('Vendido', scTxt(c.vendido), c.bonificado ? `+ ${num(c.bonificado)} sc bonificadas` : null),
    numeroCartao('Área da safra', c.areaHa === null ? 'não informada' : `${num(c.areaHa)} ha`, c.potencialSc ? `potencial ${num(c.potencialSc)} sc` : null),
    numeroCartao('Share', pctOuPendente(c.share), 'da mesma safra'),
    numeroCartao('Negócios abertos', num(c.negociosAbertos), c.ponderado ? `ponderado ${num(c.ponderado)} sc` : null));
  main.append(n);

  const { caixa, atual } = abas('ficha', [['cliente', 'Cliente'], ['fazendas', 'Fazendas e área'], ['negocios', 'Negócios'],
    ['volume', 'Volume'], ['pedidos', 'Pedidos'], ['visitas', 'Visitas'], ['concorrentes', 'Concorrentes']]);
  main.append(caixa);
  const linhaInfo = (pares) => tabela(['', ''], pares.map(([k, v]) => [k, v ?? '—']));
  if (atual === 'cliente') {
    main.append(linhaInfo([['Situação', ROT_SIT[c.situacao]], ['Potencial', ROT_POT[c.potencial]], ['Relacionamento', ROT_REL[c.relacionamento]],
      ['Canal', c.canal], ['Vendedor da revenda', c.vendedorRevenda], ['Assessoria', c.assessoria], ['Pool', c.pool],
      ['Promotor', c.promotor], ['Abertura', c.abertura], ['Última visita', c.ultimaVisita ? dia(c.ultimaVisita) : 'nunca'], ['Observação', c.observacao]]));
  } else if (atual === 'fazendas') {
    main.append(secao('Fazendas', c.propriedades.length ? tabela(['Fazenda', 'Cidade', 'Área', 'Papel'], c.propriedades.map((p) => [p.nome, p.municipio ?? '—', p.area_ha ? `${num(p.area_ha)} ha` : '—', p.papel])) : vazio('Nenhuma fazenda ligada.')));
    main.append(secao('Área por safra', c.areas.length ? tabela(['Safra', 'Ciclo', 'Fazenda', 'Hectares', 'Origem'], c.areas.map((a) => [a.safra, a.ciclo, a.propriedade ?? 'todas', num(a.hectares), a.origem === 'copiada' ? `copiada de ${a.copiadaDe} · ${a.motivo}` : a.origem])) : vazio('Nenhuma área informada.')));
  } else if (atual === 'negocios') {
    main.append(c.negocios.length ? tabela(['Código', 'Safra', 'Produto', 'Estágio', 'Volume'], c.negocios.map((x) => [x.codigo, x.safra, x.cultivar ?? '—', x.estagio_nome, scTxt(Number(x.vol_provavel) > 0 ? x.vol_provavel : x.vol_potencial)])) : vazio('Nenhum negócio.'));
  } else if (atual === 'volume') {
    main.append(c.movimentacoes.length ? tabela(['Código', 'Data', 'Tipo', 'Safra', 'Produto', 'Sacas', ''], c.movimentacoes.map((m) => [m.codigo, dia(m.data), ROTULO_MOV[m.tipo] + (m.motivo_bonif ? ` · ${m.motivo_bonif}` : ''), m.safra, m.cultivar, num(m.sacas), m.cancelada_em ? selo('cancelada', 'ruim') : ''])) : vazio('Nenhuma movimentação.'));
  } else if (atual === 'pedidos') {
    main.append(c.pedidos.length ? tabela(['Número', 'Safra', 'Etapa', 'Situação'], c.pedidos.map((p) => [p.numero, p.safra, `${p.etapa} de 10`, p.situacao])) : vazio('Nenhum pedido.'));
  } else if (atual === 'visitas') {
    main.append(c.visitas.length ? tabela(['Quando', 'Estádio', 'Observação'], c.visitas.map((v) => [dia(v.em), v.estagio ?? '—', v.observacao ?? '—'])) : vazio('Nenhuma visita.'));
  } else if (atual === 'concorrentes') {
    main.append(botao('Informar marca', () => janela('Marca na área do cliente', [
      { nome: 'marca', rotulo: 'Marca' }, { nome: 'participacao', rotulo: 'Participação estimada (%)', tipo: 'number', obrigatorio: false },
    ], (v) => api(`/clientes/${id}/concorrentes`, { metodo: 'PUT', corpo: { ...v, safra: safraAtual() } }), 'Gravar'), 'botao vazado pequeno'));
    main.append(c.concorrentes.length ? tabela(['Safra', 'Marca', 'Participação'], c.concorrentes.map((x) => [x.safra, x.marca, x.participacao === null ? '—' : `${num(x.participacao)}%`])) : vazio('Nenhuma marca informada.'));
  }
}

/* ------------------------------------------------------ canais e parceiros */

TELAS_CRM.canais = async function telaCanais(main) {
  const novo = botao('Novo parceiro', () => janela('Novo parceiro', [
    { nome: 'tipo', rotulo: 'Tipo', opcoes: [['canal', 'Canal'], ['assessoria', 'Assessoria'], ['pool', 'Pool de compra']] },
    { nome: 'nome', rotulo: 'Nome' },
  ], (v) => api('/comercial/parceiros', { metodo: 'POST', corpo: v }), 'Criar'), 'botao');
  main.append(cabecalho('Canais e parceiros', `safra ${safraAtual()} · canal → cliente → produto`, [novo]));
  const { caixa, atual } = abas('canais', [['canais', 'Canais'], ['vendedores', 'Vendedores de revenda'], ['parceiros', 'Assessorias e pools'], ['produtos', 'Produtos']]);
  main.append(caixa);
  if (atual === 'produtos') {
    const ps = await api(`/comercial/produtos?${qSafra()}`);
    main.append(ps.length ? tabela(['Híbrido', 'Produtos (TSI · embalagem)', 'Vendido', 'Bonificado', 'Pedido', 'Faturado', 'Sem pedido'],
      ps.map((p) => [p.cultivar, p.produtos.map((x) => [x.tsi, x.embalagem].filter(Boolean).join(' · ') || x.nome).join(' / ') || '—',
        scTxt(p.vendido), scTxt(p.bonificado), scTxt(p.pedido), scTxt(p.faturado), scTxt(p.semPedido)])) : vazio('Nenhuma venda nesta safra.'));
    return;
  }
  if (atual === 'parceiros') {
    const ps = (await api('/comercial/parceiros')).filter((p) => p.tipo !== 'canal');
    main.append(ps.length ? tabela(['Tipo', 'Nome'], ps.map((p) => [p.tipo === 'pool' ? 'Pool de compra' : 'Assessoria', p.nome])) : vazio('Nenhuma assessoria ou pool.'));
    return;
  }
  const r = await api(`/comercial/canais?${qSafra()}`);
  if (atual === 'vendedores') {
    const canais = r.canais.filter((c) => !c.generico);
    main.append(botao('Novo vendedor', () => janela('Novo vendedor de revenda', [
      { nome: 'canal', rotulo: 'Canal', opcoes: canais.map((c) => [c.id, c.nome]) },
      { nome: 'nome', rotulo: 'Nome' }, { nome: 'telefone', rotulo: 'Telefone', obrigatorio: false },
    ], (v) => api(`/comercial/parceiros/${v.canal}/vendedores`, { metodo: 'POST', corpo: v }), 'Criar'), 'botao vazado pequeno'));
    main.append(secao('Ranking', r.ranking.length ? tabela(['Vendedor', 'Canal', 'Clientes', 'Vendido'], r.ranking.map((v) => [v.nome, v.canal, num(v.clientes), scTxt(v.vendido)])) : vazio('Nenhum vendedor cadastrado.')));
    main.append(secao('Clientes com venda por canal e sem vendedor', r.semVendedor.length ? tabela(['Cliente'], r.semVendedor.map((c) => [c.nome]), (i) => { estado.aba = 'clientes'; estado.fichaCliente = r.semVendedor[i].id; desenhar(); }) : vazio('Todos têm vendedor.')));
    return;
  }
  const cards = el('div', 'numeros');
  r.canais.forEach((c) => cards.append(numeroCartao(c.nome, scTxt(c.vendido), `${c.clientes.length} clientes${c.sellout ? ` · sell-out ${num(c.sellout)}` : ''}`)));
  main.append(cards);
  const abertos = estado.canaisAbertos ??= new Set();
  const linhas = [], chaves = [];
  r.canais.forEach((c) => {
    linhas.push([el('b', null, `${abertos.has(c.id) ? '▾' : '▸'} ${c.nome}`), num(c.clientes.length), scTxt(c.vendido), scTxt(c.bonificado), scTxt(c.sellout)]);
    chaves.push(c.id);
    if (abertos.has(c.id)) c.clientes.forEach((cl) => {
      linhas.push([`↳ ${cl.nome}`, cl.produtos.map((p) => p.cultivar).join(', '), scTxt(cl.vendido), scTxt(cl.bonificado), scTxt(cl.sellout)]);
      chaves.push(null);
    });
  });
  main.append(tabela(['Canal', 'Clientes', 'Vendido', 'Bonificado', 'Sell-out'], linhas, (i) => {
    const k = chaves[i]; if (!k) return;
    if (abertos.has(k)) abertos.delete(k); else abertos.add(k); desenhar();
  }));
};
