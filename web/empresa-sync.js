// Sincronização central: aparelhos (e o que ficou neles) e a fila de conflitos.

const ROT_SYNC = { conflito: 'Conflito', recusado: 'Recusado', ok: 'Entregue', descartado: 'Descartado' };
const quando = (d) => (d ? new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function janelaCorrigirSync(item) {
  const d = $('#janela');
  d.replaceChildren(el('h3', null, `Corrigir · ${item.tipoNome}`));
  const form = el('form');
  const txt = el('textarea'); txt.rows = 10; txt.style.width = '100%'; txt.style.fontFamily = 'monospace';
  const { clienteId, ...resto } = item.corpo ?? {};
  txt.value = JSON.stringify(resto, null, 2);
  const erro = el('p', 'erro');
  const ok = el('button', 'botao', 'Enviar corrigido'); ok.type = 'submit';
  const fechar = botao('Fechar', () => d.close(), 'botao vazado'); fechar.type = 'button';
  const acoes = el('div', 'acoes'); acoes.append(ok, fechar);
  form.append(el('p', 'sub', `Recusado: ${item.erro}`), txt, erro, acoes);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    let corpo; try { corpo = JSON.parse(txt.value); } catch { erro.textContent = 'JSON inválido'; return; }
    try {
      const r = await api(`/sync/itens/${item.id}/resolver`, { metodo: 'POST', corpo: { acao: 'corrigir', corpo } });
      if (r.status !== 'ok') { erro.textContent = r.erro; return; }
      d.close(); desenhar();
    } catch (e) { erro.textContent = e.message; }
  };
  d.append(form);
  d.showModal();
}

TELAS_CRM.sync = async function telaSync(main) {
  const p = await api('/sync/painel');
  main.append(cabecalho('Sincronização', 'o que chegou dos aparelhos, o que ficou neles e o que espera decisão'));
  const n = el('div', 'numeros');
  n.append(numeroCartao('Entregues (7 dias)', num(p.semana.ok)), numeroCartao('Conflitos abertos', num(p.problemas.filter((x) => x.status === 'conflito').length)),
    numeroCartao('Recusados abertos', num(p.problemas.filter((x) => x.status === 'recusado').length)),
    numeroCartao('Parado em aparelho', num(p.aparelhos.reduce((t, a) => t + a.pendentes, 0)), 'itens ainda não enviados'));
  main.append(n);

  const resolver = (i, acao) => async () => {
    try {
      const r = await api(`/sync/itens/${i.id}/resolver`, { metodo: 'POST', corpo: { acao } });
      if (r.status !== 'ok' && r.status !== 'descartado') alerta(`Ainda não entrou: ${r.erro}`);
      desenhar();
    } catch (e) { alerta(e.message); }
  };
  if (p.problemas.length) {
    main.append(secao('Fila central: espera decisão', tabela(['Recebido', 'Quem', 'O quê', 'Situação', 'Motivo', ''], p.problemas.map((i) => {
      const acoes = el('div', 'acoes');
      if (i.status === 'conflito') acoes.append(botao('Aplicar mesmo assim', resolver(i, 'aplicar'), 'botao pequeno'));
      else acoes.append(botao('Corrigir', () => janelaCorrigirSync(i), 'botao pequeno'));
      acoes.append(botao('Descartar', resolver(i, 'descartar'), 'botao vazado pequeno'));
      return [quando(i.recebidoEm), i.usuario ?? '—', i.tipoNome, el('span', `selo ${i.status === 'conflito' ? '' : 'ruim'}`, ROT_SYNC[i.status]), i.erro ?? '—', acoes];
    }), (k) => {
      const i = p.problemas[k];
      quadro(`${i.tipoNome} · ${ROT_SYNC[i.status]}`, el('p', 'sub', `feito no aparelho em ${quando(i.feitoEm)} · ${i.tentativas} tentativa(s)`),
        el('h4', null, 'O que o aparelho mandou'), el('pre', null, JSON.stringify(i.corpo, null, 2)),
        ...(i.atual ? [el('h4', null, 'Como está no servidor'), el('pre', null, JSON.stringify(i.atual, null, 2))] : []));
    })));
  } else main.append(el('p', 'vazio', 'Nenhum conflito: tudo que chegou entrou.'));

  main.append(secao('Aparelhos', p.aparelhos.length ? tabela(['Quem', 'Aparelho', 'Último envio', 'Última leitura', 'Ainda no aparelho', ''], p.aparelhos.map((a) => [
    a.usuario, a.descricao ? a.descricao.slice(0, 40) : a.dispositivo.slice(0, 8), quando(a.ultimoEnvio), quando(a.ultimaLeitura),
    a.pendentes ? `${num(a.pendentes)} desde ${quando(a.maisAntigoEm)}` : '—', a.parado ? el('span', 'selo ruim', 'parado há mais de 1 dia') : '',
  ])) : vazio('Nenhum aparelho sincronizou ainda.')));
};
