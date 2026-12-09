// Busca global, sino de avisos, "atualizar tudo" e o organizador do menu.

const ROT_BUSCA = { cliente: 'Clientes', negocio: 'Negócios', movimentacao: 'Lançamentos', tarefa: 'Tarefas', pedido_oficial: 'Pedidos da companhia', parceiro: 'Parceiros' };
const semAcentoWeb = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function ir(aba) { estado.aba = aba; $('#janela')?.open && $('#janela').close(); desenhar(); }

/** Barra do menu: busca, sino com contador e atualizar tudo. */
globalThis.ferramentasDoMenu = function ferramentasDoMenu() {
  const caixa = el('div', 'ferramentas');
  const busca = el('input', 'busca-global'); busca.type = 'search'; busca.placeholder = 'Buscar telas e registros…'; busca.setAttribute('aria-label', 'Buscar');
  busca.onkeydown = (ev) => { if (ev.key === 'Enter' && busca.value.trim().length >= 2) janelaBusca(busca.value.trim()); };
  const linha = el('div', 'ferramentas-linha');
  const sino = el('button', 'sino', '🔔'); sino.title = 'Avisos'; sino.setAttribute('aria-label', 'Avisos');
  const bolha = el('span', 'bolha'); bolha.hidden = true; sino.append(bolha);
  sino.onclick = () => janelaSino();
  const atualizar = el('button', 'atualizar-tudo', '↻ Atualizar tudo');
  atualizar.onclick = async () => {
    atualizar.disabled = true;
    try {
      const r = await api('/crm/atualizar', { metodo: 'POST', corpo: { safra: safraAtual() } });
      estado.ultimaAtualizacao = r;
      await desenhar();
    } catch (e) { alerta(e.message); atualizar.disabled = false; }
  };
  linha.append(sino, atualizar);
  caixa.append(busca, linha);
  if (estado.ultimaAtualizacao) caixa.append(el('small', 'sub', `atualizado às ${new Date(estado.ultimaAtualizacao.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`));
  api(`/crm/notificacoes?${qSafra()}`).then((n) => { estado.sino = n; bolha.textContent = n.naoLidas; bolha.hidden = !n.naoLidas; }).catch(() => {});
  return caixa;
};

async function janelaBusca(q) {
  const d = $('#janela');
  d.replaceChildren(el('h3', null, `Buscar “${q}”`));
  // Telas e seções pelo nome, sem ir ao servidor.
  const telasAchadas = GRUPOS.flatMap(([g, itens]) => itens.map(([id, nome]) => ({ id, nome, g }))).filter((x) => semAcentoWeb(x.nome).includes(semAcentoWeb(q)) || semAcentoWeb(x.g).includes(semAcentoWeb(q)));
  if (telasAchadas.length) {
    d.append(el('h4', null, 'Telas'));
    telasAchadas.forEach((x) => { const b = el('button', 'resultado-busca', `${x.g ? `${x.g} › ` : ''}${x.nome}`); b.onclick = () => ir(x.id); d.append(b); });
  }
  const carregando = el('p', 'sub', 'Buscando nos registros…'); d.append(carregando);
  const fechar = botao('Fechar', () => d.close(), 'botao vazado'); fechar.type = 'button';
  d.showModal();
  try {
    const r = await api(`/crm/busca?q=${encodeURIComponent(q)}`);
    carregando.remove();
    if (!r.grupos.length && !telasAchadas.length) d.append(vazio('Nada encontrado.'));
    for (const g of r.grupos) {
      d.append(el('h4', null, ROT_BUSCA[g.tipo] ?? g.tipo));
      g.itens.forEach((i) => {
        const b = el('button', 'resultado-busca'); b.append(el('b', null, i.titulo), el('small', null, i.detalhe ? ` · ${i.detalhe}` : ''));
        b.onclick = () => ir(g.aba); d.append(b);
      });
    }
  } catch (e) { carregando.textContent = e.message; }
  d.append(fechar);
}

