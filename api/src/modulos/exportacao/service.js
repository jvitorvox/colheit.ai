import { comContexto } from '../../contexto.js';
import { ErroDeUso, NaoEncontrado, soGestor } from '../../http/erros.js';
import { umDe } from '../cadastro/validar.js';
import { safraValida, semelhanca } from '../comercial/service.js';
import { classificar, dadosGd } from '../gd/service.js';
import { xlsxSimples, lerZip, linhasNumeradas, definirCelulas, recalcularAoAbrir, escreverZip, caminhoDaAba } from '../importacao/xlsx.js';

// Exportações. Cada uma fica registrada (quem, quando, quantas linhas).
// O Raio-X oficial é escrito numa cópia do modelo que a companhia manda: só a
// aba Base, só as linhas da franquia, só as colunas que o CRM sabe. O resto do
// arquivo (fórmulas, tabela dinâmica, estilos) viaja como veio.

async function registrar(cx, tipo, safra, arquivo, linhas, resumo) {
  await cx.query(`insert into exportacao (tenant_id, tipo, safra, arquivo, linhas, resumo, por_usuario)
                  values (app.tenant_atual(), $1, $2, $3, $4, $5, app.usuario_atual())`, [tipo, safra, arquivo, linhas, resumo ? JSON.stringify(resumo) : null]);
}
const nomeArq = (base, safra) => `${base}-${safra.replace('/', '-')}.xlsx`;

export function historico(ctx) {
  return comContexto(ctx, async (cx) => (await cx.query(`select e.*, u.nome as por from exportacao e left join usuario u on u.id = e.por_usuario order by e.em desc limit 100`)).rows
    .map((e) => ({ id: e.id, tipo: e.tipo, safra: e.safra, arquivo: e.arquivo, linhas: e.linhas, resumo: e.resumo, por: e.por, em: e.em })));
}

export function carteira(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select * from app.carteira_comercial($1)', [s]);
    const linhas = [['Cliente', 'Híbrido', 'Total', 'Vendido', 'Bonificado', 'Pedido', 'Faturado', 'Sem pedido', 'A faturar', 'Sell-out', 'Fonte do pedido'],
      ...rows.map((r) => [r.produtor, r.cultivar, Number(r.total), Number(r.vendido), Number(r.bonificado), Number(r.pedido), Number(r.faturado),
        Number(r.sem_pedido), Number(r.a_faturar), Number(r.sellout), r.fonte_pedido ?? ''])];
    const arquivo = nomeArq('gestao-de-carteira', s);
    await registrar(cx, 'carteira', s, arquivo, rows.length);
    return { arquivo, buf: xlsxSimples('Carteira', linhas) };
  });
}

/**
 * Planilha de GD no formato da companhia (colunas A–M). Realizado e
 * planejamento nunca se misturam; venda e bonificação vão em linhas separadas.
 */
export function planilhaGd(ctx, { safra, natureza } = {}) {
  const s = safraValida(safra);
  const nat = umDe(natureza, ['realizado', 'planejamento'], 'natureza', 'planejamento');
  return comContexto(ctx, async (cx) => {
    const cab = ['Safra', 'Natureza', 'Cliente', 'Fazenda', 'Talhão', 'Híbrido', 'Volume (sc)', 'Área (ha)', 'Canal', 'Campanha', 'Modalidade', 'Status', 'Objetivo'];
    let linhas;
    if (nat === 'planejamento') {
      const { rows } = await cx.query(`select a.*, p.nome as produtor, c.nome as canal from gd_area a join produtor p on p.id = a.produtor_id
        left join parceiro c on c.id = a.canal_id where a.safra = $1 and a.natureza = 'planejamento'
          and a.status not in ('cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada') order by p.nome, a.cultivar`, [s]);
      linhas = rows.map((a) => [s, 'Planejamento', a.produtor, a.fazenda ?? '', a.talhao ?? '', a.cultivar, a.volume_sc === null ? '' : Number(a.volume_sc),
        a.area_ha === null ? '' : Number(a.area_ha), a.canal ?? '', a.campanha ?? '', a.modalidade, a.status, a.objetivo ?? '']);
    } else {
      const gd = classificar(await dadosGd(cx, s)).filter((l) => l.ehGd);
      const { rows: areas } = await cx.query(`select produtor_id, cultivar, min(fazenda) as fazenda, min(talhao) as talhao, min(campanha) as campanha, sum(area_ha) as area_ha
                                               from gd_area where safra = $1 group by 1, 2`, [s]);
      const ar = new Map(areas.map((a) => [`${a.produtor_id}:${a.cultivar}`, a]));
      linhas = [];
      for (const l of gd) {
        const a = ar.get(`${l.produtorId}:${l.cultivar}`);
        const venda = Math.round((l.total - l.bonificado) * 100) / 100;
        const comum = [s, 'Realizado', l.produtor, a?.fazenda ?? '', a?.talhao ?? '', l.cultivar];
        if (venda > 0) linhas.push([...comum, venda, a?.area_ha ? Number(a.area_ha) : '', '', a?.campanha ?? '', 'comercial', l.classe, '']);
        if (l.bonificado > 0) linhas.push([...comum, l.bonificado, '', '', a?.campanha ?? '', 'bonificada', l.classe, '']);
      }
    }
    const arquivo = nomeArq(`gd-${nat}`, s);
    await registrar(cx, `gd_${nat}`, s, arquivo, linhas.length);
    return { arquivo, buf: xlsxSimples('Dados', [cab, ...linhas]) };
  });
}

