import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, Conflito, soGestor } from '../../http/erros.js';
import * as repo from './repository.js';
import * as oficial from '../oficial/repository.js';
import { lerArquivo, mapearColunas, numero, data, texto } from './planilha.js';
import { semelhanca, safraValida } from '../comercial/service.js';
import { uuidValido, umDe, soDigitos, normalizarDocumentos } from '../cadastro/validar.js';

// A central de importação. Todo arquivo passa pelos mesmos quatro passos:
//   1. prévia: lê, mapeia as colunas, casa nomes e diz o que cada linha faria;
//   2. conciliação: a pessoa resolve as linhas em conflito (ou deixa para depois);
//   3. aplicar: grava, guardando o "antes" de tudo que tocou;
//   4. desfazer: devolve o "antes", pela importação inteira.
// Cada tipo de arquivo é um registro em TIPOS; etapas seguintes acrescentam os seus.

const CASA_CERTO = 0.75; // a partir daqui o nome casa sem perguntar
const CASA_TALVEZ = 0.4; // entre os dois vira conflito com sugestão

export const TIPOS = {};

/* --------------------------------------------------- casamento de nomes */

function melhoresClientes(clientes, nome, quantos = 3) {
  return clientes
    .map((c) => ({ id: c.id, nome: c.nome, score: Math.max(semelhanca(nome, c.nome), ...c.apelidos.map((a) => semelhanca(nome, a)), ...c.fazendas.map((f) => semelhanca(nome, f) * 0.9)) }))
    .filter((c) => c.score >= CASA_TALVEZ)
    .sort((a, b) => b.score - a.score)
    .slice(0, quantos);
}
const normal = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function melhorCanal(canais, nome) {
  let melhor = null;
  for (const c of canais) {
    // "3 TENTOS COMERCIO" é o 3 Tentos: o nome do canal inteiro dentro do comprador vale.
    const cn = normal(c.nome);
    const s = cn.length >= 4 && ` ${normal(nome)} `.includes(` ${cn} `) ? Math.max(0.8, semelhanca(nome, c.nome)) : semelhanca(nome, c.nome);
    if (s >= CASA_CERTO && (!melhor || s > melhor.score)) melhor = { ...c, score: s };
  }
  return melhor;
}

/* -------------------------------------------------- relatório oficial */

