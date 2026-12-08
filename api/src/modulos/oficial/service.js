import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado } from '../../http/erros.js';
import * as repo from './repository.js';
import { textoObrigatorio, umDe, uuidValido, soDigitos } from '../cadastro/validar.js';
import { safraValida } from '../comercial/service.js';

// O que a companhia diz: pedido oficial (SAP), faturamento por NF, crédito e
// a nota fiscal anexada. O oficial prevalece sobre o manual; o manual nunca
// some, fica de lado para conferência.

export const ETAPAS_CREDITO = ['nao_solicitado', 'documentacao', 'analise', 'garantia', 'aprovado', 'liberado', 'recusado'];
const LIBERA = new Set(['aprovado', 'liberado']);
const n = (v) => (v === null || v === undefined ? null : Number(v));

function formatarPedido(p) {
  return {
    id: p.id, numeroSap: p.numero_sap, refCliente: p.ref_cliente, tipoOrdem: p.tipo_ordem, comprador: p.comprador,
    canalId: p.canal_id, canal: p.canal, produtorId: p.produtor_id, produtor: p.produtor,
    negocioId: p.negocio_id, pedidoId: p.pedido_id, vinculoOrigem: p.vinculo_origem,
    safra: p.safra, status: p.status, dataPedido: p.data_pedido,
    sacas: n(p.sacas), faturado: n(p.faturado), aFaturar: Math.max(n(p.sacas) - n(p.faturado), 0),
    itens: (p.itens ?? []).map((i) => ({ ...i, sacas: n(i.sacas), faturadoSc: n(i.faturadoSc), receita: n(i.receita) })),
    atualizadoEm: p.atualizado_em,
  };
}

export function listarPedidos(ctx, { safra, semCliente } = {}) {
  const s = safra ? safraValida(safra) : null;
  return comContexto(ctx, async (cx) => (await repo.listarPedidos(cx, { safra: s, semCliente: semCliente === 'true' || semCliente === true }))
    .map(formatarPedido));
}

export function buscarPedido(ctx, id) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const p = await repo.pedido(cx, id);
    if (!p) throw new NaoEncontrado('pedido oficial');
    const versoes = await repo.versoes(cx, id);
    const fat = (await repo.listarFaturamento(cx, {})).filter((f) => f.pedido_cia_id === id);
    return {
      ...formatarPedido(p),
      versoes: versoes.map((v) => ({ id: v.id, em: v.em, arquivo: v.arquivo, dado: v.dado })),
      faturamento: fat.map(formatarFaturamento),
    };
  });
}

/** Conciliar: dizer de quem é o pedido que veio sem cliente reconhecido. */
export function conciliar(ctx, id, corpo = {}) {
  uuidValido(id, 'id');
  const produtorId = uuidValido(corpo.produtorId, 'produtorId');
  return comContexto(ctx, async (cx) => {
    const p = await repo.pedido(cx, id);
    if (!p) throw new NaoEncontrado('pedido oficial');
    const { rows } = await cx.query('select 1 from produtor_vinculo where produtor_id = $1', [produtorId]);
    if (!rows.length) throw new ErroDeUso('cliente não é desta empresa', 'produtorId');
    await repo.vincular(cx, id, produtorId, 'manual');
    return formatarPedido(await repo.pedido(cx, id));
  });
}

function formatarFaturamento(f) {
  return {
    id: f.id, pedidoCiaId: f.pedido_cia_id, numeroSap: f.numero_sap, produtorId: f.produtor_id, produtor: f.produtor,
    canal: f.canal, material: f.material, hibrido: f.hibrido, nf: f.nf || null, tipoOrdem: f.tipo_ordem,
    modalidade: modalidade(f.tipo_ordem), sacas: n(f.sacas), receita: n(f.receita), juros: n(f.juros),
    precoSc: n(f.preco_sc), status: f.status, dataFaturamento: f.data_faturamento,
  };
}

// ZOR é venda, ZFD é bonificação, ZORC é outra modalidade. O resto passa como veio.
export function modalidade(tipo) {
  const t = String(tipo ?? '').toUpperCase();
  if (t === 'ZOR') return 'venda';
  if (t === 'ZFD') return 'bonificacao';
  if (t === 'ZORC') return 'outra';
  return t ? 'desconhecida' : null;
}

export function faturamento(ctx, { safra, de, ate } = {}) {
  const s = safra ? safraValida(safra) : null;
  return comContexto(ctx, async (cx) => {
    const linhas = (await repo.listarFaturamento(cx, { safra: s, de: de || null, ate: ate || null })).map(formatarFaturamento);
    const soma = (f) => linhas.filter(f).reduce((t, l) => t + (l.sacas ?? 0), 0);
    return {
      linhas,
      totais: {
        sacas: soma(() => true),
        venda: soma((l) => l.modalidade === 'venda'),
        bonificacao: soma((l) => l.modalidade === 'bonificacao'),
        receita: linhas.reduce((t, l) => t + (l.receita ?? 0), 0),
      },
    };
  });
}

/* ------------------------------------------------------------------ crédito */

