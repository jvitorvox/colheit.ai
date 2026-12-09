// Registro (texto livre do dia → propostas) e Aprovações.

const ROT_PROPOSTA = { venda: '💰 Venda', gd: '🌱 GD', tarefa: '📌 Tarefa', visita: '🤝 Visita', perdido: '✖ Perdido' };

/** Cartão de uma proposta pendente: campos corrigíveis, Aprovar e Rejeitar. */
function cartaoProposta(p, produtores, aoDecidir) {
  const c = el('div', 'cartao proposta');
  const d = p.dados ?? {};
  const topo = el('div', 'proposta-topo');
  topo.append(el('b', null, ROT_PROPOSTA[p.tipo] ?? p.tipo), el('span', null, p.resumo),
    el('span', `selo ${p.leitor === 'ia' ? 'azul' : ''}`, p.leitor === 'ia' ? `IA · ${Math.round((p.confianca ?? 0) * 100)}%` : 'regras'));
  c.append(topo);
  if (p.trecho) c.append(el('p', 'sub', `“${p.trecho}”`));
  const campos = el('div', 'grade-form');
  const pega = {};
  const campo = (chave, rotulo, entrada) => { pega[chave] = entrada; const l = el('label', 'campo-l'); l.append(el('span', 'rotulo', rotulo), entrada); campos.append(l); };
  const inp = (tipo, valor) => { const i = el('input'); i.type = tipo; if (tipo === 'number') i.step = 'any'; if (valor !== null && valor !== undefined) i.value = valor; return i; };
  const sel = (opcoes, valor) => { const s = el('select'); opcoes.forEach(([v, r]) => { const o = el('option', null, r); o.value = v; s.append(o); }); s.value = valor ?? ''; return s; };
  campo('produtorId', 'Cliente', sel([['', p.tipo === 'tarefa' ? '— sem cliente —' : '— escolha —'], ...produtores.map((x) => [x.id, x.nome])], d.produtorId));
  if (p.tipo === 'venda' || p.tipo === 'gd') {
    campo('cultivar', 'Híbrido', inp('text', d.cultivar)); campo('sacas', 'Sacas', inp('number', d.sacas)); campo('data', 'Data', inp('date', d.data));
  } else if (p.tipo === 'tarefa') {
    campo('titulo', 'O que fazer', inp('text', d.titulo)); campo('tipo', 'Tipo', sel(Object.entries(ROT_TIPO_TAR), d.tipo));
    campo('venceEm', 'Data', inp('date', d.venceEm)); campo('prioridade', 'Prioridade', sel(Object.entries(ROT_PRIO), d.prioridade ?? 'importante'));
  } else if (p.tipo === 'perdido') campo('motivo', 'Motivo', inp('text', d.motivo));
  else campo('observacao', 'O que aconteceu', inp('text', d.observacao));
  c.append(campos);
  const erro = el('p', 'erro');
  const ler = () => Object.fromEntries(Object.entries(pega).map(([k, e]) => [k, e.type === 'number' ? (e.value === '' ? null : Number(e.value)) : (e.value || null)]));
  const linhaAcoes = el('div', 'acoes');
  linhaAcoes.append(
    botao('Aprovar', async () => {
      try { await api(`/registro/propostas/${p.id}/aprovar`, { metodo: 'POST', corpo: { dados: ler() } }); aoDecidir(); } catch (e) { erro.textContent = e.message; }
    }),
    botao('Rejeitar', async () => {
      const motivo = prompt('Motivo (opcional)') ?? null;
      try { await api(`/registro/propostas/${p.id}/rejeitar`, { metodo: 'POST', corpo: { motivo } }); aoDecidir(); } catch (e) { erro.textContent = e.message; }
    }, 'botao vazado'),
  );
  c.append(erro, linhaAcoes);
  return c;
}