TIPOS.vendas_oficial = {
  nome: 'Relatório oficial de vendas',
  precisaSafra: true,
  sinonimos: {
    numeroSap: ['pedido sap', 'n pedido', 'numero pedido', 'pedido', 'ordem de venda', 'documento de vendas', 'doc vendas'],
    refCliente: ['ref cliente', 'referencia cliente', 'pedido cliente', 'ref do cliente'],
    tipoOrdem: ['tipo de ordem', 'tipo ordem', 'tp ordem', 'tipo doc', 'tipo documento'],
    comprador: ['comprador', 'emissor da ordem', 'emissor', 'cliente', 'nome cliente', 'razao social'],
    material: ['material', 'cod material', 'codigo material', 'sku'],
    hibrido: ['hibrido', 'produto', 'descricao material', 'cultivar', 'variedade'],
    sacas: ['quantidade', 'qtd', 'qtde', 'qtd sc', 'sacas', 'volume'],
    faturado: ['faturado', 'qtd faturada', 'quantidade faturada', 'sc faturadas'],
    receita: ['receita', 'valor', 'valor liquido', 'receita liquida', 'valor total'],
    nf: ['nf', 'nota fiscal', 'n nf', 'numero nf', 'nota'],
    dataFaturamento: ['data faturamento', 'dt faturamento', 'data da nf', 'data nf', 'faturado em'],
    dataPedido: ['data pedido', 'dt pedido', 'data da ordem', 'criado em', 'data criacao'],
    status: ['status', 'situacao'],
    juros: ['juros'],
    precoSc: ['preco', 'preco sc', 'preco por saca', 'preco unitario'],
  },

  async preparar(cx, registros, { safra }) {
    const clientes = await repo.nomesDeClientes(cx);
    const canais = await repo.canais(cx);
    const cache = new Map();
    const linhas = [];
    for (const r of registros) {
      const d = r.dado;
      const dado = {
        numeroSap: texto(d.numeroSap)?.replace(/\.0+$/, '') ?? null, refCliente: texto(d.refCliente), tipoOrdem: texto(d.tipoOrdem)?.toUpperCase() ?? null,
        comprador: texto(d.comprador), material: texto(d.material)?.replace(/\.0+$/, '') ?? null, hibrido: texto(d.hibrido)?.toUpperCase() ?? null,
        sacas: numero(d.sacas), faturado: numero(d.faturado), receita: numero(d.receita), nf: texto(d.nf)?.replace(/\.0+$/, '') ?? '',
        dataFaturamento: data(d.dataFaturamento), dataPedido: data(d.dataPedido), status: texto(d.status)?.toLowerCase() ?? null,
        juros: numero(d.juros), precoSc: numero(d.precoSc),
      };
      if (!dado.material && dado.hibrido) dado.material = dado.hibrido;
      const base = { numero: r.numero, bruto: r.bruto, dado, chave: dado.numeroSap ? `${dado.numeroSap}:${dado.material}:${dado.nf}` : null };
      if (!dado.numeroSap || !dado.material) { linhas.push({ ...base, acao: 'ignorar', motivo: 'linha sem número do pedido ou material' }); continue; }
      if (dado.sacas === null) { linhas.push({ ...base, acao: 'ignorar', motivo: 'quantidade vazia (vazio não é zero)' }); continue; }

      // Quem é o comprador: um canal (aí o cliente sai das vendas do canal) ou um cliente direto.
      const ck = `${dado.comprador}|${dado.hibrido}`;
      if (!cache.has(ck)) cache.set(ck, await identificar(cx, clientes, canais, safra, dado));
      const quem = cache.get(ck);

      const existente = await oficial.pedidoPorSap(cx, dado.numeroSap);
      let acao = existente ? 'atualizar' : 'criar';
      if (existente) {
        const it = (existente.itens ?? []).find((i) => i.material === dado.material);
        const mesmo = it && Number(it.sacas) === dado.sacas && Number(it.faturadoSc) === (dado.faturado ?? Number(it.faturadoSc));
        if (mesmo && !dado.nf) acao = 'sem_mudanca';
        if (mesmo && dado.nf) {
          const f = await oficial.faturamento(cx, existente.id, dado.material, dado.nf);
          if (f && Number(f.sacas) === (dado.faturado ?? dado.sacas)) acao = 'sem_mudanca';
        }
        if (existente.produtor_id && !quem.produtorId) quem.produtorId = existente.produtor_id;
      }
      if (!quem.produtorId && acao !== 'sem_mudanca') {
        linhas.push({ ...base, canalId: quem.canalId, acao: 'conflito', motivo: quem.motivo, sugestoes: quem.sugestoes });
      } else {
        linhas.push({ ...base, produtorId: quem.produtorId, canalId: quem.canalId, acao, motivo: quem.motivo, sugestoes: quem.sugestoes });
      }
    }
    return linhas;
  },

  async aplicar(cx, imp, linhas) {
    const produtos = await repo.produtosPorSap(cx);
    const produtoDe = (d) => produtos.find((p) => p.codigo_sap && p.codigo_sap === d.material)
      ?? produtos.find((p) => p.hibrido && p.hibrido === d.hibrido) ?? null;
    const tocados = new Map(); // numeroSap → id, com "antes" já guardado
    let pedidos = 0, itens = 0, fats = 0;
    for (const l of linhas) {
      if (l.acao === 'ignorar' || l.acao === 'sem_mudanca') continue;
      const d = l.dado;
      let pid = tocados.get(d.numeroSap);
      const dadosPedido = {
        numeroSap: d.numeroSap, refCliente: d.refCliente, tipoOrdem: d.tipoOrdem, comprador: d.comprador,
        canalId: l.canal_id, produtorId: l.produtor_id, vinculoOrigem: l.produtor_id ? (l.canal_id ? 'canal' : 'direto') : null,
        safra: imp.safra, status: d.status, dataPedido: d.dataPedido, importacaoId: imp.id,
      };
      if (!pid) {
        const ex = await oficial.pedidoPorSap(cx, d.numeroSap);
        if (ex) {
          await repo.efeito(cx, imp.id, 'pedido_cia', ex.id, 'update', await repo.antes(cx, 'pedido_cia', ex.id));
          await oficial.atualizarPedido(cx, ex.id, dadosPedido);
          pid = ex.id;
        } else {
          pid = await oficial.inserirPedido(cx, dadosPedido);
          await repo.efeito(cx, imp.id, 'pedido_cia', pid, 'insert', null);
        }
        const v = await oficial.versao(cx, pid, imp.id, linhas.filter((x) => x.dado.numeroSap === d.numeroSap).map((x) => x.dado));
        await repo.efeito(cx, imp.id, 'pedido_cia_versao', v, 'insert', null);
        await ligarAoPedidoDaEmpresa(cx, imp, pid, l.produtor_id, d.hibrido);
        tocados.set(d.numeroSap, pid);
        pedidos++;
      }
      const prod = produtoDe(d);
      const it = await oficial.item(cx, pid, d.material);
      // O item soma as NFs do mesmo material; a quantidade do pedido é a maior que veio.
      const faturadoItem = d.faturado ?? (d.nf ? d.sacas : 0);
      const ja = it ? await repo.antes(cx, 'pedido_cia_item', it.id) : null;
      const doArquivo = linhas.filter((x) => x.dado.numeroSap === d.numeroSap && x.dado.material === d.material && x.acao !== 'ignorar');
      const somaFat = doArquivo.some((x) => x.dado.nf) ? doArquivo.reduce((t, x) => t + (x.dado.faturado ?? (x.dado.nf ? x.dado.sacas : 0)), 0) : faturadoItem;
      const sacasItem = doArquivo.some((x) => x.dado.nf) ? Math.max(...doArquivo.map((x) => x.dado.sacas), somaFat) : d.sacas;
      if (!it || !tocados.has(`${pid}:${d.material}`)) {
        const iid = await oficial.gravarItem(cx, pid, {
          material: d.material, hibrido: d.hibrido, produtoId: prod?.id ?? null, sacas: sacasItem, faturado: somaFat,
          receita: doArquivo.reduce((t, x) => t + (x.dado.receita ?? 0), 0) || null,
        });
        await repo.efeito(cx, imp.id, 'pedido_cia_item', iid, it ? 'update' : 'insert', ja);
        tocados.set(`${pid}:${d.material}`, iid);
        itens++;
      }
      if (d.nf) {
        const f = await oficial.faturamento(cx, pid, d.material, d.nf);
        const fa = f ? await repo.antes(cx, 'faturamento_linha', f.id) : null;
        const fid = await oficial.gravarFaturamento(cx, pid, {
          material: d.material, hibrido: d.hibrido, nf: d.nf, tipoOrdem: d.tipoOrdem, refCliente: d.refCliente,
          sacas: d.faturado ?? d.sacas, receita: d.receita, juros: d.juros, precoSc: d.precoSc, status: d.status,
          dataFaturamento: d.dataFaturamento, importacaoId: imp.id,
        });
        await repo.efeito(cx, imp.id, 'faturamento_linha', fid, f ? 'update' : 'insert', fa);
        fats++;
      }
    }
    return { pedidos, itens, faturamento: fats };
  },
};