export function funilCredito(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const linhas = (await repo.funilCredito(cx, s)).map((l) => ({
      produtorId: l.produtor_id, produtor: l.produtor, etapa: l.etapa, creditoId: l.credito_id,
      garantia: l.garantia, limite: n(l.limite), atualizadoEm: l.atualizado_em,
      vendido: n(l.vendido), pedido: n(l.pedido), faturado: n(l.faturado), emNegociacao: n(l.em_negociacao),
    }));
    const etapas = ETAPAS_CREDITO.map((e) => {
      const ls = linhas.filter((l) => l.etapa === e);
      return { etapa: e, clientes: ls.length, volume: ls.reduce((t, l) => t + l.vendido + l.emNegociacao, 0) };
    });
    // Travado: tem volume vendido ou em negociação e o crédito não liberou.
    const travados = linhas.filter((l) => !LIBERA.has(l.etapa) && l.vendido + l.emNegociacao > 0);
    return {
      safra: s, etapas, linhas,
      travados: { clientes: travados.length, volume: travados.reduce((t, l) => t + l.vendido + l.emNegociacao, 0), lista: travados },
    };
  });
}

export function mudarCredito(ctx, produtorId, corpo = {}) {
  uuidValido(produtorId, 'produtorId');
  const safra = safraValida(corpo.safra);
  const etapa = umDe(corpo.etapa, ETAPAS_CREDITO, 'etapa');
  const garantia = corpo.garantia ? textoObrigatorio(corpo.garantia, 'garantia', 200) : null;
  const observacao = corpo.observacao ? textoObrigatorio(corpo.observacao, 'observacao', 500) : null;
  let limite = null;
  if (corpo.limite !== undefined && corpo.limite !== null && corpo.limite !== '') {
    limite = Number(corpo.limite);
    if (!Number.isFinite(limite) || limite < 0) throw new ErroDeUso('limite inválido', 'limite');
  }
  if (etapa === 'recusado' && !observacao) throw new ErroDeUso('diga o motivo da recusa', 'observacao');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select 1 from produtor_vinculo where produtor_id = $1', [produtorId]);
    if (!rows.length) throw new NaoEncontrado('cliente');
    const antes = await repo.credito(cx, produtorId, safra);
    if (LIBERA.has(etapa) && !garantia && !antes?.garantia) {
      throw new ErroDeUso('crédito aprovado precisa da garantia registrada', 'garantia');
    }
    const c = await repo.gravarCredito(cx, { produtorId, safra, etapa, garantia, limite, observacao, negocioId: corpo.negocioId ?? null });
    if ((antes?.etapa ?? 'nao_solicitado') !== etapa || observacao) {
      await repo.historicoCredito(cx, c.id, { de: antes?.etapa ?? 'nao_solicitado', para: etapa, observacao });
    }
    return {
      id: c.id, produtorId, safra, etapa: c.etapa, garantia: c.garantia, limite: n(c.limite), observacao: c.observacao,
      historico: (await repo.historicoDoCredito(cx, c.id)).map((h) => ({ de: h.de, para: h.para, observacao: h.observacao, por: h.por, em: h.em, origem: h.origem })),
    };
  });
}

export function historicoCredito(ctx, produtorId, { safra } = {}) {
  uuidValido(produtorId, 'produtorId');
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const c = await repo.credito(cx, produtorId, s);
    if (!c) return { produtorId, safra: s, etapa: 'nao_solicitado', historico: [] };
    return {
      id: c.id, produtorId, safra: s, etapa: c.etapa, garantia: c.garantia, limite: n(c.limite), observacao: c.observacao,
      historico: (await repo.historicoDoCredito(cx, c.id)).map((h) => ({ de: h.de, para: h.para, observacao: h.observacao, por: h.por, em: h.em, origem: h.origem })),
    };
  });
}

/* ------------------------------------------------------------------------ NF */

