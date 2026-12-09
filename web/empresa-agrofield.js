// Agro Field no caderno: ensaios (comparativos) e análises de solo.

const ROT_ENSAIO = { planejado: 'Planejado', plantado: 'Plantado', colhido: 'Colhido', concluido: 'Concluído', cancelado: 'Cancelado' };
const nOuTraco = (v, suf = '') => (v === null || v === undefined ? '—' : `${num(v)}${suf}`);

async function escolherProdutor(titulo, aoEscolher) {
  const produtores = await api('/cadastro/produtores');
  janela(titulo, [{ nome: 'produtorId', rotulo: 'Cliente', opcoes: opcoesDe(produtores) }], async (v) => { setTimeout(() => aoEscolher(v.produtorId, produtores.find((p) => p.id === v.produtorId)?.nome), 0); return null; }, 'Continuar');
}

async function janelaEnsaio(e) {
  const talhoes = await api(`/agrofield/talhoes?produtorId=${e.produtorId}`);
  const d = $('#janela');
  d.classList.add('larga');
  d.replaceChildren(el('h3', null, e.id ? `${e.nome} · ${e.produtor}` : `Novo ensaio · ${e.produtor}`));
  const form = el('form', 'grade-form');
  const campo = (rot, entrada) => { const l = el('label', 'campo-l'); l.append(el('span', 'rotulo', rot), entrada); form.append(l); return entrada; };
  const inp = (tipo, v) => { const i = el('input'); i.type = tipo; if (tipo === 'number') i.step = 'any'; if (v !== null && v !== undefined) i.value = v; return i; };
  const sel = (ops, v) => { const s = el('select'); ops.forEach(([k, r]) => { const o = el('option', null, r); o.value = k; s.append(o); }); s.value = v ?? ''; return s; };
  const nome = campo('Nome', inp('text', e.nome ?? '')); nome.required = true;
  const talhao = campo('Talhão', sel([['', talhoes.length ? '— escolha —' : 'cliente sem talhão cadastrado'], ...talhoes.map((t) => [t.id, `${t.propriedade} · ${t.nome}`])], e.talhaoId));
  const tipo = campo('Tipo', sel([['comparativo', 'Comparativo'], ['faixa', 'Faixa'], ['parcela', 'Parcela']], e.tipo ?? 'comparativo'));
  const status = campo('Situação', sel(Object.entries(ROT_ENSAIO).filter(([k]) => k !== 'cancelado'), e.status ?? 'planejado'));
  const plantio = campo('Plantio', inp('date', e.plantio));
  const manejo = campo('Manejo', inp('text', e.manejo ?? ''));
  const chk = (rot, v) => { const l = el('label', 'campo-l'); const c = inp('checkbox'); c.checked = !!v; l.append(el('span', 'rotulo', rot), c); form.append(l); return c; };
  const sem = chk('Semeadura acompanhada', e.semeaduraAcompanhada);
  const ident = chk('Identificação física (placa)', e.identificacaoFisica);
  d.append(form, el('h4', null, 'Tratamentos (marque a testemunha)'));
  const trats = el('div');
  const addTrat = (t = {}) => {
    const l = el('div', 'linha-trat');
    const c = inp('text', t.cultivar); c.placeholder = 'Híbrido'; c.required = true;
    const m = inp('text', t.marca); m.placeholder = 'Marca';
    const pr = inp('number', t.produtividadeScHa); pr.placeholder = 'sc/ha';
    const te = el('label'); const tb = inp('radio'); tb.name = 'testemunha'; tb.checked = !!t.testemunha; te.append(tb, el('span', null, ' testemunha'));
    l.append(c, m, pr, te, botao('×', () => l.remove(), 'botao vazado pequeno'));
    l.ler = () => ({ cultivar: c.value, marca: m.value || null, produtividadeScHa: pr.value === '' ? null : pr.value, testemunha: tb.checked });
    trats.append(l);
  };
  (e.tratamentos?.length ? e.tratamentos : [{}, {}]).forEach(addTrat);
  const erro = el('p', 'erro');
  const acoes = el('div', 'acoes');
  acoes.append(botao('+ tratamento', () => addTrat(), 'botao vazado'), botao('Salvar', async () => {
    const corpo = { nome: nome.value, talhaoId: talhao.value || null, tipo: tipo.value, status: status.value, plantio: plantio.value || null, manejo: manejo.value || null,
      semeaduraAcompanhada: sem.checked, identificacaoFisica: ident.checked, tratamentos: [...trats.children].map((x) => x.ler()).filter((x) => x.cultivar) };
    try {
      if (e.id) { delete corpo.tipo; await api(`/agrofield/ensaios/${e.id}`, { metodo: 'PATCH', corpo }); }
      else await api('/agrofield/ensaios', { metodo: 'POST', corpo: { ...corpo, safra: safraAtual(), produtorId: e.produtorId } });
      d.close(); desenhar();
    } catch (x) { erro.textContent = x.message; }
  }), botao('Fechar', () => d.close(), 'botao vazado'));
  d.append(trats, erro, acoes);
  if (!d.open) d.showModal();
}

