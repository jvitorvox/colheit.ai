// Central do Dia, Agenda Mestre e Lixeira.

const ROT_STATUS_TAR = { a_fazer: 'A fazer', agendado: 'Agendado', em_andamento: 'Em andamento', aguardando_cliente: 'Aguardando cliente',
  aguardando_interno: 'Aguardando interno', reagendar: 'Reagendar', concluido: 'Concluído', cancelado: 'Cancelado' };
const ROT_PRIO = { urgente: '🔴 Urgente + importante', importante: '🟡 Importante', circunstancial: '⚪ Circunstancial' };
const ICONE_PRIO = { urgente: '🔴', importante: '🟡', circunstancial: '⚪' };
const ROT_DESFECHO = { venda: '💰 Venda feita', bonificacao: '🎁 Bonificação feita', pedido: '📦 Pedido lançado', contato: '🤝 Visita/contato', sem_avanco: '⏸ Sem avanço', perdido: '✖ Perdido' };
const ROT_TIPO_TAR = { tarefa: 'Tarefa', visita: 'Visita', ligacao: 'Ligação', reuniao: 'Reunião' };

async function janelaTarefa(pre = {}) {
  const [produtores, usuarios] = [await api('/cadastro/produtores'), ehGestor() ? await api('/cadastro/usuarios').catch(() => []) : []];
  janela(pre.id ? `${pre.codigo} · ${pre.titulo}` : 'Nova tarefa', [
    { nome: 'titulo', rotulo: 'O que fazer', valor: pre.titulo },
    { nome: 'tipo', rotulo: 'Tipo', opcoes: Object.entries(ROT_TIPO_TAR), valor: pre.tipo },
    { nome: 'prioridade', rotulo: 'Prioridade', opcoes: Object.entries(ROT_PRIO), valor: pre.prioridade ?? 'importante' },
    { nome: 'produtorId', rotulo: 'Cliente', opcoes: opcoesDe(produtores), valor: pre.produtorId ?? '', obrigatorio: false },
    { nome: 'venceEm', rotulo: 'Data', tipo: 'date', valor: pre.venceEm ?? '', obrigatorio: false },
    { nome: 'hora', rotulo: 'Hora', tipo: 'time', valor: pre.hora ?? '', obrigatorio: false },
    ...(pre.id ? [{ nome: 'status', rotulo: 'Status', opcoes: Object.entries(ROT_STATUS_TAR).filter(([k]) => !['concluido', 'cancelado'].includes(k)), valor: pre.status }] : []),
    ...(usuarios.length ? [{ nome: 'responsavelId', rotulo: 'Responsável', opcoes: opcoesDe(usuarios.filter((u) => u.ativo !== false), (u) => u.nome, 'Eu'), valor: pre.responsavelId ?? '', obrigatorio: false }] : []),
    { nome: 'descricao', rotulo: 'Detalhe', tipo: 'textarea', valor: pre.descricao ?? '', obrigatorio: false },
  ], (v) => {
    const corpo = { ...v, produtorId: v.produtorId || null, venceEm: v.venceEm || null, hora: v.hora || null, responsavelId: v.responsavelId || undefined, negocioId: pre.negocioId };
    return pre.id ? api(`/agenda/tarefas/${pre.id}`, { metodo: 'PATCH', corpo: { ...corpo, versao: pre.versao } })
      : api('/agenda/tarefas', { metodo: 'POST', corpo: { ...corpo, clienteId: crypto.randomUUID() } });
  }, 'Salvar');
}

