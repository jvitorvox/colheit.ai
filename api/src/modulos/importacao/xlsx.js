// Leitura e escrita mínimas de .xlsx, sem dependência.
//
// Um .xlsx é um ZIP de XMLs. Para ler a primeira planilha basta o diretório
// central do ZIP, o inflate do zlib e três arquivos: workbook.xml (qual é a
// primeira aba), sharedStrings.xml (os textos) e a sheetN.xml (as células).
// Para escrever (exportação a partir de um modelo), o ZIP é remontado trocando
// só os arquivos alterados — o resto viaja comprimido como veio, e por isso
// fórmulas, tabela dinâmica e estilos do modelo ficam intactos.
import { inflateRawSync, deflateRawSync, crc32 } from 'node:zlib';

const LIMITE_DESCOMPRIMIDO = 80 * 1024 * 1024;

export function lerZip(buf) {
  // Fim do diretório central: assinatura 0x06054b50 nos últimos 64 KB.
  let fim = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { fim = i; break; }
  }
  if (fim < 0) throw new Error('arquivo não é um .xlsx válido');
  const total = buf.readUInt16LE(fim + 10);
  let p = buf.readUInt32LE(fim + 16);
  const entradas = new Map();
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('diretório do .xlsx corrompido');
    const metodo = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const comp = buf.readUInt32LE(p + 20);
    const tam = buf.readUInt32LE(p + 24);
    const lnome = buf.readUInt16LE(p + 28), lextra = buf.readUInt16LE(p + 30), lcom = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nome = buf.toString('utf8', p + 46, p + 46 + lnome);
    const lnomeL = buf.readUInt16LE(local + 26), lextraL = buf.readUInt16LE(local + 28);
    const ini = local + 30 + lnomeL + lextraL;
    entradas.set(nome, { nome, metodo, crc, comp, tam, bruto: buf.subarray(ini, ini + comp) });
    p += 46 + lnome + lextra + lcom;
  }
  return entradas;
}

export function conteudo(e) {
  if (!e) return null;
  if (e.tam > LIMITE_DESCOMPRIMIDO) throw new Error('planilha grande demais');
  if (e.metodo === 0) return Buffer.from(e.bruto);
  if (e.metodo === 8) return inflateRawSync(e.bruto, { maxOutputLength: LIMITE_DESCOMPRIMIDO });
  throw new Error(`compressão ${e.metodo} não suportada`);
}

const desescapar = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/g, '&');
export const escapar = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function textosCompartilhados(xml) {
  if (!xml) return [];
  const saida = [];
  for (const si of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    saida.push(desescapar([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join('')));
  }
  return saida;
}

export const colunaParaIndice = (ref) => {
  const letras = ref.replace(/[0-9]/g, '');
  let n = 0;
  for (const c of letras) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
};

/** Caminho da aba: a primeira, ou a de nome dado. */
export function caminhoDaAba(entradas, nomeAba) {
  const wb = conteudo(entradas.get('xl/workbook.xml'))?.toString('utf8') ?? '';
  const rels = conteudo(entradas.get('xl/_rels/workbook.xml.rels'))?.toString('utf8') ?? '';
  const abas = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    nome: desescapar(m[0].match(/name="([^"]*)"/)?.[1] ?? ''),
    rid: m[0].match(/r:id="([^"]*)"/)?.[1],
  }));
  const aba = nomeAba ? abas.find((a) => a.nome.toLowerCase() === nomeAba.toLowerCase()) : abas[0];
  if (!aba) throw new Error(nomeAba ? `aba "${nomeAba}" não encontrada` : 'planilha sem abas');
  const alvo = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0])
    .find((r) => r.includes(`Id="${aba.rid}"`))?.match(/Target="([^"]*)"/)?.[1];
  if (!alvo) return 'xl/worksheets/sheet1.xml';
  return alvo.startsWith('/') ? alvo.slice(1) : `xl/${alvo.replace(/^\.\//, '')}`;
}

