// Conferência da carga: o que o CRM antigo mostra × o que o colheit.ai calcula.
const NOMES_CAMPO = { vendido: 'Vendido (sc)', bonificado: 'Bonificado (sc)', pedido: 'Em pedido (sc)', faturado: 'Faturado (sc)', contraprestacao: 'Contraprestação (R$)' };
const fmtCampo = (f, v) => (v === null || v === undefined ? '—' : f === 'contraprestacao' ? brl(v) : num(v));
const fmtDif = (f, v) => (v === null || v === undefined ? '' : v === 0 ? '=' : `${v > 0 ? '+' : ''}${fmtCampo(f, v)}`);

function desenharConferencia(main, c) {
  const r = c.resumo;
  main.append(cabecalho('Conferência', `${c.arquivo ?? 'arquivo'} · ${dia(c.criadoEm)} · ${c.campos.map((f) => NOMES_CAMPO[f]).join(', ')}`));
  const volta = el('div', 'acoes'); volta.append(botao('← Todas as conferências', () => { estado.conferencia = null; desenhar(); }, 'botao vazado')); main.append(volta);
  const n = el('div', 'numeros');
  n.append(numeroCartao('Clientes que batem', `${r.iguais} de ${r.clientes}`), numeroCartao('Com diferença', String(r.diferentes)),
    numeroCartao('Sem cliente no colheit.ai', String(r.semCliente)), numeroCartao('Só no colheit.ai', String(r.soNoColheit)));
  main.append(n);
  main.append(el('p', 'sub', 'Diferença = colheit.ai − CRM antigo. Vendido e bonificado vêm do livro de movimentações; pedido e faturado, do pedido oficial (ou do lançado, sem oficial); contraprestação, do projetado. Célula vazia no arquivo não entra na comparação.'));
  for (const s of c.safras) {
    const caixa = el('div');
    if (s.aviso) caixa.append(el('p', 'aviso', s.aviso));
    caixa.append(tabela(['', ...c.campos.flatMap((f) => [`${NOMES_CAMPO[f]} CRM`, 'colheit.ai', 'Dif.'])],
      [['Total da safra', ...c.campos.flatMap((f) => [fmtCampo(f, s.totais[f].crm), fmtCampo(f, s.totais[f].nosso), fmtDif(f, s.totais[f].dif)])]]));
    const linhas = s.linhas.map((l) => [
      `${l.ok ? '✓' : '✖'} ${l.produtor ?? `${l.cliente} (não encontrado)`}`,
      ...c.campos.flatMap((f) => { const x = l.campos[f]; return [fmtCampo(f, x.crm), fmtCampo(f, x.nosso), x.ok === false ? `⚠ ${fmtDif(f, x.dif)}` : fmtDif(f, x.dif)]; }),
    ]);
    for (const x of s.soNoColheit) linhas.push([`➕ ${x.produtor} (só no colheit.ai)`, ...c.campos.flatMap((f) => ['—', fmtCampo(f, x[f]), ''])]);
    caixa.append(tabela(['Cliente', ...c.campos.flatMap((f) => [`${NOMES_CAMPO[f]} CRM`, 'colheit.ai', 'Dif.'])], linhas,
      (i) => { const l = s.linhas[i] ?? s.soNoColheit[i - s.linhas.length]; if (l?.produtorId) { estado.fichaCliente = l.produtorId; estado.aba = 'clientes'; desenhar(); } }));
    main.append(secao(`Safra ${s.safra}`, caixa));
  }
  if (c.semSafra?.length) main.append(secao('Linhas sem safra reconhecida', el('p', 'sub', c.semSafra.map((x) => `linha ${x.numero}: ${x.valor ?? 'vazia'}`).join(' · '))));
}

TELAS_CRM.conferencia = async function telaConferencia(main) {
  if (!ehGestor()) { main.append(cabecalho('Conferência da carga', ''), vazio('Só o gestor confere a carga.')); return; }
  if (estado.conferencia) { desenharConferencia(main, await api(`/conferencia/${estado.conferencia}`)); return; }
  const lista = await api('/conferencia');
  main.append(cabecalho('Conferência da carga', 'CRM antigo × colheit.ai, safra a safra, cliente a cliente'));
  main.append(el('p', 'sub', 'Suba uma planilha (CSV ou .xlsx) com o que o CRM antigo mostra: uma linha por safra e cliente, com as colunas Safra, Cliente (ou CPF/CNPJ) e qualquer das colunas Vendido, Bonificado, Pedido, Faturado, Contraprestação. Nada é corrigido aqui: a diferença mostra onde olhar.'));
  const nova = botao('Conferir arquivo', () => {
    janela('Conferir arquivo do CRM antigo', [
      { nome: 'safra', rotulo: 'Safra (se a planilha não tiver a coluna)', opcoes: [['', '—'], ...SAFRAS.map((s) => [s, s])], valor: '', obrigatorio: false },
    ], async (v) => new Promise((ok, falha) => {
      escolherArquivo('.xlsx,.csv,text/csv', async (arq) => {
        try {
          const q = new URLSearchParams({ nome: arq.name, ...(v.safra ? { safra: v.safra } : {}) });
          const c = await enviarArquivo(`/conferencia?${q}`, arq);
          estado.conferencia = c.id; ok(); desenhar();
        } catch (e) { falha(e); }
      });
    }), 'Escolher arquivo');
  });
  const a = el('div', 'acoes'); a.append(nova); main.append(a);
  if (!lista.length) { main.append(vazio('Nenhuma conferência feita ainda.')); return; }
  main.append(tabela(['Quando', 'Arquivo', 'Safras', 'Batem', 'Com diferença', 'Sem cliente', 'Por'],
    lista.map((c) => [dia(c.criadoEm), c.arquivo ?? '—', c.safras.join(', '), `${c.resumo.iguais} de ${c.resumo.clientes}`, String(c.resumo.diferentes), String(c.resumo.semCliente), c.por ?? '—']),
    (i) => { estado.conferencia = lista[i].id; desenhar(); }));
};
