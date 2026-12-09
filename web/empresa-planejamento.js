// Planejamento de safra (versões e metas em cascata) e portfólio em segmentos.

const ROT_NIVEL = { geral: 'Geral', canal: 'Canal / revenda', vendedor_revenda: 'Vendedor da revenda', usuario: 'Vendedor da franquia' };
const ROT_PLANO = { rascunho: 'Rascunho', vigente: 'Vigente', arquivado: 'Arquivado' };

TELAS_CRM.planejamento = async function telaPlanejamento(main) {
  const { caixa, atual } = abas('planejamento', [['metas', 'Metas'], ['segmentos', 'Portfólio e segmentos']]);
  main.append(cabecalho('Planejamento e metas', `safra ${safraAtual()} · do potencial ao faturado`), caixa);
  if (atual === 'segmentos') return telaSegmentos(main);

  const planos = await api(`/planejamento?${qSafra()}`);
  const acoes = el('div', 'acoes');
  if (ehGestor()) acoes.append(botao('Nova versão', () => janela('Nova versão do planejamento', [
    { nome: 'nome', rotulo: 'Nome (vazio = automático)', obrigatorio: false },
    { nome: 'copiarDe', rotulo: 'Copiar metas de', opcoes: [['', planos.some((p) => p.status === 'vigente') ? 'Versão vigente' : 'Começar vazio'], ...planos.map((p) => [p.id, `v${p.versao} · ${p.nome}`])], obrigatorio: false },
    { nome: 'nota', rotulo: 'Nota', tipo: 'textarea', obrigatorio: false },
  ], async (v) => { const r = await api('/planejamento', { metodo: 'POST', corpo: { safra: safraAtual(), nome: v.nome || null, copiarDe: v.copiarDe || null, nota: v.nota || null } }); estado.planoAberto = r.id; return r; }, 'Criar')));
  if (!planos.length) { main.append(acoes, vazio('Nenhum planejamento nesta safra.')); return; }
  const aberto = planos.find((p) => p.id === estado.planoAberto) ?? planos.find((p) => p.status === 'vigente') ?? planos[0];
  const sel = el('select');
  planos.forEach((p) => { const o = el('option', null, `v${p.versao} · ${p.nome} · ${ROT_PLANO[p.status]}`); o.value = p.id; sel.append(o); });
  sel.value = aberto.id; sel.onchange = () => { estado.planoAberto = sel.value; desenhar(); };
  acoes.prepend(sel);
  const a = await api(`/planejamento/${aberto.id}/metas`);
  if (ehGestor() && a.editavel) {
    acoes.append(botao('Tornar vigente', async () => { try { await api(`/planejamento/${aberto.id}/vigente`, { metodo: 'POST' }); desenhar(); } catch (e) { alerta(e.message); } }, 'botao vazado'));
    if (!a.metas.length) acoes.append(botao('Meta geral', () => janelaMeta(aberto.id, null), 'botao vazado'));
  }
  main.append(acoes);
  if (!a.editavel) main.append(el('p', 'sub', `Versão ${ROT_PLANO[aberto.status].toLowerCase()}: não muda. Para mexer, crie uma nova versão.`));
  if (!a.metas.length) { main.append(vazio('Sem metas nesta versão.')); return; }
  const linhas = [];
  const visitar = (n, prof) => {
    const pt = n.patamares;
    const cel = (v) => (v === null ? '—' : num(v));
    const acs = el('div', 'acoes');
    if (ehGestor() && a.editavel) {
      if (n.nivel !== 'vendedor_revenda' && n.nivel !== 'usuario') acs.append(botao('+', () => janelaMeta(aberto.id, n), 'botao vazado pequeno'));
      acs.append(botao('Editar', () => janela(`Meta · ${n.nome}`, [{ nome: 'sacas', rotulo: 'Sacas', tipo: 'number', valor: n.sacas }], (v) => api(`/planejamento/metas/${n.id}`, { metodo: 'PATCH', corpo: { sacas: v.sacas } }), 'Salvar'), 'botao vazado pequeno'));
      if (n.nivel !== 'geral') acs.append(botao('×', async () => { await api(`/planejamento/metas/${n.id}`, { metodo: 'DELETE' }); desenhar(); }, 'botao vazado pequeno'));
    }
    const nome = el('span', null, `${'— '.repeat(prof)}${n.nome}${n.segmento ? ` · ${n.segmento}` : ''}`);
    linhas.push([nome, ROT_NIVEL[n.nivel], num(n.sacas), cel(pt.potencial), cel(pt.provavel), cel(pt.vendido), cel(pt.faturado),
      n.atingimento === null ? '—' : `${String(n.atingimento).replace('.', ',')}%`,
      n.filhos.length ? el('span', n.excedeu ? 'selo ruim' : '', n.excedeu ? `passou ${num(-n.semDistribuir)}` : num(n.semDistribuir)) : '', acs]);
    n.filhos.forEach((f) => visitar(f, prof + 1));
  };
  a.metas.forEach((m) => visitar(m, 0));
  main.append(secao('Metas em cascata (sacas)', tabela(['Meta', 'Nível', 'Meta', 'Potencial', 'Provável', 'Vendido', 'Faturado', 'Atingido', 'Falta distribuir', ''], linhas)));
};