/** O lançamento da conclusão: como terminou (vários), o que aconteceu, próxima ação. */
function janelaConcluir(tar) {
  const d = $('#janela');
  d.replaceChildren();
  d.append(el('h3', null, `Concluir · ${tar.titulo}`));
  const form = el('form');
  form.append(el('label', 'rotulo', 'Como terminou'));
  const caixas = el('div', 'desfechos');
  const marcados = new Set();
  Object.entries(ROT_DESFECHO).forEach(([k, r]) => {
    const b = el('button', 'botao vazado pequeno', r); b.type = 'button';
    b.onclick = () => { if (marcados.has(k)) { marcados.delete(k); b.classList.remove('ativa'); } else { marcados.add(k); b.classList.add('ativa'); } motivo.hidden = !marcados.has('perdido'); rotMotivo.hidden = motivo.hidden; };
    caixas.append(b);
  });
  form.append(caixas);
  const rotMotivo = el('label', 'rotulo', 'Motivo da perda'); const motivo = el('input'); rotMotivo.hidden = true; motivo.hidden = true;
  const relato = el('textarea'); relato.placeholder = 'O que aconteceu';
  const prox = el('input'); prox.placeholder = 'Próxima ação (vira tarefa nova)';
  const quando = el('input'); quando.type = 'date';
  form.append(rotMotivo, motivo, el('label', 'rotulo', 'O que aconteceu'), relato, el('label', 'rotulo', 'Próxima ação'), prox, el('label', 'rotulo', 'Quando'), quando);
  const erro = el('p', 'erro');
  const fim = el('div', 'fim');
  const cancelar = el('button', 'botao vazado pequeno', 'Cancelar'); cancelar.type = 'button'; cancelar.onclick = () => d.close();
  const ok = el('button', 'botao pequeno', 'Concluir'); ok.type = 'submit';
  fim.append(cancelar, ok); form.append(erro, fim);
  form.onsubmit = async (ev) => {
    ev.preventDefault(); erro.textContent = '';
    try {
      const r = await api(`/agenda/tarefas/${tar.id}/concluir`, { metodo: 'POST', corpo: {
        desfechos: [...marcados], relato: relato.value || undefined, motivoPerda: motivo.value || undefined,
        proximaAcao: prox.value ? { titulo: prox.value, venceEm: quando.value || undefined } : undefined, clienteId: crypto.randomUUID(),
      } });
      d.close();
      if (r.abrirLancamento?.tipo === 'pedido') janelaPedidoManual({ produtorId: r.abrirLancamento.produtorId, negocioId: r.abrirLancamento.negocioId });
      else if (r.abrirLancamento) janelaLancamento({ produtorId: r.abrirLancamento.produtorId, linha: { tipo: r.abrirLancamento.tipo === 'gd' ? 'gd' : 'venda' } });
      else desenhar();
    } catch (e) { erro.textContent = e.message; }
  };
  d.append(form);
  d.showModal();
}

function linhaTarefa(tar, compacta = false) {
  const ac = el('div', 'acoes');
  if (!['concluido', 'cancelado'].includes(tar.status)) {
    if (tar.tipo === 'visita' && !tar.checkinEm) ac.append(botao('Check-in', async () => {
      const pos = await new Promise((ok) => (navigator.geolocation ? navigator.geolocation.getCurrentPosition((p) => ok(p.coords), () => ok(null), { timeout: 4000 }) : ok(null)));
      try { await api(`/agenda/tarefas/${tar.id}/checkin`, { metodo: 'POST', corpo: pos ? { lat: pos.latitude, lng: pos.longitude } : {} }); desenhar(); } catch (e) { alerta(e.message); }
    }, 'botao vazado pequeno'));
    ac.append(botao('Concluir', () => janelaConcluir(tar), 'botao pequeno'));
    if (!compacta) ac.append(botao('Cancelar', () => janela(`Cancelar ${tar.codigo}`, [{ nome: 'motivo', rotulo: 'Motivo' }], (v) => api(`/agenda/tarefas/${tar.id}/cancelar`, { metodo: 'POST', corpo: v }), 'Cancelar tarefa'), 'botao vazado pequeno'));
  }
  const quando = tar.venceEm ? `${dia(tar.venceEm)}${tar.hora ? ` ${tar.hora}` : ''}` : 'sem data';
  return [ICONE_PRIO[tar.prioridade], tar.titulo + (tar.subtarefas.length ? ` (${tar.subtarefas.filter((s) => s.feita).length}/${tar.subtarefas.length})` : ''), tar.produtor ?? '—',
    tar.atrasada ? selo(quando, 'ruim') : quando, ROT_TIPO_TAR[tar.tipo], ...(compacta ? [] : [selo(ROT_STATUS_TAR[tar.status], tar.status === 'concluido' ? 'feito' : ''), tar.responsavel ?? '—']), ac];
}

