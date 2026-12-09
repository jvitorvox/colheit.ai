import { Worker } from 'node:worker_threads';
import { ErroDeUso } from '../../http/erros.js';

/**
 * Lê CSV ou .xlsx num worker com teto de memória e de tempo. Um arquivo
 * malformado (ou feito para estourar) derruba o worker, não a API.
 */
export function lerArquivo(buf, { aba } = {}) {
  return new Promise((ok, falha) => {
    const w = new Worker(new URL('./leitor-worker.js', import.meta.url), {
      workerData: { buf, aba }, resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
    });
    const relogio = setTimeout(() => { w.terminate(); falha(new ErroDeUso('a leitura do arquivo passou do tempo')); }, 20000);
    w.once('message', (m) => { clearTimeout(relogio); w.terminate(); if (m.erro) falha(new ErroDeUso(`não consegui ler o arquivo: ${m.erro}`)); else ok(m.linhas); });
    w.once('error', (e) => { clearTimeout(relogio); falha(new ErroDeUso(`não consegui ler o arquivo: ${e.message}`)); });
  });
}

const norm = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Acha a linha de cabeçalho (a primeira, entre as 15 primeiras, que casa ao
 * menos dois campos) e mapeia coluna → campo pelos sinônimos. Devolve os
 * registros como objetos { campo: valor } e o mapa usado, para a prévia mostrar.
 */
export function mapearColunas(linhas, sinonimos) {
  const casa = (cab) => {
    const mapa = {};
    cab.forEach((c, i) => {
      const n = norm(c);
      if (!n) return;
      for (const [campo, lista] of Object.entries(sinonimos)) {
        if (mapa[campo] !== undefined) continue;
        if (lista.some((s) => n === s || (s.length > 3 && n.includes(s)))) { mapa[campo] = i; break; }
      }
    });
    return mapa;
  };
  for (let i = 0; i < Math.min(15, linhas.length); i++) {
    const mapa = casa(linhas[i] ?? []);
    if (Object.keys(mapa).length >= 2) {
      const registros = linhas.slice(i + 1)
        .map((l, k) => ({ numero: i + k + 2, bruto: l, dado: Object.fromEntries(Object.entries(mapa).map(([c, j]) => [c, l?.[j] ?? null])) }))
        .filter((r) => r.bruto && r.bruto.some((v) => v !== null && v !== ''));
      return { cabecalho: linhas[i], mapa, registros };
    }
  }
  throw new ErroDeUso('não encontrei o cabeçalho: a planilha precisa de colunas com nome');
}

/* ------------------------------------------------------- conversões tolerantes */

// Vazio não é zero: célula vazia volta null, e quem grava decide.
export function numero(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  let s = String(v).trim().replace(/[R$\s]/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) || /^-?\d+,\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function data(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + v * 864e5);
    return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) { const a = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${a}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export const texto = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