async function janelaMeta(planoId, pai) {
  const [canais, segs, usuarios] = await Promise.all([api('/comercial/parceiros?tipo=canal'), api(`/planejamento/segmentos?${qSafra()}`), api('/cadastro/usuarios').catch(() => [])]);
  const niveis = !pai ? [['geral', 'Geral']] : pai.nivel === 'geral' ? [['canal', 'Canal / revenda'], ['usuario', 'Vendedor da franquia']] : [['vendedor_revenda', 'Vendedor da revenda'], ['usuario', 'Vendedor da franquia']];
  const vendedores = pai?.nivel === 'canal' ? await api('/comercial/vendedores').catch(() => []) : [];
  const campos = [
    { nome: 'nivel', rotulo: 'Nível', opcoes: niveis },
    ...(niveis.some(([k]) => k === 'canal') ? [{ nome: 'canalId', rotulo: 'Canal', opcoes: opcoesDe(canais, (c) => c.nome, '—'), obrigatorio: false }] : []),
    ...(niveis.some(([k]) => k === 'vendedor_revenda') ? [{ nome: 'vendedorRevendaId', rotulo: 'Vendedor da revenda', opcoes: opcoesDe(vendedores.filter((v) => v.canal === pai.nome), (v) => v.nome, '—'), obrigatorio: false }] : []),
    ...(niveis.some(([k]) => k === 'usuario') ? [{ nome: 'usuarioId', rotulo: 'Vendedor da franquia', opcoes: opcoesDe(usuarios, (u) => u.nome, '—'), obrigatorio: false }] : []),
    ...(!pai ? [{ nome: 'segmentoId', rotulo: 'Segmento', opcoes: opcoesDe(segs.segmentos, (s) => s.nome, 'Todo o portfólio'), obrigatorio: false }] : []),
    { nome: 'sacas', rotulo: 'Meta (sacas)', tipo: 'number' },
  ];
  janela(pai ? `Meta abaixo de ${pai.nome}` : 'Meta geral', campos, (v) => api(`/planejamento/${planoId}/metas`, { metodo: 'POST', corpo: {
    nivel: v.nivel, paiId: pai?.id ?? null, canalId: v.canalId || null, vendedorRevendaId: v.vendedorRevendaId || null, usuarioId: v.usuarioId || null, segmentoId: v.segmentoId || null, sacas: v.sacas,
  } }), 'Salvar');
}

async function telaSegmentos(main) {
  const s = await api(`/planejamento/segmentos?${qSafra()}`);
  const campos = (x = {}) => [
    { nome: 'nome', rotulo: 'Nome', valor: x.nome }, { nome: 'cultivares', rotulo: 'Híbridos (separados por vírgula)', valor: x.cultivares?.join(', ') ?? '', obrigatorio: false },
    { nome: 'precoSc', rotulo: 'Preço de referência R$/sc (vazio = sem R$)', tipo: 'number', valor: x.precoSc ?? '', obrigatorio: false },
  ];
  const corpo = (v) => ({ nome: v.nome, cultivares: v.cultivares.split(',').map((c) => c.trim()).filter(Boolean), precoSc: v.precoSc === '' ? null : v.precoSc });
  if (ehGestor()) { const a = el('div', 'acoes'); a.append(botao('Novo segmento', () => janela('Novo segmento', campos(), (v) => api('/planejamento/segmentos', { metodo: 'POST', corpo: { safra: safraAtual(), ...corpo(v) } }), 'Salvar'))); main.append(a); }
  if (s.semSegmento.length) main.append(el('p', 'aviso', `Vendidos e fora de qualquer segmento: ${s.semSegmento.join(', ')}.`));
  if (!s.segmentos.length) { main.append(vazio('Nenhum segmento. Agrupe os híbridos do portfólio para ver metas e pipeline por segmento.')); return; }
  main.append(tabela(['Segmento', 'Híbridos', 'Potencial', 'Ponderado', 'Pipeline R$', 'Vendido', 'Vendido R$', ''], s.segmentos.map((x) => [
    `${x.nome}${x.ativo ? '' : ' (inativo)'}`, x.cultivares.join(', ') || '—', `${num(x.potencialSc)} sc`, `${num(x.ponderadoSc)} sc`, x.pipelineRs === null ? '—' : brl(x.pipelineRs),
    `${num(x.vendidoSc)} sc`, x.vendidoRs === null ? '—' : brl(x.vendidoRs),
    ehGestor() ? botao('Editar', () => janela(`Segmento · ${x.nome}`, campos(x), (v) => api(`/planejamento/segmentos/${x.id}`, { metodo: 'PATCH', corpo: corpo(v) }), 'Salvar'), 'botao vazado pequeno') : '',
  ])));
}