TELAS_CRM.central = async function telaCentral(main) {
  estado.centralEscopo ??= 'consolidada';
  const c = await api(`/agenda/central?${qSafra()}&escopo=${estado.centralEscopo}`);
  const acoes = [];
  if (ehGestor()) {
    const esc = el('select');
    [['consolidada', 'Consolidada'], ['minha', 'Minha']].forEach(([k, r]) => { const o = el('option', null, r); o.value = k; esc.append(o); });
    esc.value = estado.centralEscopo; esc.onchange = () => { estado.centralEscopo = esc.value; desenhar(); };
    acoes.push(esc);
  }
  acoes.push(botao('Nova tarefa', () => janelaTarefa(), 'botao vazado'), botao('Lançar venda', () => janelaLancamento()));
  main.append(cabecalho('Central do Dia', `safra ${safraAtual()} · ${c.escopo === 'minha' ? 'minha visão' : 'consolidada'}`, acoes));
  const n = el('div', 'numeros');
  n.append(numeroCartao('Vendido', `${num(c.cartoes.vendido)} sc`), numeroCartao('Pipeline ponderado', `${num(c.cartoes.pipeline)} sc`),
    ...(c.cartoes.contraprestacaoProjetada !== null ? [numeroCartao('Contraprestação projetada', brl(c.cartoes.contraprestacaoProjetada))] : []),
    numeroCartao('Market share', c.cartoes.share === null ? '—' : `${String(c.cartoes.share).replace('.', ',')}%`, c.cartoes.share === null ? 'falta área da safra' : 'vendido ÷ potencial'));
  main.append(n);
  if (c.chips.length) {
    const ch = el('div', 'chips');
    c.chips.forEach((x) => ch.append(botao(`⚠ ${x.texto}`, () => { estado.aba = x.aba; desenhar(); }, 'chip')));
    main.append(ch);
  }
  const g = el('div', 'grade-2');
  g.append(secao(`✅ Fazer hoje (${c.fazerHoje.length})`, c.fazerHoje.length ? tabela(['', 'O quê', 'Cliente', 'Quando', 'Tipo', ''], c.fazerHoje.map((x) => linhaTarefa(x, true))) : vazio('Nada para hoje.')));
  g.append(secao('🔥 Oportunidades quentes', c.quentes.length ? tabela(['Negócio', 'Cliente', 'Híbrido', 'Volume', 'Prob.', ''], c.quentes.map((q) => [q.codigo, q.produtor, q.cultivar ?? '—', q.volume === null ? '—' : `${num(q.volume)} sc`, `${q.probabilidade}%`,
    botao('✓ Vendido', () => janelaLancamento({ produtorId: q.produtorId, linha: { cultivar: q.cultivar, sacas: q.volume } }), 'botao vazado pequeno')])) : vazio('Nenhum negócio com probabilidade ≥ 50%.')));
  main.append(g);
  const g2 = el('div', 'grade-2');
  const barras = (lista, campo, rot) => {
    if (!lista.length) return vazio('Sem dados nas últimas 8 semanas.');
    const max = Math.max(...lista.map((x) => x[campo]), 1);
    const caixa = el('div', 'barras');
    lista.forEach((x) => { const b = el('div', 'barra'); const f = el('span'); f.style.height = `${Math.max(4, (x[campo] / max) * 100)}%`; b.title = `${dia(x.semana)}: ${num(x[campo])} ${rot}`; b.append(f, el('small', null, dia(x.semana).slice(0, 5))); caixa.append(b); });
    return caixa;
  };
  g2.append(secao('Ritmo comercial (sc por semana)', barras(c.ritmo, 'sacas', 'sc')), secao('Radar de visitas (por semana)', barras(c.visitasPorSemana, 'visitas', 'visitas')));
  const mapa = el('div', 'mapa-mes');
  c.mapaDoMes.forEach((d) => { const x = el('div', `dia-mes ${d.visitas ? 'com-visita' : ''} ${d.dia === new Date().toISOString().slice(0, 10) ? 'hoje' : ''}`); x.append(el('b', null, d.dia.slice(8)), el('small', null, d.visitas || d.tarefas ? `${d.visitas}v · ${d.tarefas}t` : '')); mapa.append(x); });
  g2.append(secao('Mapa do mês (visitas · tarefas)', mapa));
  g2.append(secao('Risco de relacionamento', c.riscoRelacionamento.length ? tabela(['Cliente', 'Prioridade', 'Última visita'], c.riscoRelacionamento.map((r) => [r.nome, r.prioridade, r.ultimaVisita ? dia(r.ultimaVisita) : 'nunca'])) : vazio('Todos os P1/P2 visitados nos últimos 30 dias.')));
  main.append(g2);
};