async function identificar(cx, clientes, canais, safra, d) {
  const nome = d.comprador ?? '';
  const canal = nome ? melhorCanal(canais, nome) : null;
  if (canal) {
    const vendas = d.hibrido ? await repo.vendasNoCanal(cx, safra, canal.id, d.hibrido) : [];
    if (vendas.length === 1) return { canalId: canal.id, produtorId: vendas[0].produtor_id, motivo: `pedido do canal ${canal.nome}: só ${vendas[0].nome} comprou ${d.hibrido} lá` };
    return {
      canalId: canal.id, produtorId: null,
      motivo: vendas.length ? `pedido do canal ${canal.nome}: ${vendas.length} clientes compraram ${d.hibrido} lá` : `pedido do canal ${canal.nome}, sem venda de ${d.hibrido ?? 'híbrido'} lançada no canal`,
      sugestoes: vendas.map((v) => ({ id: v.produtor_id, nome: v.nome, sacas: Number(v.sacas) })),
    };
  }
  if (!nome) return { produtorId: null, motivo: 'linha sem comprador', sugestoes: [] };
  const mel = melhoresClientes(clientes, nome);
  if (mel[0]?.score >= CASA_CERTO && !(mel[1]?.score >= CASA_CERTO)) return { produtorId: mel[0].id, motivo: null };
  return {
    produtorId: null,
    motivo: mel.length ? `"${nome}" parece com ${mel.length === 1 ? 'um cliente' : `${mel.length} clientes`}: confirme` : `"${nome}" não casa com nenhum cliente`,
    sugestoes: mel.map((m) => ({ id: m.id, nome: m.nome, score: m.score })),
  };
}