/* --------------------------------------------------------------------- Raio-X */

const CFG_PADRAO = { aba: 'Base', colunaFranquia: 'A', valorFranquia: '', colunaCliente: 'B', colunaFazenda: null, colunaCanal: null,
  linhaInicio: 2, previsao: 'AJ', vendaFechada: 'AK', gdRealizado: 'AN', gdPlanejado: 'AO', gdTotal: 'AP' };
const COL = /^[A-Z]{1,3}$/;

export function guardarModelo(ctx, buf, q = {}) {
  soGestor(ctx, 'só o gestor troca o modelo do Raio-X');
  if (!buf?.length) throw new ErroDeUso('arquivo vazio');
  const cfg = { ...CFG_PADRAO };
  for (const k of Object.keys(CFG_PADRAO)) if (q[k] !== undefined && q[k] !== '') cfg[k] = k === 'linhaInicio' ? Number(q[k]) : String(q[k]);
  for (const k of ['colunaFranquia', 'colunaCliente', 'previsao', 'vendaFechada', 'gdRealizado', 'gdPlanejado', 'gdTotal', 'colunaFazenda', 'colunaCanal']) {
    if (cfg[k] !== null && !COL.test(String(cfg[k]).toUpperCase())) throw new ErroDeUso(`${k} deve ser uma letra de coluna`, k);
    if (cfg[k] !== null) cfg[k] = String(cfg[k]).toUpperCase();
  }
  if (!cfg.valorFranquia) throw new ErroDeUso('diga como a franquia aparece no modelo (ex.: LUCAS LODO)', 'valorFranquia');
  let linhas;
  try {
    const entradas = lerZip(buf);
    caminhoDaAba(entradas, cfg.aba);
    linhas = linhasNumeradas(entradas, cfg.aba).linhas;
  } catch (e) { throw new ErroDeUso(`modelo inválido: ${e.message}`); }
  const daFranquia = linhas.filter((l) => l.numero >= cfg.linhaInicio && String(l.celulas[cfg.colunaFranquia]?.valor ?? '').toUpperCase().includes(cfg.valorFranquia.toUpperCase())).length;
  return comContexto(ctx, async (cx) => {
    await cx.query('update rx_modelo set ativo = false where ativo');
    await cx.query(`insert into rx_modelo (tenant_id, nome, conteudo, cfg, por_usuario) values (app.tenant_atual(), $1, $2, $3, app.usuario_atual())`,
      [String(q.nome ?? 'raio-x.xlsx').slice(0, 200), buf, JSON.stringify(cfg)]);
    return { ok: true, cfg, linhasDaFranquia: daFranquia, linhasNaAba: linhas.length };
  });
}

export function modelo(ctx) {
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query(`select m.id, m.nome, m.cfg, m.enviado_em, length(m.conteudo) as bytes, u.nome as por
                                      from rx_modelo m left join usuario u on u.id = m.por_usuario where m.ativo`);
    return rows[0] ? { id: rows[0].id, nome: rows[0].nome, cfg: rows[0].cfg, enviadoEm: rows[0].enviado_em, bytes: rows[0].bytes, por: rows[0].por } : null;
  });
}