TELAS_CRM.registro = async function telaRegistro(main) {
  const [est, registros, produtores] = await Promise.all([api('/registro/estado'), api(`/registro?${qSafra()}`), api('/cadastro/produtores')]);
  main.append(cabecalho('Registro', est.ligado ? `leitura por IA (${est.provedor}) · você aprova cada item` : 'leitura por regras · IA desligada · você aprova cada item'));
  if (!est.ligado) main.append(el('p', 'aviso', 'A IA está desligada até a escolha do provedor. O texto é lido por regras: escreva quem, o quê e quanto — "vendi 300 sc FS695 ao Ademir", "amanhã ligar para o Pereira", "visitei a Marli".'));
  const form = el('form', 'registro');
  const txt = el('textarea'); txt.rows = 5; txt.placeholder = 'Como foi o dia? Uma frase por acontecimento.'; txt.required = true;
  const erro = el('p', 'erro');
  const enviar = el('button', 'botao', 'Ler e propor'); enviar.type = 'submit';
  form.append(txt, erro, enviar);
  form.onsubmit = async (ev) => {
    ev.preventDefault(); enviar.disabled = true;
    try { await api('/registro', { metodo: 'POST', corpo: { safra: safraAtual(), texto: txt.value } }); desenhar(); } catch (e) { erro.textContent = e.message; enviar.disabled = false; }
  };
  main.append(form);
  main.append(barraAudioArquivo(est));
  if (est.assistente) main.append(painelAssistente(est.assistente));
  const pendentes = registros.filter((r) => r.situacao === 'aguardando_transcricao');
  if (pendentes.length && est.ligado) {
    const x = el('div', 'acoes');
    x.append(botao(`Ler ${pendentes.length} áudio(s) pendente(s) com IA`, async () => {
      try { const r = await api('/registro/pendentes/ler', { metodo: 'POST' }); if (r.falhas?.length) alerta(`${r.falhas.length} áudio(s) não foram lidos: ${r.falhas[0].erro}`); desenhar(); } catch (e) { alerta(e.message); }
    }, 'botao vazado'));
    main.append(x);
  }
  if (!registros.length) { main.append(vazio('Nenhum registro nesta safra.')); return; }
  for (const r of registros) {
    const s = el('div', 'registro-item');
    const fonte = r.origem === 'audio' ? ' · áudio' : r.origem === 'arquivo' ? ` · arquivo${r.arquivo ? ` ${r.arquivo}` : ''}` : '';
    const leitor = r.situacao === 'aguardando_transcricao' ? 'aguardando transcrição' : r.leitor === 'ia' ? 'IA' : r.leitor === 'nenhum' ? '—' : 'regras';
    s.append(el('p', 'sub', `${dia(r.criadoEm)} · ${r.por ?? '—'}${fonte} · ${leitor}`));
    if (r.midiaId) s.append(tocadorAudio(r.midiaId));
    if (r.situacao === 'aguardando_transcricao') s.append(transcreverAMao(r));
    else if (r.texto) s.append(el('blockquote', null, r.texto));
    if (r.aviso) s.append(el('p', 'aviso', r.aviso));
    for (const p of r.propostas) {
      if (p.status === 'pendente') s.append(cartaoProposta(p, produtores, desenhar));
      else s.append(el('p', `decidida ${p.status}`, `${p.status === 'aprovada' ? '✓' : '✖'} ${p.resumo}${p.resultado?.movimentacao ? ` · ${p.resultado.movimentacao}` : ''}${p.resultado?.tarefa ? ` · ${p.resultado.tarefa}` : ''}${p.motivo ? ` · ${p.motivo}` : ''}`));
    }
    s.classList.add('cartao'); main.append(s);
  }
};

function tocadorAudio(midiaId) {
  const caixa = el('div', 'acoes');
  caixa.append(botao('▶ Ouvir áudio', async () => {
    try { const m = await midiaUrl(midiaId); const a = document.createElement('audio'); a.controls = true; a.src = m.url; caixa.replaceChildren(a); a.play().catch(() => {}); } catch (e) { alerta(e.message); }
  }, 'botao vazado'));
  return caixa;
}

function transcreverAMao(r) {
  const f = el('form', 'registro');
  const t = el('textarea'); t.rows = 3; t.required = true; t.placeholder = 'Ouça e escreva o que foi dito. O texto é lido como um registro comum.';
  const erro = el('p', 'erro');
  const b = el('button', 'botao', 'Transcrever à mão'); b.type = 'submit';
  f.append(t, erro, b);
  f.onsubmit = async (ev) => {
    ev.preventDefault(); b.disabled = true;
    try { await api(`/registro/${r.id}/transcricao`, { metodo: 'POST', corpo: { texto: t.value } }); desenhar(); } catch (e) { erro.textContent = e.message; b.disabled = false; }
  };
  return f;
}