// O pedido da própria empresa (módulo de pedidos) que é este mesmo: mesmo
// cliente, safra e híbrido, ainda sem oficial. Fica ligado para não contar duas vezes.
async function ligarAoPedidoDaEmpresa(cx, imp, pid, produtorId, hibrido) {
  if (!produtorId || !hibrido) return;
  const { rows } = await cx.query(`
    select pe.id from pedido pe join pedido_item i on i.pedido_id = pe.id
     where pe.produtor_id = $1 and pe.safra = $2 and upper(i.cultivar) = $3 and pe.situacao <> 'cancelado'
       and not exists (select 1 from pedido_cia pc where pc.pedido_id = pe.id)
     limit 2`, [produtorId, imp.safra, hibrido]);
  const { rows: atual } = await cx.query('select pedido_id from pedido_cia where id = $1', [pid]);
  if (rows.length === 1 && !atual[0].pedido_id) await oficial.ligarPedidoTenant(cx, pid, rows[0].id);
}

/* ----------------------------------------------------------- clientes */

TIPOS.clientes = {
  nome: 'Carteira de clientes',
  precisaSafra: false,
  sinonimos: {
    nome: ['nome', 'cliente', 'produtor', 'razao social', 'nome do cliente'],
    documento: ['cpf cnpj', 'cpf', 'cnpj', 'documento', 'cpf/cnpj'],
    apelido: ['apelido', 'como e conhecido', 'nome fantasia', 'fazenda'],
    hectares: ['area', 'hectares', 'area ha', 'ha', 'area plantada'],
  },

  async preparar(cx, registros, { safra }) {
    const clientes = await repo.nomesDeClientes(cx);
    const linhas = [];
    for (const r of registros) {
      const d = r.dado;
      const dado = { nome: texto(d.nome), documento: d.documento ? soDigitos(d.documento) || null : null, apelido: texto(d.apelido), hectares: numero(d.hectares) };
      const base = { numero: r.numero, bruto: r.bruto, dado, chave: dado.documento ?? dado.nome };
      if (!dado.nome) { linhas.push({ ...base, acao: 'ignorar', motivo: 'linha sem nome' }); continue; }
      if (dado.documento) {
        const tipo = dado.documento.length === 14 ? 'cnpj' : 'cpf';
        try { normalizarDocumentos([{ tipo, valor: dado.documento }]); dado.tipoDocumento = tipo; } catch {
          linhas.push({ ...base, acao: 'conflito', motivo: 'CPF/CNPJ inválido: corrija na planilha ou escolha o cliente', sugestoes: melhoresClientes(clientes, dado.nome) });
          continue;
        }
        const pid = await oficial.produtorPorDocumento(cx, dado.documento);
        if (pid) { linhas.push({ ...base, produtorId: pid, acao: dado.hectares !== null || dado.apelido ? 'atualizar' : 'sem_mudanca' }); continue; }
      }
      const mel = melhoresClientes(clientes, dado.nome);
      if (mel[0]?.score >= 0.9) {
        linhas.push({ ...base, produtorId: mel[0].id, acao: dado.hectares !== null || dado.apelido ? 'atualizar' : 'sem_mudanca' });
      } else if (mel.length) {
        linhas.push({ ...base, acao: 'conflito', motivo: `"${dado.nome}" parece com cliente que já existe: escolha ou crie novo`, sugestoes: mel });
      } else {
        linhas.push({ ...base, acao: 'criar' });
      }
    }
    if (registros.some((r) => r.dado.hectares !== undefined && r.dado.hectares !== null) && !safra) {
      throw new ErroDeUso('a planilha tem área: diga a safra', 'safra');
    }
    return linhas;
  },

  async aplicar(cx, imp, linhas) {
    let criados = 0, areas = 0, apelidos = 0;
    for (const l of linhas) {
      if (l.acao === 'ignorar' || l.acao === 'sem_mudanca') continue;
      if (l.acao === 'conflito' && !l.produtor_id) continue; // conflito não resolvido fica de fora
      const d = l.dado;
      let pid = l.produtor_id;
      if (!pid) {
        const docs = d.documento && d.tipoDocumento ? [{ tipo: d.tipoDocumento, valor: d.documento }] : [];
        const { rows: antes } = docs.length ? await cx.query('select pd.produtor_id from produtor_documento pd where pd.valor = $1', [d.documento]) : { rows: [] };
        pid = (await cx.query('select app.vincular_produtor($1, $2::jsonb, $3) as id', [d.nome, JSON.stringify(docs), 'importacao'])).rows[0].id;
        if (!antes.length) {
          const { rows } = await cx.query('select id from produtor_vinculo where produtor_id = $1', [pid]);
          await repo.efeito(cx, imp.id, 'produtor_vinculo', rows[0].id, 'insert', null);
        }
        criados++;
      }
      if (d.hectares !== null && d.hectares !== undefined && imp.safra) {
        const { rows: ex } = await cx.query(`select id from area_safra where produtor_id = $1 and safra = $2 and ciclo = 'safra' and propriedade_id is null`, [pid, imp.safra]);
        if (ex.length) {
          await repo.efeito(cx, imp.id, 'area_safra', ex[0].id, 'update', await repo.antes(cx, 'area_safra', ex[0].id));
          await cx.query(`update area_safra set hectares = $2, origem = 'importacao', por_usuario = app.usuario_atual() where id = $1`, [ex[0].id, d.hectares]);
        } else {
          const { rows } = await cx.query(`insert into area_safra (tenant_id, produtor_id, safra, hectares, origem, por_usuario)
                                           values (app.tenant_atual(), $1, $2, $3, 'importacao', app.usuario_atual()) returning id`, [pid, imp.safra, d.hectares]);
          await repo.efeito(cx, imp.id, 'area_safra', rows[0].id, 'insert', null);
        }
        areas++;
      }
      if (d.apelido) {
        const { rows } = await cx.query(`insert into produtor_apelido (tenant_id, produtor_id, apelido) values (app.tenant_atual(), $1, $2)
                                         on conflict do nothing returning id`, [pid, d.apelido]);
        if (rows.length) { await repo.efeito(cx, imp.id, 'produtor_apelido', rows[0].id, 'insert', null); apelidos++; }
      }
    }
    return { criados, areas, apelidos };
  },
};

