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