function barraAudioArquivo(est) {
  const caixa = el('div', 'acoes');
  const erro = el('p', 'erro');
  const mandarAudio = async (blob) => {
    try { await enviarArquivo(`/registro/audio?${qSafra()}`, blob); desenhar(); } catch (e) { erro.textContent = e.message; }
  };
  let gravador = null, pedacos = [];
  const gravar = botao('🎙 Gravar áudio', async () => {
    if (gravador) { gravador.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { erro.textContent = 'este navegador não grava áudio; envie um arquivo'; return; }
    try {
      const fluxo = await navigator.mediaDevices.getUserMedia({ audio: true });
      gravador = new MediaRecorder(fluxo); pedacos = [];
      gravador.ondataavailable = (ev) => pedacos.push(ev.data);
      gravador.onstop = () => {
        fluxo.getTracks().forEach((x) => x.stop());
        const blob = new Blob(pedacos, { type: (gravador.mimeType || 'audio/webm').split(';')[0] });
        gravador = null; gravar.textContent = '🎙 Gravar áudio';
        mandarAudio(blob);
      };
      gravador.start(); gravar.textContent = '■ Parar e enviar';
    } catch (e) { erro.textContent = `microfone indisponível: ${e.message}`; }
  }, 'botao vazado');
  const subir = botao('Enviar arquivo de áudio', () => escolherArquivo('audio/*', mandarAudio), 'botao vazado');
  const plaud = botao('Transcrição do Plaud (.txt, .md, .srt)', () => escolherArquivo('.txt,.md,.srt,.vtt,text/plain', async (arq) => {
    await enviarArquivo(`/registro/arquivo?${qSafra()}&nome=${encodeURIComponent(arq.name)}`, arq); desenhar();
  }), 'botao vazado');
  caixa.append(gravar, subir, plaud);
  const s = el('div');
  s.append(el('p', 'sub', est.ligado ? 'Áudio é transcrito e lido na hora. Arquivo do Plaud é lido como texto.' : 'Sem IA, o áudio fica guardado aguardando transcrição: ouça e transcreva à mão, ou leia depois que a IA for ligada. Arquivo do Plaud é lido por regras.'), caixa, erro);
  return secao('Áudio e arquivos', s);
}

let conversaAssistente = null;
function painelAssistente(a) {
  const s = el('div');
  if (!a.ligado) {
    s.append(el('p', 'sub', `Desligado: ${a.motivo ?? 'escolha do provedor de IA pendente'}. Quando ligado, responde sobre a carteira e propõe registros, que só valem depois da sua aprovação.`));
    return secao('Assistente', s);
  }
  const conversa = el('div', 'conversa');
  const f = el('form', 'registro');
  const t = el('textarea'); t.rows = 2; t.required = true; t.placeholder = 'Pergunte sobre clientes, carteira, tarefas… ou peça "registre que vendi 200 sc ao Pereira".';
  const erro = el('p', 'erro');
  const b = el('button', 'botao', 'Perguntar'); b.type = 'submit';
  f.append(t, erro, b);
  f.onsubmit = async (ev) => {
    ev.preventDefault(); b.disabled = true; erro.textContent = '';
    const pergunta = t.value;
    conversa.append(el('p', 'fala-pessoa', pergunta));
    try {
      const r = await api('/registro/assistente', { metodo: 'POST', corpo: { pergunta, safra: safraAtual(), conversaId: conversaAssistente } });
      conversaAssistente = r.conversaId;
      conversa.append(el('p', 'fala-ia', r.resposta));
      if (r.propostas?.length) conversa.append(el('p', 'aviso', `${r.propostas.length} proposta(s) criada(s): aprove em Aprovações ou abaixo depois de atualizar.`));
      t.value = '';
    } catch (e) { erro.textContent = e.message; }
    b.disabled = false;
  };
  const nova = botao('Nova conversa', () => { conversaAssistente = null; conversa.replaceChildren(); }, 'botao vazado');
  s.append(conversa, f, nova);
  return secao('Assistente', s);
}

TELAS_CRM.aprovacoes = async function telaAprovacoes(main) {
  const [a, produtores] = await Promise.all([api(`/registro/aprovacoes?${qSafra()}`), api('/cadastro/produtores')]);
  main.append(cabecalho('Aprovações', `${a.total} item(ns) esperando alguém dizer sim · safra ${a.safra}`));
  const n = el('div', 'numeros');
  const ir = (aba) => () => { estado.aba = aba; desenhar(); };
  n.append(numeroCartao('Propostas do Registro', String(a.propostas.length)));
  if (ehGestor()) n.append(numeroCartao('Importações em prévia', String(a.importacoes.length)), numeroCartao('Pedidos oficiais sem cliente', String(a.pedidosSemCliente)));
  n.append(numeroCartao('Ajustes de CRM', String(a.ajustes)));
  main.append(n);
  const atalhos = [];
  if (a.importacoes.length) atalhos.push(botao(`Revisar ${a.importacoes.length} importação(ões)`, ir('importacao'), 'botao vazado'));
  if (a.pedidosSemCliente) atalhos.push(botao(`Conciliar ${a.pedidosSemCliente} pedido(s)`, ir('oficial'), 'botao vazado'));
  if (a.ajustes) atalhos.push(botao(`Ver ${a.ajustes} ajuste(s)`, ir('ajustes'), 'botao vazado'));
  if (atalhos.length) { const x = el('div', 'acoes'); x.append(...atalhos); main.append(x); }
  if (!a.propostas.length) { main.append(vazio('Nenhuma proposta pendente.')); return; }
  const caixa = el('div');
  a.propostas.forEach((p) => caixa.append(cartaoProposta({ ...p, resumo: `${p.resumo}${p.por ? ` · por ${p.por}` : ''}` }, produtores, desenhar)));
  main.append(secao('Propostas do Registro', caixa));
};