/** Os números do CRM por cliente: previsão, venda fechada e GD. */
async function numerosPorCliente(cx, s) {
  const { rows } = await cx.query(`
    with v as (select produtor_id, sum(sacas) filter (where tipo in ('venda', 'gd') and origem_volume <> 'estoque_canal') as fechada
                 from movimentacao where safra = $1 and cancelada_em is null group by 1),
    n as (select n.produtor_id, sum(coalesce(nullif(n.vol_provavel, 0), n.vol_potencial, 0)) as aberto
            from negocio n join estagio_negocio e on e.codigo = n.estagio and e.aberto where n.safra = $1 group by 1),
    a as (select produtor_id, sum(volume_sc) as planejado from gd_area where safra = $1
             and status not in ('cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada') and natureza = 'planejamento' group by 1)
    select p.id, p.nome, coalesce(array_agg(distinct ap.apelido) filter (where ap.apelido is not null), '{}') as apelidos,
           coalesce(array_agg(distinct pr.nome) filter (where pr.nome is not null), '{}') as fazendas,
           v.fechada, n.aberto, a.planejado
      from produtor_vinculo pv join produtor p on p.id = pv.produtor_id and p.fundido_em is null
      left join produtor_apelido ap on ap.produtor_id = p.id
      left join produtor_propriedade pp on pp.produtor_id = p.id and pp.fim is null left join propriedade pr on pr.id = pp.propriedade_id
      left join v on v.produtor_id = p.id left join n on n.produtor_id = p.id left join a on a.produtor_id = p.id
     group by p.id, p.nome, v.fechada, n.aberto, a.planejado`, [s]);
  const gd = classificar(await dadosGd(cx, s)).filter((l) => l.ehGd);
  const real = new Map();
  for (const l of gd) real.set(l.produtorId, (real.get(l.produtorId) ?? 0) + l.total);
  return rows.map((r) => {
    const fechada = r.fechada === null ? null : Number(r.fechada);
    const aberto = r.aberto === null ? null : Number(r.aberto);
    const gdReal = real.has(r.id) ? Math.round(real.get(r.id) * 100) / 100 : null;
    const gdPlan = r.planejado === null ? null : Number(r.planejado);
    return {
      id: r.id, nome: r.nome, apelidos: r.apelidos, fazendas: r.fazendas,
      previsao: fechada === null && aberto === null ? null : (fechada ?? 0) + (aberto ?? 0),
      vendaFechada: fechada, gdRealizado: gdReal, gdPlanejado: gdPlan,
      gdTotal: gdReal === null && gdPlan === null ? null : (gdReal ?? 0) + (gdPlan ?? 0),
    };
  });
}

export function raioX(ctx, { safra } = {}) {
  const s = safraValida(safra);
  return comContexto(ctx, async (cx) => {
    const { rows } = await cx.query('select * from rx_modelo where ativo');
    if (!rows.length) throw new NaoEncontrado('modelo do Raio-X (envie o modelo oficial primeiro)');
    const cfg = rows[0].cfg;
    const entradas = lerZip(rows[0].conteudo);
    const { caminho, xml, linhas } = linhasNumeradas(entradas, cfg.aba);
    const clientes = await numerosPorCliente(cx, s);
    const usados = new Set();
    const mudancas = new Map();
    let vinculadas = 0, semCliente = 0;
    const valores = (c) => ({ [cfg.previsao]: c.previsao, [cfg.vendaFechada]: c.vendaFechada, [cfg.gdRealizado]: c.gdRealizado, [cfg.gdPlanejado]: c.gdPlanejado, [cfg.gdTotal]: c.gdTotal });
    const pontuar = (c, nome, fazenda) => Math.max(semelhanca(nome, c.nome), ...c.apelidos.map((a) => semelhanca(nome, a)),
      fazenda ? Math.max(0, ...c.fazendas.map((f) => semelhanca(fazenda, f))) * 0.95 : 0);
    for (const l of linhas) {
      if (l.numero < cfg.linhaInicio) continue;
      if (!String(l.celulas[cfg.colunaFranquia]?.valor ?? '').toUpperCase().includes(cfg.valorFranquia.toUpperCase())) continue;
      const nome = String(l.celulas[cfg.colunaCliente]?.valor ?? '').trim();
      if (!nome) continue;
      const fazenda = cfg.colunaFazenda ? String(l.celulas[cfg.colunaFazenda]?.valor ?? '') : null;
      let melhor = null;
      for (const c of clientes) {
        if (usados.has(c.id)) continue;
        const sc = pontuar(c, nome, fazenda);
        if (sc >= 0.75 && (!melhor || sc > melhor.sc)) melhor = { c, sc };
      }
      if (!melhor) { semCliente++; continue; }
      usados.add(melhor.c.id);
      vinculadas++;
      mudancas.set(l.numero, valores(melhor.c));
    }
    // Cliente do CRM com número e fora do modelo entra no fim da Base.
    const novas = clientes.filter((c) => !usados.has(c.id) && (c.previsao || c.vendaFechada || c.gdTotal))
      .map((c) => ({ [cfg.colunaFranquia]: cfg.valorFranquia, [cfg.colunaCliente]: c.nome, ...valores(c) }));
    const { xml: novo, ultimaLinha } = definirCelulas(xml, mudancas, novas);
    const trocas = new Map([[caminho, Buffer.from(novo, 'utf8')]]);
    recalcularAoAbrir(entradas, trocas, cfg.aba, ultimaLinha);
    const arquivo = nomeArq('raio-x', s);
    const resumo = { vinculadas, acrescentadas: novas.length, linhasDoModeloSemCliente: semCliente };
    await registrar(cx, 'raio_x', s, arquivo, vinculadas + novas.length, resumo);
    return { arquivo, buf: escreverZip(entradas, trocas), resumo };
  });
}