TELAS_CRM.agenda = async function telaAgenda(main) {
  const { caixa, atual } = abas('agenda', [['abertas', 'Abertas'], ['semana', 'Semana'], ['encerradas', 'Encerradas']]);
  main.append(cabecalho('Agenda Mestre', 'nada some: conclui com desfecho ou cancela com motivo', [botao('Nova tarefa', () => janelaTarefa())]), caixa);
  let lista;
  if (atual === 'semana') {
    const ini = new Date(); ini.setDate(ini.getDate() - ((ini.getDay() + 6) % 7));
    const dias = [...Array(7)].map((_, i) => { const d = new Date(ini); d.setDate(ini.getDate() + i); return d.toISOString().slice(0, 10); });
    lista = await api(`/agenda/tarefas?de=${dias[0]}&ate=${dias[6]}`);
    const sem = el('div', 'semana');
    dias.forEach((d) => {
      const col = el('div', 'dia-semana');
      col.append(el('h4', null, `${['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'][dias.indexOf(d)]} ${d.slice(8)}/${d.slice(5, 7)}`));
      lista.filter((x) => x.venceEm === d && x.status !== 'cancelado').forEach((x) => {
        const c = el('button', `cartao-tarefa ${x.status === 'concluido' ? 'feita' : ''}`, `${ICONE_PRIO[x.prioridade]} ${x.hora ?? ''} ${x.titulo}${x.produtor ? ` · ${x.produtor}` : ''}`);
        c.onclick = () => janelaTarefa(x);
        col.append(c);
      });
      sem.append(col);
    });
    main.append(sem);
    return;
  }
  lista = await api(`/agenda/tarefas?status=${atual === 'abertas' ? 'abertas' : 'concluido'}`);
  if (atual === 'encerradas') lista = lista.concat(await api('/agenda/tarefas?status=cancelado'));
  if (!lista.length) { main.append(vazio(atual === 'abertas' ? 'Nenhuma tarefa aberta.' : 'Nada encerrado ainda.')); return; }
  main.append(tabela(['', 'O quê', 'Cliente', 'Quando', 'Tipo', 'Status', 'Responsável', ''], lista.map((x) => linhaTarefa(x)), (i) => {
    const x = lista[i];
    if (['concluido', 'cancelado'].includes(x.status)) {
      quadro(`${x.codigo} · ${x.titulo}`, el('p', 'sub', [ROT_STATUS_TAR[x.status], x.produtor, x.concluidaEm ? `em ${dia(x.concluidaEm)}` : null].filter(Boolean).join(' · ')),
        x.desfechos.length ? el('p', null, x.desfechos.map((d) => ROT_DESFECHO[d]).join(' · ')) : el('span'), el('p', null, x.relato ?? x.motivoCancelamento ?? ''));
    } else janelaTarefa(x);
  }));
};

TELAS_CRM.lixeira = async function telaLixeira(main) {
  const l = await api('/agenda/lixeira');
  main.append(cabecalho('Lixeira', 'o que foi cancelado, com o motivo'), el('p', 'sub', l.nota));
  if (!l.itens.length) { main.append(vazio('Lixeira vazia.')); return; }
  main.append(tabela(['Quando', 'O quê', 'Referência', 'Resumo', 'Motivo', ''], l.itens.map((i) => [i.em ? dia(i.em) : '—', i.tipoNome, i.ref ?? '—', i.resumo ?? '—', i.motivo ?? '—',
    i.restauravel && ehGestor() ? botao('Restaurar', async () => { try { await api(`/agenda/lixeira/${i.tipo}/${i.id}/restaurar`, { metodo: 'POST' }); desenhar(); } catch (e) { alerta(e.message); } }, 'botao vazado pequeno') : ''])));
};