async function janelaSino() {
  const n = await api(`/crm/notificacoes?${qSafra()}`);
  const d = $('#janela');
  d.replaceChildren(el('h3', null, 'Avisos'));
  if (!n.avisos.length) d.append(vazio('Nada pedindo atenção.'));
  n.avisos.forEach((a) => {
    const b = el('button', `resultado-busca ${a.lida ? 'lida' : ''}`, `${a.lida ? '' : '● '}${a.texto}`);
    b.onclick = async () => { await api('/crm/notificacoes/lidas', { metodo: 'POST', corpo: { chaves: [a.chave] } }).catch(() => {}); ir(a.aba); };
    d.append(b);
  });
  const acoes = el('div', 'acoes');
  if (n.naoLidas) acoes.append(botao('Marcar todos como lidos', async () => { await api('/crm/notificacoes/lidas', { metodo: 'POST', corpo: { chaves: n.avisos.filter((a) => !a.lida).map((a) => a.chave) } }); d.close(); desenhar(); }, 'botao vazado'));
  const f = botao('Fechar', () => d.close(), 'botao vazado'); f.type = 'button';
  acoes.append(f); d.append(acoes);
  d.showModal();
}

/** Ordem (subir/descer dentro do grupo) e ocultar, por usuário. */
globalThis.janelaOrganizarMenu = function janelaOrganizarMenu(grupos, existe) {
  const pref = structuredClone(estado.preferencias?.menu ?? { ordem: [], ocultos: [] });
  const d = $('#janela');
  const desenharLista = () => {
    d.replaceChildren(el('h3', null, 'Organizar menu'), el('p', 'sub', 'A ordem vale dentro de cada grupo. Tela oculta continua acessível pela busca.'));
    const todas = grupos.flatMap(([, itens]) => itens.filter(([id]) => existe[id]).map(([id]) => id));
    const ordem = [...pref.ordem.filter((id) => todas.includes(id)), ...todas.filter((id) => !pref.ordem.includes(id))];
    grupos.forEach(([g, itens]) => {
      const ids = ordem.filter((id) => itens.some(([x]) => x === id));
      if (!ids.length) return;
      d.append(el('h4', null, g || 'Início'));
      ids.forEach((id, i) => {
        const nome = itens.find(([x]) => x === id)[1];
        const l = el('div', 'linha-menu');
        const vis = el('input'); vis.type = 'checkbox'; vis.checked = !pref.ocultos.includes(id);
        vis.onchange = () => { pref.ocultos = vis.checked ? pref.ocultos.filter((x) => x !== id) : [...pref.ocultos, id]; };
        const mover = (dir) => () => { const j = ordem.indexOf(id), k = ordem.indexOf(ids[i + dir]); if (k < 0) return; [ordem[j], ordem[k]] = [ordem[k], ordem[j]]; pref.ordem = ordem; desenharLista(); };
        const sobe = botao('↑', mover(-1), 'botao vazado pequeno'); sobe.disabled = i === 0;
        const desce = botao('↓', mover(1), 'botao vazado pequeno'); desce.disabled = i === ids.length - 1;
        const rot = el('label'); rot.append(vis, el('span', null, ` ${nome}`));
        l.append(rot, sobe, desce); d.append(l);
      });
    });
    const acoes = el('div', 'acoes');
    acoes.append(botao('Salvar', async () => {
      try { estado.preferencias = await api('/crm/preferencias', { metodo: 'PUT', corpo: { menu: { ordem: pref.ordem, ocultos: pref.ocultos } } }); d.close(); desenhar(); } catch (e) { alerta(e.message); }
    }), botao('Voltar ao padrão', async () => { estado.preferencias = await api('/crm/preferencias', { metodo: 'PUT', corpo: { menu: { ordem: [], ocultos: [] } } }); d.close(); desenhar(); }, 'botao vazado'),
    botao('Fechar', () => d.close(), 'botao vazado'));
    d.append(acoes);
  };
  desenharLista();
  d.showModal();
};
