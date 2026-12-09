// Leitor por regras: o que o Registro usa enquanto a IA está desligada.
//
// Não tenta entender português: procura o que dá para achar sem adivinhar —
// número seguido de "sc", um híbrido conhecido, um cliente da carteira citado
// pelo nome ou apelido, "hoje"/"amanhã"/"dd/mm" — e um verbo que diga o que é.
// O que não acha fica vazio, e a pessoa completa ao aprovar. Empty is not zero.

export const semAcento = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const palavras = (t) => semAcento(t).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);

const DE_LIGACAO = new Set(['da', 'de', 'do', 'das', 'dos', 'e', 'agro', 'agropecuaria', 'fazenda', 'grupo', 'irmaos', 'ltda', 'sa']);

/** Divide o texto em frases: ponto, ponto e vírgula, quebra de linha. */
export function frases(texto) {
  return String(texto ?? '').split(/(?<=[.;!?])\s+|\n+/).map((f) => f.trim().replace(/[.;]+$/, '')).filter((f) => f.length > 2);
}

/** Primeiro número seguido de sc/sacas, aceitando 1.200 e 1,5 mil. */
export function sacasDe(f) {
  const m = semAcento(f).match(/(\d{1,3}(?:\.\d{3})+|\d+(?:,\d+)?)\s*(mil\s*)?(?:sc|scs|sacas?|sacos?)\b/);
  if (!m) return null;
  let n = Number(m[1].replace(/\./g, '').replace(',', '.'));
  if (m[2]) n *= 1000;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Híbrido citado: o da lista conhecida, ou o formato letras+números (FS695). */
export function cultivarDe(f, conhecidos = []) {
  const t = ` ${semAcento(f).replace(/[^a-z0-9]/g, ' ')} `;
  const c = conhecidos.find((k) => t.includes(` ${semAcento(k).replace(/[^a-z0-9]/g, ' ').trim()} `) || t.replace(/ /g, '').includes(semAcento(k).replace(/[^a-z0-9]/g, '')));
  if (c) return c.toUpperCase();
  const m = String(f).match(/\b([A-Z]{2,4})\s?-?(\d{3,4}[A-Z0-9]{0,4})\b/);
  return m ? `${m[1]}${m[2]}` : null;
}

/** Data dita: hoje, amanhã, depois de amanhã, dd/mm(/aaaa). */
export function dataDe(f, hoje = new Date()) {
  const t = semAcento(f);
  const mais = (n) => new Date(Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + n)).toISOString().slice(0, 10);
  if (/depois de amanha/.test(t)) return mais(2);
  if (/\bamanha\b/.test(t)) return mais(1);
  if (/\bhoje\b/.test(t)) return mais(0);
  const m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (m) {
    const ano = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : hoje.getFullYear();
    const d = new Date(Date.UTC(ano, Number(m[2]) - 1, Number(m[1])));
    if (d.getUTCMonth() === Number(m[2]) - 1) return d.toISOString().slice(0, 10);
  }
  return null;
}

/**
 * Cliente citado. Conta as palavras do nome (ou de um apelido) que aparecem na
 * frase; ganha quem tem mais, e empate entre dois clientes não escolhe ninguém
 * — a pessoa escolhe ao aprovar.
 */
export function clienteDe(f, clientes = []) {
  const ws = new Set(palavras(f));
  let melhor = null, pontos = 0, empate = false;
  for (const c of clientes) {
    for (const nome of [c.nome, ...(c.apelidos ?? [])]) {
      const ps = palavras(nome).filter((p) => p.length >= 3 && !DE_LIGACAO.has(p));
      if (!ps.length) continue;
      const acertos = ps.filter((p) => ws.has(p)).length;
      if (!acertos) continue;
      const nota = acertos / ps.length + acertos;
      if (nota > pontos) { melhor = c; pontos = nota; empate = false; } else if (nota === pontos && melhor?.id !== c.id) empate = true;
    }
  }
  return empate ? null : melhor;
}

const VENDA = /\b(vendi|vendemos|vendeu|fechei|fechamos|fechou|comprou|pedido de|tirei pedido)\b/;
const GD = /\b(gd|geracao de demanda|area de gd|demonstracao)\b/;
const PERDA = /\b(perdi|perdemos|perdeu|desistiu|nao vai comprar|comprou da concorrencia|foi para a concorrencia)\b/;
const VISITA_FEITA = /\b(visitei|estive|passei (na|no|pelo|pela)|conversei|falei com|liguei)\b/;
const A_FAZER = /\b(visitar|ligar|retornar|levar|marcar|agendar|lembrar|cobrar|mandar|enviar|voltar|preciso|tenho que|combinar)\b/;

/**
 * Lê o texto e devolve as propostas, uma por frase reconhecida.
 * Cada proposta: { tipo, dados, resumo, trecho, confianca }.
 */
export function lerPorRegras(texto, { clientes = [], cultivares = [], hoje = new Date() } = {}) {
  const props = [];
  for (const f of frases(texto)) {
    const t = semAcento(f);
    const cli = clienteDe(f, clientes);
    const sacas = sacasDe(f);
    const cultivar = cultivarDe(f, cultivares);
    const data = dataDe(f, hoje);
    const base = { produtorId: cli?.id ?? null, produtor: cli?.nome ?? null };
    // Confiança: quanto do que a proposta precisa foi achado no texto.
    const conf = (...achados) => Math.round((achados.filter(Boolean).length / achados.length) * 100) / 100;

    if (PERDA.test(t)) {
      props.push({ tipo: 'perdido', trecho: f, dados: { ...base, motivo: f.slice(0, 300) }, confianca: conf(cli) });
    } else if ((VENDA.test(t) || GD.test(t)) && sacas) {
      const tipo = GD.test(t) && !/\bvend/.test(t) ? 'gd' : 'venda';
      props.push({ tipo, trecho: f, dados: { ...base, cultivar, sacas, data }, confianca: conf(cli, cultivar, sacas) });
    } else if (A_FAZER.test(t)) {
      const tipoTarefa = /\bligar|retornar\b/.test(t) ? 'ligacao' : /\bvisitar|passar\b/.test(t) ? 'visita' : 'tarefa';
      const prioridade = /\burgente|sem falta|hoje\b/.test(t) ? 'urgente' : 'importante';
      props.push({ tipo: 'tarefa', trecho: f, dados: { ...base, titulo: f.slice(0, 200), tipo: tipoTarefa, venceEm: data, prioridade }, confianca: conf(cli, data) });
    } else if (VISITA_FEITA.test(t) && cli) {
      props.push({ tipo: 'visita', trecho: f, dados: { ...base, observacao: f.slice(0, 500) }, confianca: 1 });
    }
  }
  return props.map((p) => ({ ...p, resumo: resumir(p) }));
}

const num = (n) => Number(n).toLocaleString('pt-BR');
export function resumir({ tipo, dados: d }) {
  const quem = d.produtor ?? 'cliente a escolher';
  if (tipo === 'venda' || tipo === 'gd') return `${tipo === 'gd' ? 'GD' : 'Venda'} de ${d.sacas ? `${num(d.sacas)} sc` : '? sc'} ${d.cultivar ?? '(híbrido a escolher)'} para ${quem}`;
  if (tipo === 'perdido') return `Marcar negócio de ${quem} como perdido`;
  if (tipo === 'visita') return `Registrar visita a ${quem}`;
  return `Tarefa: ${d.titulo}${d.venceEm ? ` (${d.venceEm.split('-').reverse().join('/')})` : ''}`;
}