const tag = (xml, nome) => {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${nome}>`));
  return m ? m[1].trim() : null;
};
const bloco = (xml, nome) => {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nome}>`));
  return m ? m[1] : '';
};
const desescapar = (t) => (t == null ? t : t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'));

/** Lê o XML da NF-e (modelo 55). Sem dependência: só as tags que interessam. */
export function lerXmlNfe(texto) {
  const xml = String(texto);
  if (!/<(?:\w+:)?infNFe/.test(xml)) throw new ErroDeUso('o arquivo não parece um XML de NF-e');
  const idInf = xml.match(/<(?:\w+:)?infNFe[^>]*\sId="NFe(\d{44})"/);
  const chave = tag(xml, 'chNFe') ?? idInf?.[1] ?? null;
  const ide = bloco(xml, 'ide');
  const emit = bloco(xml, 'emit');
  const dest = bloco(xml, 'dest');
  const itens = [...xml.matchAll(/<(?:\w+:)?det\s[^>]*>([\s\S]*?)<\/(?:\w+:)?det>/g)].map((d) => {
    const prod = bloco(d[1], 'prod');
    return {
      codigo: desescapar(tag(prod, 'cProd')), descricao: desescapar(tag(prod, 'xProd')),
      unidade: tag(prod, 'uCom'), quantidade: n(tag(prod, 'qCom')), valor: n(tag(prod, 'vProd')),
    };
  });
  const emissao = tag(ide, 'dhEmi') ?? tag(ide, 'dEmi');
  return {
    chave: chave && /^\d{44}$/.test(chave) ? chave : null,
    numero: tag(ide, 'nNF'), serie: tag(ide, 'serie'),
    emitidaEm: emissao ? emissao.slice(0, 10) : null,
    valor: n(tag(bloco(xml, 'ICMSTot'), 'vNF')),
    emitente: desescapar(tag(emit, 'xNome')),
    destinatario: desescapar(tag(dest, 'xNome')),
    documentoDest: tag(dest, 'CNPJ') ?? tag(dest, 'CPF'),
    itens,
  };
}

function formatarNota(x) {
  return {
    id: x.id, chave: x.chave, numero: x.numero, serie: x.serie, emitidaEm: x.emitida_em, valor: n(x.valor),
    emitente: x.emitente, destinatario: x.destinatario, documentoDest: x.documento_dest,
    produtorId: x.produtor_id, produtor: x.produtor, negocioId: x.negocio_id, pedidoCiaId: x.pedido_cia_id,
    itens: x.itens, origem: x.origem, criadoEm: x.criado_em,
  };
}

/**
 * Anexa a NF. XML é lido direto. PDF e foto precisariam de leitura por IA, que
 * está desligada: a resposta diz isso e a pessoa lança os campos à mão.
 */
export function anexarNota(ctx, buf, { mime, negocioId, produtorId } = {}) {
  if (!buf?.length) throw new ErroDeUso('arquivo vazio');
  const tipo = String(mime ?? '').toLowerCase();
  const texto = buf.toString('utf8', 0, Math.min(buf.length, 4096));
  const ehXml = tipo.includes('xml') || /^\s*(<\?xml|<(\w+:)?nfeProc|<(\w+:)?NFe)/.test(texto);
  if (!ehXml) {
    throw new ErroDeUso('a leitura de PDF ou foto da nota usa IA, que está desligada: anexe o XML ou lance os campos à mão', 'arquivo');
  }
  const d = lerXmlNfe(buf.toString('utf8'));
  if (negocioId) uuidValido(negocioId, 'negocioId');
  if (produtorId) uuidValido(produtorId, 'produtorId');
  return comContexto(ctx, (cx) => gravar(cx, { ...d, negocioId: negocioId || null, produtorId: produtorId || null, origem: 'xml' }));
}

export function lancarNota(ctx, corpo = {}) {
  const numero = textoObrigatorio(corpo.numero, 'numero', 20);
  const chave = corpo.chave ? soDigitos(corpo.chave) : null;
  if (chave && chave.length !== 44) throw new ErroDeUso('a chave da NF-e tem 44 dígitos', 'chave');
  const valor = corpo.valor === undefined || corpo.valor === '' || corpo.valor === null ? null : Number(corpo.valor);
  if (valor !== null && (!Number.isFinite(valor) || valor < 0)) throw new ErroDeUso('valor inválido', 'valor');
  if (corpo.emitidaEm && !/^\d{4}-\d{2}-\d{2}$/.test(corpo.emitidaEm)) throw new ErroDeUso('emitidaEm deve ser AAAA-MM-DD', 'emitidaEm');
  if (corpo.negocioId) uuidValido(corpo.negocioId, 'negocioId');
  if (corpo.produtorId) uuidValido(corpo.produtorId, 'produtorId');
  return comContexto(ctx, (cx) => gravar(cx, {
    chave, numero, serie: corpo.serie ?? null, emitidaEm: corpo.emitidaEm || null, valor,
    emitente: corpo.emitente ?? null, destinatario: corpo.destinatario ?? null, documentoDest: corpo.documentoDest ? soDigitos(corpo.documentoDest) : null,
    itens: Array.isArray(corpo.itens) ? corpo.itens : [], negocioId: corpo.negocioId || null, produtorId: corpo.produtorId || null, origem: 'manual',
  }));
}

async function gravar(cx, d) {
  if (d.chave && await repo.notaPorChave(cx, d.chave)) throw new ErroDeUso('essa nota já foi anexada', 'chave');
  let produtorId = d.produtorId;
  if (!produtorId && d.documentoDest) produtorId = await repo.produtorPorDocumento(cx, soDigitos(d.documentoDest));
  if (!produtorId && d.negocioId) {
    const { rows } = await cx.query('select produtor_id from negocio where id = $1', [d.negocioId]);
    produtorId = rows[0]?.produtor_id ?? null;
  }
  if (!d.numero) throw new ErroDeUso('a nota não tem número', 'numero');
  const x = await repo.gravarNota(cx, { ...d, produtorId });
  return { ...formatarNota(x), clienteReconhecido: Boolean(produtorId) && !d.produtorId };
}

export function listarNotas(ctx, { produtorId, negocioId } = {}) {
  if (produtorId) uuidValido(produtorId, 'produtorId');
  if (negocioId) uuidValido(negocioId, 'negocioId');
  return comContexto(ctx, async (cx) => (await repo.listarNotas(cx, { produtorId, negocioId })).map(formatarNota));
}