/* ------------------------------------------------------------ o fluxo */

function formatar(i) {
  return {
    id: i.id, tipo: i.tipo, tipoNome: TIPOS[i.tipo]?.nome ?? i.tipo, safra: i.safra, arquivo: i.arquivo, tamanho: i.tamanho,
    estado: i.estado, mapa: i.mapa, resumo: i.resumo, por: i.por, criadoEm: i.criado_em, aplicadaEm: i.aplicada_em,
    desfeitaEm: i.desfeita_em, linhas: i.linhas, conflitos: i.conflitos,
  };
}
function formatarLinha(l) {
  return {
    id: l.id, numero: l.numero, chave: l.chave, bruto: l.bruto, dado: l.dado, acao: l.acao, motivo: l.motivo,
    sugestoes: l.sugestoes ?? [], produtorId: l.produtor_id, produtor: l.produtor, canalId: l.canal_id, canal: l.canal,
  };
}
const contar = (linhas) => linhas.reduce((t, l) => ({ ...t, [l.acao]: (t[l.acao] ?? 0) + 1 }), {});

export function tipos() {
  return Object.entries(TIPOS).map(([id, t]) => ({ id, nome: t.nome, precisaSafra: t.precisaSafra, colunas: Object.keys(t.sinonimos) }));
}