/** Linhas da aba como matriz de valores (texto ou número). */
export function lerPlanilha(buf, nomeAba) {
  const entradas = lerZip(buf);
  const compart = textosCompartilhados(conteudo(entradas.get('xl/sharedStrings.xml'))?.toString('utf8'));
  const xml = conteudo(entradas.get(caminhoDaAba(entradas, nomeAba)))?.toString('utf8');
  if (!xml) throw new Error('aba sem conteúdo');
  const linhas = [];
  for (const row of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const linha = [];
    for (const c of (row[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const at = c[1];
      const ref = at.match(/r="([A-Z]+)\d+"/)?.[1];
      const tipo = at.match(/t="([^"]*)"/)?.[1];
      const corpo = c[2] ?? '';
      const v = corpo.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let valor = null;
      if (tipo === 's') valor = compart[Number(v)] ?? '';
      else if (tipo === 'inlineStr') valor = desescapar([...corpo.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));
      else if (tipo === 'str' || tipo === 'e') valor = v === undefined ? null : desescapar(v);
      else if (tipo === 'b') valor = v === '1';
      else if (v !== undefined && v !== '') valor = Number(v);
      const i = ref ? colunaParaIndice(ref) : linha.length;
      linha[i] = valor;
    }
    linhas.push(Array.from(linha, (x) => (x === undefined ? null : x)));
  }
  return linhas;
}

/* ------------------------------------------------------------------ escrita */

/**
 * Remonta o ZIP: `trocas` é um Map nome → Buffer com o novo conteúdo. O que não
 * está em `trocas` vai como veio (mesmos bytes comprimidos, mesmo CRC).
 */
export function escreverZip(entradas, trocas = new Map()) {
  const partes = [];
  const central = [];
  let pos = 0;
  for (const e of entradas.values()) {
    let { metodo, crc, comp, tam, bruto } = e;
    if (trocas.has(e.nome)) {
      const dado = trocas.get(e.nome);
      bruto = deflateRawSync(dado); metodo = 8; crc = crc32(dado) >>> 0; comp = bruto.length; tam = dado.length;
    }
    const nome = Buffer.from(e.nome, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(metodo, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp, 18);
    local.writeUInt32LE(tam, 22); local.writeUInt16LE(nome.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(metodo, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp, 20); cd.writeUInt32LE(tam, 24);
    cd.writeUInt16LE(nome.length, 28); cd.writeUInt32LE(pos, 42);
    partes.push(local, nome, bruto);
    central.push(cd, nome);
    pos += 30 + nome.length + bruto.length;
  }
  const cdBuf = Buffer.concat(central);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(entradas.size, 8); fim.writeUInt16LE(entradas.size, 10);
  fim.writeUInt32LE(cdBuf.length, 12); fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...partes, cdBuf, fim]);
}

/** Um .xlsx novo e simples (uma aba, texto e número), para exportações sem modelo. */
export function xlsxSimples(nomeAba, linhas) {
  const col = (i) => { let s = ''; i += 1; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${linhas.map((l, r) => `<row r="${r + 1}">${l.map((v, c) => {
    if (v === null || v === undefined || v === '') return '';
    const ref = `${col(c)}${r + 1}`;
    return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${escapar(v)}</t></is></c>`;
  }).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const arquivos = new Map([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapar(nomeAba)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', sheet],
  ]);
  const entradas = new Map([...arquivos.keys()].map((nome) => [nome, { nome, metodo: 0, crc: 0, comp: 0, tam: 0, bruto: Buffer.alloc(0) }]));
  return escreverZip(entradas, new Map([...arquivos].map(([k, v]) => [k, Buffer.from(v, 'utf8')])));
}

/** CSV: separador ; ou , (o que aparecer mais na primeira linha), aspas duplas. */
export function lerCsv(texto) {
  const t = texto.replace(/^﻿/, '');
  const primeira = t.split(/\r?\n/, 1)[0] ?? '';
  const sep = (primeira.match(/;/g)?.length ?? 0) >= (primeira.match(/,/g)?.length ?? 0) ? ';' : ',';
  const linhas = []; let linha = []; let campo = ''; let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') aspas = false; else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo); linhas.push(linha); linha = []; campo = '';
    } else campo += c;
  }
  if (campo !== '' || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.map((l) => l.map((v) => (v === '' ? null : v)));
}
