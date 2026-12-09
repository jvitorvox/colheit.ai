// O adaptador de IA do Registro. DESLIGADO por padrão.
//
// Liga só com as três chaves juntas:
//   IA_COMERCIAL=ligado   — a decisão de usar IA no comercial (separada da
//                           captura de campo, que tem o próprio interruptor);
//   IA_CHAVE              — a chave do provedor;
//   IA_PLANO=sem-treino   — a declaração de que o plano não treina com os dados.
// Faltando uma, o Registro segue com o leitor por regras e diz isso na tela.
//
// O provedor recebe o texto que a pessoa escreveu e a lista de híbridos do
// catálogo, nada mais: nem tenant, nem carteira, nem telefone. Quem é o
// cliente citado é resolvido aqui dentro, contra a carteira, depois.
//
// Trocar de provedor é escrever outra função com a mesma assinatura:
//   (texto, { cultivares, hoje }) => Promise<Array<acao>>
// e registrá-la em PROVEDORES.

const ESQUEMA = {
  type: 'object',
  properties: {
    acoes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tipo: { type: 'string', enum: ['venda', 'gd', 'tarefa', 'visita', 'perdido'] },
          trecho: { type: 'string' },
          cliente: { type: 'string', nullable: true },
          cultivar: { type: 'string', nullable: true },
          sacas: { type: 'number', nullable: true },
          data: { type: 'string', nullable: true },
          titulo: { type: 'string', nullable: true },
          tipoTarefa: { type: 'string', enum: ['tarefa', 'visita', 'ligacao', 'reuniao'], nullable: true },
          motivo: { type: 'string', nullable: true },
          confianca: { type: 'number' },
        },
        required: ['tipo', 'trecho', 'confianca'],
      },
    },
  },
  required: ['acoes'],
};

const INSTRUCAO = `Você lê o registro do dia de um consultor comercial de sementes no Brasil e lista as ações que ele relata.
Tipos: venda (vendeu/fechou sacas), gd (área de geração de demanda), tarefa (algo a fazer: ligar, visitar, levar), visita (visita ou conversa que já aconteceu), perdido (cliente desistiu ou comprou do concorrente).
Regras: NÃO INVENTE; o que não foi dito fica null. "cliente" é o nome como foi escrito. "data" em AAAA-MM-DD, resolvendo hoje/amanhã a partir da data informada. "trecho" é a frase de onde saiu a ação. "confianca" de 0 a 1.`;

function gemini({ chave, modelo = process.env.IA_MODELO || 'gemini-2.5-flash', timeoutMs = Number(process.env.IA_TIMEOUT_MS) || 20_000, chamar = fetch }) {
  return async (texto, { cultivares = [], hoje = new Date() } = {}) => {
    const corpo = {
      contents: [{ role: 'user', parts: [{ text: INSTRUCAO }, { text: `Hoje: ${hoje.toISOString().slice(0, 10)}\nHíbridos do catálogo: ${cultivares.join(', ') || '—'}\n\nRegistro:\n${texto}` }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: ESQUEMA },
    };
    const r = await chamar(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': chave },
      body: JSON.stringify(corpo), signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`provedor respondeu ${r.status}`);
    const j = await r.json();
    const txt = j?.candidates?.[0]?.content?.parts?.[0]?.text;
    return JSON.parse(txt ?? '{"acoes":[]}').acoes ?? [];
  };
}

/** Transcrição literal de áudio (nota de voz, gravação do Plaud). */
function geminiTranscrever({ chave, modelo = process.env.IA_MODELO || 'gemini-2.5-flash', timeoutMs = 60_000, chamar = fetch }) {
  return async (bytes, mime) => {
    const corpo = {
      contents: [{ role: 'user', parts: [
        { text: 'Transcreva literalmente este áudio em português do Brasil. Não resuma, não corrija, não invente. Devolva só o texto.' },
        { inlineData: { mimeType: String(mime).split(';')[0], data: Buffer.from(bytes).toString('base64') } },
      ] }],
      generationConfig: { temperature: 0 },
    };
    const r = await chamar(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': chave }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`provedor respondeu ${r.status}`);
    const j = await r.json();
    return (j?.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim();
  };
}

/**
 * Uma volta de conversa com ferramentas. Recebe as mensagens no formato
 * neutro { papel: 'usuario'|'assistente'|'ferramenta', texto?, chamadas?, resultado? }
 * e devolve { texto } ou { chamadas: [{ nome, args }] }.
 */
function geminiConversar({ chave, modelo = process.env.IA_MODELO || 'gemini-2.5-flash', timeoutMs = 30_000, chamar = fetch }) {
  return async ({ sistema, mensagens, ferramentas }) => {
    const contents = mensagens.map((m) => {
      if (m.papel === 'usuario') return { role: 'user', parts: [{ text: m.texto }] };
      if (m.papel === 'assistente') return { role: 'model', parts: m.chamadas ? m.chamadas.map((c) => ({ functionCall: { name: c.nome, args: c.args } })) : [{ text: m.texto }] };
      return { role: 'user', parts: m.resultados.map((x) => ({ functionResponse: { name: x.nome, response: { conteudo: x.resultado } } })) };
    });
    const corpo = {
      systemInstruction: { parts: [{ text: sistema }] }, contents,
      tools: [{ functionDeclarations: ferramentas.map((f) => ({ name: f.nome, description: f.descricao, parameters: f.parametros })) }],
      generationConfig: { temperature: 0.2 },
    };
    const r = await chamar(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': chave }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`provedor respondeu ${r.status}`);
    const partes = (await r.json())?.candidates?.[0]?.content?.parts ?? [];
    const chamadas = partes.filter((x) => x.functionCall).map((x) => ({ nome: x.functionCall.name, args: x.functionCall.args ?? {} }));
    return chamadas.length ? { chamadas } : { texto: partes.map((x) => x.text ?? '').join('').trim() };
  };
}

const PROVEDORES = {
  gemini: (o) => ({ ler: gemini(o), transcrever: geminiTranscrever(o), conversar: geminiConversar(o) }),
};

let injetado = null;
/**
 * Para teste: troca o provedor (ou null para voltar ao das variáveis). Aceita
 * só a função de leitura, ou { ler, transcrever, conversar }.
 */
export function usarProvedor(p) { injetado = typeof p === 'function' ? { ler: p } : p; }

/** { ligado, motivo, nome, ler, transcrever, conversar } — as funções só existem ligado. */
export function provedorComercial(env = process.env) {
  if (injetado) return { ligado: true, nome: 'teste', ...injetado };
  if (env.IA_COMERCIAL !== 'ligado') return { ligado: false, motivo: 'IA do comercial desligada (IA_COMERCIAL)' };
  if (!env.IA_CHAVE) return { ligado: false, motivo: 'falta IA_CHAVE' };
  if (env.IA_PLANO !== 'sem-treino') return { ligado: false, motivo: 'IA_PLANO não declara sem-treino' };
  const nome = env.IA_COMERCIAL_PROVEDOR || 'gemini';
  const fab = PROVEDORES[nome];
  if (!fab) return { ligado: false, motivo: `provedor desconhecido: ${nome}` };
  return { ligado: true, nome, ...fab({ chave: env.IA_CHAVE }) };
}