export async function previa(ctx, buf, q = {}) {
  soGestor(ctx, 'só o gestor importa arquivos');
  const tipo = umDe(q.tipo, Object.keys(TIPOS), 'tipo');
  const t = TIPOS[tipo];
  const safra = q.safra ? safraValida(q.safra) : null;
  if (t.precisaSafra && !safra) throw new ErroDeUso('diga a safra do arquivo', 'safra');
  const arquivo = String(q.nome ?? 'arquivo').slice(0, 200);
  if (!buf?.length) throw new ErroDeUso('arquivo vazio');
  const linhasBrutas = await lerArquivo(buf, { aba: q.aba || undefined });
  const { cabecalho, mapa, registros } = mapearColunas(linhasBrutas, t.sinonimos);
  if (!registros.length) throw new ErroDeUso('a planilha não tem linhas depois do cabeçalho');
  return comContexto(ctx, async (cx) => {
    const linhas = await t.preparar(cx, registros, { safra });
    const resumo = { porAcao: contar(linhas), colunas: Object.fromEntries(Object.entries(mapa).map(([c, i]) => [c, cabecalho[i]])), naoReconhecidas: cabecalho.filter((c, i) => c && !Object.values(mapa).includes(i)) };
    const imp = await repo.criar(cx, { tipo, safra, arquivo, tamanho: buf.length, mapa, resumo });
    for (const l of linhas) await repo.inserirLinha(cx, imp.id, l);
    return { ...formatar(imp), linhas: linhas.length, conflitos: resumo.porAcao.conflito ?? 0 };
  });
}

export function listar(ctx) {
  return comContexto(ctx, async (cx) => (await repo.listar(cx)).map(formatar));
}

export function obter(ctx, id, { acao } = {}) {
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const i = await repo.importacao(cx, id);
    if (!i) throw new NaoEncontrado('importação');
    const ls = await repo.linhas(cx, id, acao || null);
    return { ...formatar(i), linhas: ls.map(formatarLinha) };
  });
}