async function janelaSolo(produtorId, produtor) {
  const talhoes = await api(`/agrofield/talhoes?produtorId=${produtorId}`);
  let midiaId = null;
  const campos = [
    { nome: 'talhaoId', rotulo: 'Talhão', opcoes: opcoesDe(talhoes.map((t) => ({ ...t, nome: `${t.propriedade} · ${t.nome}` })), (t) => t.nome, '—'), obrigatorio: false },
    { nome: 'dataColeta', rotulo: 'Data da coleta', tipo: 'date' }, { nome: 'laboratorio', rotulo: 'Laboratório', obrigatorio: false },
    { nome: 'profundidade', rotulo: 'Profundidade (cm)', valor: '0-20', obrigatorio: false },
    ...[['phCacl2', 'pH (CaCl₂)'], ['moGDm3', 'M.O. (g/dm³)'], ['pMgDm3', 'P (mg/dm³)'], ['kCmolcDm3', 'K (cmolc/dm³)'], ['caCmolcDm3', 'Ca (cmolc/dm³)'],
      ['mgCmolcDm3', 'Mg (cmolc/dm³)'], ['alCmolcDm3', 'Al (cmolc/dm³)'], ['ctcCmolcDm3', 'CTC (cmolc/dm³)'], ['vPct', 'V%'], ['argilaPct', 'Argila %']]
      .map(([nome, rotulo]) => ({ nome, rotulo, tipo: 'number', obrigatorio: false })),
  ];
  janela(`Análise de solo · ${produtor}`, campos, (v) => {
    const corpo = { produtorId, midiaId };
    for (const [k, x] of Object.entries(v)) corpo[k] = x === '' ? null : x;
    return api('/agrofield/solo', { metodo: 'POST', corpo });
  }, 'Salvar');
  // O laudo (PDF ou foto) sobe pela mídia; sem armazenamento configurado, a análise entra sem anexo.
  const anexar = botao('Anexar laudo', () => escolherArquivo('application/pdf,image/*', async (arq) => {
    const m = await enviarArquivo('/midia', arq);
    midiaId = m.id; anexar.textContent = `Laudo: ${arq.name}`;
  }), 'botao vazado');
  anexar.type = 'button';
  $('#janela form')?.prepend(anexar);
}

TELAS_CRM.agrofield = async function telaAgrofield(main) {
  const { caixa, atual } = abas('agrofield', [['ensaios', 'Ensaios'], ['solo', 'Análises de solo']]);
  if (atual === 'solo') {
    const lista = await api('/agrofield/solo');
    main.append(cabecalho('Análises de solo', 'leitura de atenção, não recomendação: a recomendação é do agrônomo',
      [botao('Nova análise', () => escolherProdutor('Análise de solo', (id, nome) => janelaSolo(id, nome)))]), caixa);
    if (!lista.length) { main.append(vazio('Nenhuma análise registrada.')); return; }
    main.append(tabela(['Coleta', 'Cliente', 'Talhão', 'pH', 'M.O.', 'P', 'K', 'V%', 'Argila', 'Atenção', 'Laudo'], lista.map((a) => [
      dia(a.dataColeta), a.produtor, a.talhao ?? '—', nOuTraco(a.phCacl2), nOuTraco(a.moGDm3), nOuTraco(a.pMgDm3), nOuTraco(a.kCmolcDm3), nOuTraco(a.vPct, '%'), nOuTraco(a.argilaPct, '%'),
      a.atencao.length ? el('span', 'selo ruim', a.atencao.join(' · ')) : el('span', 'selo feito', 'ok'),
      a.midiaId ? botao('Abrir', async () => { const m = await midiaUrl(a.midiaId); window.open(m.url, '_blank'); }, 'botao vazado pequeno') : '—'])));
    return;
  }
  const r = await api(`/agrofield/ensaios?${qSafra()}`);
  main.append(cabecalho('Ensaios', `safra ${r.safra} · ${r.validos} comparativo(s) válido(s), que contam na meta do promotor`,
    [botao('Novo ensaio', () => escolherProdutor('Novo ensaio', (id, nome) => janelaEnsaio({ produtorId: id, produtor: nome })))]), caixa);
  if (!r.ensaios.length) { main.append(vazio('Nenhum ensaio nesta safra.')); return; }
  for (const e of r.ensaios) {
    const s = secao(`${e.nome} · ${e.produtor}`, el('p', 'sub', [e.talhao ? `talhão ${e.talhao}` : 'sem talhão', ROT_ENSAIO[e.status], e.manejo, e.por ? `por ${e.por}` : null].filter(Boolean).join(' · ')),
      e.tipo === 'comparativo' ? el('p', e.valido ? 'sub' : 'aviso', e.valido ? '✓ Protocolo completo' : `Falta: ${e.faltando.join(', ')}`) : el('span'),
      e.tratamentos.length ? tabela(['Híbrido', 'Marca', '', 'sc/ha', 'vs testemunha'], e.tratamentos.map((x) => [x.cultivar, x.marca ?? '—', x.testemunha ? el('span', 'selo', 'testemunha') : '',
        nOuTraco(x.produtividadeScHa), x.difScHa === null ? '—' : el('span', x.difScHa >= 0 ? 'selo feito' : 'selo ruim', `${x.difScHa > 0 ? '+' : ''}${num(x.difScHa)} sc/ha (${String(x.difPct).replace('.', ',')}%)`)])) : vazio('Sem tratamentos.'),
      botao('Editar', () => janelaEnsaio(e), 'botao vazado pequeno'));
    main.append(s);
  }
};