/** Resolver uma linha em conflito: escolher o cliente, ou ignorar a linha. */
export function resolver(ctx, id, numeroLinha, corpo = {}) {
  soGestor(ctx);
  uuidValido(id, 'id');
  const n = Number(numeroLinha);
  if (!Number.isInteger(n)) throw new ErroDeUso('linha inválida', 'numero');
  const ignorar = corpo.acao === 'ignorar';
  const criarNovo = corpo.acao === 'criar';
  const produtorId = ignorar || criarNovo ? null : uuidValido(corpo.produtorId, 'produtorId');
  return comContexto(ctx, async (cx) => {
    const i = await repo.importacao(cx, id);
    if (!i) throw new NaoEncontrado('importação');
    if (i.estado !== 'previa') throw new Conflito('a importação já saiu da prévia', { estado: i.estado });
    const l = await repo.linha(cx, id, n);
    if (!l) throw new NaoEncontrado('linha');
    if (produtorId) {
      const { rows } = await cx.query('select 1 from produtor_vinculo where produtor_id = $1', [produtorId]);
      if (!rows.length) throw new ErroDeUso('cliente não é desta empresa', 'produtorId');
    }
    if (criarNovo && i.tipo !== 'clientes') throw new ErroDeUso('aqui não se cria cliente: escolha um', 'acao');
    let acao = ignorar ? 'ignorar' : criarNovo ? 'criar' : 'atualizar';
    if (i.tipo === 'vendas_oficial' && !ignorar) acao = (await oficial.pedidoPorSap(cx, l.dado.numeroSap)) ? 'atualizar' : 'criar';
    await repo.resolverLinha(cx, l.id, { produtorId, acao, motivo: ignorar ? (corpo.motivo ?? 'ignorada na conciliação') : 'resolvida na conciliação' });
    // O mesmo comprador em outras linhas em conflito leva a mesma resposta.
    let mesmas = 0;
    if (produtorId && i.tipo === 'vendas_oficial') {
      for (const o of await repo.linhas(cx, id, 'conflito')) {
        if (o.dado.comprador === l.dado.comprador && o.dado.hibrido === l.dado.hibrido) {
          const ac = (await oficial.pedidoPorSap(cx, o.dado.numeroSap)) ? 'atualizar' : 'criar';
          await repo.resolverLinha(cx, o.id, { produtorId, acao: ac, motivo: 'resolvida junto (mesmo comprador)' });
          mesmas++;
        }
      }
    }
    const todas = await repo.linhas(cx, id);
    const resumo = { ...(i.resumo ?? {}), porAcao: contar(todas) };
    await repo.resumir(cx, id, resumo);
    return { ok: true, resolvidasJunto: mesmas, porAcao: resumo.porAcao };
  });
}

export function aplicar(ctx, id) {
  soGestor(ctx, 'só o gestor aplica importação');
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select * from importacao where id = $1 for update', [id]);
    const i = rows[0];
    if (!i) throw new NaoEncontrado('importação');
    if (i.estado !== 'previa') throw new Conflito(`a importação está ${i.estado}`, { estado: i.estado });
    const ls = await repo.linhas(cx, id);
    const feito = await TIPOS[i.tipo].aplicar(cx, i, ls);
    const pendentes = ls.filter((l) => l.acao === 'conflito' && !l.produtor_id).length;
    await repo.marcar(cx, id, 'aplicada');
    await repo.resumir(cx, id, { ...(i.resumo ?? {}), aplicado: feito, conflitosPendentes: pendentes });
    return { id, estado: 'aplicada', aplicado: feito, conflitosPendentes: pendentes };
  });
}

export function desfazer(ctx, id) {
  soGestor(ctx, 'só o gestor desfaz importação');
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select * from importacao where id = $1 for update', [id]);
    const i = rows[0];
    if (!i) throw new NaoEncontrado('importação');
    if (i.estado !== 'aplicada') throw new Conflito('só se desfaz importação aplicada', { estado: i.estado });
    // Uma importação mais nova que tocou os mesmos registros precisa ser desfeita antes.
    const { rows: depois } = await cx.query(`
      select distinct n.arquivo from importacao_efeito e
        join importacao_efeito e2 on e2.registro_id = e.registro_id and e2.importacao_id <> e.importacao_id
        join importacao n on n.id = e2.importacao_id and n.estado = 'aplicada' and n.aplicada_em > $2
       where e.importacao_id = $1`, [id, i.aplicada_em]);
    if (depois.length) throw new Conflito(`desfaça antes: ${depois.map((d) => d.arquivo).join(', ')}`, { depois: depois.map((d) => d.arquivo) });
    const efs = await repo.efeitos(cx, id);
    for (const e of efs) await repo.desfazerEfeito(cx, e);
    await repo.marcar(cx, id, 'desfeita');
    return { id, estado: 'desfeita', desfeitos: efs.length };
  });
}

export function descartar(ctx, id) {
  soGestor(ctx);
  uuidValido(id, 'id');
  return comContexto(ctx, async (cx) => {
    const i = await repo.importacao(cx, id);
    if (!i) throw new NaoEncontrado('importação');
    if (i.estado !== 'previa') throw new Conflito('só se descarta prévia', { estado: i.estado });
    await repo.marcar(cx, id, 'descartada');
    return { id, estado: 'descartada' };
  });
}
