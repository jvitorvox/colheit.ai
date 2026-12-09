// SQL do oficial da companhia: pedido, item, faturamento, crédito e NF.

const PEDIDO = `
  select pc.*, p.nome as produtor, c.nome as canal,
         coalesce((select json_agg(json_build_object('id', i.id, 'material', i.material, 'hibrido', i.hibrido,
                    'sacas', i.sacas, 'faturadoSc', i.faturado_sc, 'receita', i.receita) order by i.material)
                     from pedido_cia_item i where i.pedido_cia_id = pc.id), '[]') as itens,
         (select coalesce(sum(i.sacas), 0) from pedido_cia_item i where i.pedido_cia_id = pc.id) as sacas,
         (select coalesce(sum(i.faturado_sc), 0) from pedido_cia_item i where i.pedido_cia_id = pc.id) as faturado
    from pedido_cia pc
    left join produtor p on p.id = pc.produtor_id
    left join parceiro c on c.id = pc.canal_id`;

export async function pedidoPorSap(cx, numero) {
  const { rows } = await cx.query(`${PEDIDO} where pc.numero_sap = $1`, [numero]);
  return rows[0] ?? null;
}
export async function pedido(cx, id) {
  const { rows } = await cx.query(`${PEDIDO} where pc.id = $1`, [id]);
  return rows[0] ?? null;
}
export async function listarPedidos(cx, { safra, semCliente } = {}) {
  const { rows } = await cx.query(`${PEDIDO}
     where ($1::text is null or pc.safra = $1) and ($2::boolean is not true or pc.produtor_id is null)
     order by pc.data_pedido desc nulls last, pc.numero_sap desc`, [safra ?? null, semCliente ?? null]);
  return rows;
}

export async function inserirPedido(cx, p) {
  const { rows } = await cx.query(`
    insert into pedido_cia (tenant_id, numero_sap, ref_cliente, tipo_ordem, comprador, canal_id, produtor_id,
                            vinculo_origem, safra, status, data_pedido, importacao_id)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
  [p.numeroSap, p.refCliente, p.tipoOrdem, p.comprador, p.canalId, p.produtorId, p.vinculoOrigem, p.safra, p.status, p.dataPedido, p.importacaoId]);
  return rows[0].id;
}
export async function atualizarPedido(cx, id, p) {
  await cx.query(`
    update pedido_cia set ref_cliente = coalesce($2, ref_cliente), tipo_ordem = coalesce($3, tipo_ordem),
           comprador = coalesce($4, comprador), canal_id = coalesce($5, canal_id),
           produtor_id = coalesce(produtor_id, $6), vinculo_origem = coalesce(vinculo_origem, $7),
           status = coalesce($8, status), data_pedido = coalesce($9, data_pedido),
           importacao_id = $10, atualizado_em = now()
     where id = $1`,
  [id, p.refCliente, p.tipoOrdem, p.comprador, p.canalId, p.produtorId, p.vinculoOrigem, p.status, p.dataPedido, p.importacaoId]);
}
export async function versao(cx, pedidoId, importacaoId, dado) {
  const { rows } = await cx.query(`insert into pedido_cia_versao (tenant_id, pedido_cia_id, importacao_id, dado)
                                   values (app.tenant_atual(), $1, $2, $3) returning id`, [pedidoId, importacaoId, JSON.stringify(dado)]);
  return rows[0].id;
}
export async function versoes(cx, pedidoId) {
  const { rows } = await cx.query(`select v.*, i.arquivo from pedido_cia_versao v left join importacao i on i.id = v.importacao_id
                                    where v.pedido_cia_id = $1 order by v.em desc`, [pedidoId]);
  return rows;
}

export async function item(cx, pedidoId, material) {
  const { rows } = await cx.query('select * from pedido_cia_item where pedido_cia_id = $1 and material = $2', [pedidoId, material]);
  return rows[0] ?? null;
}
export async function gravarItem(cx, pedidoId, i) {
  const { rows } = await cx.query(`
    insert into pedido_cia_item (tenant_id, pedido_cia_id, material, hibrido, produto_id, sacas, faturado_sc, receita)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7)
    on conflict (pedido_cia_id, material) do update set hibrido = excluded.hibrido, produto_id = excluded.produto_id,
      sacas = excluded.sacas, faturado_sc = excluded.faturado_sc, receita = excluded.receita
    returning id`, [pedidoId, i.material, i.hibrido, i.produtoId, i.sacas, i.faturado, i.receita]);
  return rows[0].id;
}

export async function faturamento(cx, pedidoId, material, nf) {
  const { rows } = await cx.query('select * from faturamento_linha where pedido_cia_id = $1 and material = $2 and nf = $3', [pedidoId, material, nf]);
  return rows[0] ?? null;
}
export async function gravarFaturamento(cx, pedidoId, f) {
  const { rows } = await cx.query(`
    insert into faturamento_linha (tenant_id, pedido_cia_id, material, hibrido, nf, tipo_ordem, ref_cliente, sacas, receita,
                                   juros, preco_sc, status, data_faturamento, importacao_id)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    on conflict (pedido_cia_id, material, nf) do update set hibrido = excluded.hibrido, tipo_ordem = excluded.tipo_ordem,
      ref_cliente = excluded.ref_cliente, sacas = excluded.sacas, receita = excluded.receita, juros = excluded.juros,
      preco_sc = excluded.preco_sc, status = excluded.status, data_faturamento = excluded.data_faturamento,
      importacao_id = excluded.importacao_id
    returning id`, [pedidoId, f.material, f.hibrido, f.nf, f.tipoOrdem, f.refCliente, f.sacas, f.receita, f.juros, f.precoSc,
    f.status, f.dataFaturamento, f.importacaoId]);
  return rows[0].id;
}
export async function listarFaturamento(cx, { safra, de, ate } = {}) {
  const { rows } = await cx.query(`
    select f.*, pc.numero_sap, pc.safra, pc.produtor_id, p.nome as produtor, c.nome as canal
      from faturamento_linha f join pedido_cia pc on pc.id = f.pedido_cia_id
      left join produtor p on p.id = pc.produtor_id left join parceiro c on c.id = pc.canal_id
     where ($1::text is null or pc.safra = $1) and ($2::date is null or f.data_faturamento >= $2)
       and ($3::date is null or f.data_faturamento <= $3)
     order by f.data_faturamento desc nulls last`, [safra ?? null, de ?? null, ate ?? null]);
  return rows;
}

export async function vincular(cx, id, produtorId, origem) {
  await cx.query(`update pedido_cia set produtor_id = $2, vinculo_origem = $3, atualizado_em = now() where id = $1`, [id, produtorId, origem]);
}
export async function ligarPedidoTenant(cx, id, pedidoId) {
  await cx.query('update pedido_cia set pedido_id = $2 where id = $1', [id, pedidoId]);
}

/* ------------------------------------------------------------------ crédito */

export async function credito(cx, produtorId, safra) {
  const { rows } = await cx.query('select * from credito where produtor_id = $1 and safra = $2', [produtorId, safra]);
  return rows[0] ?? null;
}
export async function gravarCredito(cx, c) {
  const { rows } = await cx.query(`
    insert into credito (tenant_id, produtor_id, safra, negocio_id, etapa, garantia, limite, observacao)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7)
    on conflict (tenant_id, produtor_id, safra) do update set etapa = excluded.etapa, garantia = coalesce(excluded.garantia, credito.garantia),
      limite = coalesce(excluded.limite, credito.limite), observacao = coalesce(excluded.observacao, credito.observacao),
      negocio_id = coalesce(excluded.negocio_id, credito.negocio_id), atualizado_em = now()
    returning *`, [c.produtorId, c.safra, c.negocioId, c.etapa, c.garantia, c.limite, c.observacao]);
  return rows[0];
}
export async function historicoCredito(cx, creditoId, h) {
  await cx.query(`insert into credito_historico (tenant_id, credito_id, de, para, observacao, origem, por_usuario)
                  values (app.tenant_atual(), $1, $2, $3, $4, $5, app.usuario_atual())`,
  [creditoId, h.de, h.para, h.observacao ?? null, h.origem ?? 'manual']);
}

// Volume em jogo de cada cliente na safra: o que o crédito trava.
export async function funilCredito(cx, safra) {
  const { rows } = await cx.query(`
    with volume as (
      select produtor_id, sum(total) as total, sum(pedido) as pedido, sum(faturado) as faturado
        from app.carteira_comercial($1) group by produtor_id),
    abertos as (
      select n.produtor_id, sum(coalesce(nullif(n.vol_provavel, 0), n.vol_potencial, 0)) as em_negociacao
        from negocio n join estagio_negocio e on e.codigo = n.estagio and e.aberto
       where n.safra = $1 group by n.produtor_id)
    select p.id as produtor_id, p.nome as produtor, coalesce(c.etapa, 'nao_solicitado') as etapa, c.id as credito_id,
           c.garantia, c.limite, c.atualizado_em,
           coalesce(v.total, 0) as vendido, coalesce(v.pedido, 0) as pedido, coalesce(v.faturado, 0) as faturado,
           coalesce(a.em_negociacao, 0) as em_negociacao
      from produtor p
      join produtor_vinculo pv on pv.produtor_id = p.id
      left join credito c on c.produtor_id = p.id and c.safra = $1
      left join volume v on v.produtor_id = p.id
      left join abertos a on a.produtor_id = p.id
     where c.id is not null or coalesce(v.total, 0) + coalesce(a.em_negociacao, 0) > 0
     order by coalesce(v.total, 0) + coalesce(a.em_negociacao, 0) desc`, [safra]);
  return rows;
}
export async function historicoDoCredito(cx, creditoId) {
  const { rows } = await cx.query(`select h.*, u.nome as por from credito_historico h left join usuario u on u.id = h.por_usuario
                                    where h.credito_id = $1 order by h.em desc`, [creditoId]);
  return rows;
}

/* ------------------------------------------------------------------------ NF */

export async function notaPorChave(cx, chave) {
  const { rows } = await cx.query('select * from nota_fiscal where chave = $1', [chave]);
  return rows[0] ?? null;
}
export async function gravarNota(cx, n) {
  const { rows } = await cx.query(`
    insert into nota_fiscal (tenant_id, chave, numero, serie, emitida_em, valor, emitente, destinatario, documento_dest,
                             produtor_id, negocio_id, pedido_cia_id, itens, origem, midia_id)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning *`,
  [n.chave, n.numero, n.serie, n.emitidaEm, n.valor, n.emitente, n.destinatario, n.documentoDest, n.produtorId,
    n.negocioId, n.pedidoCiaId, JSON.stringify(n.itens ?? []), n.origem, n.midiaId ?? null]);
  return rows[0];
}
export async function listarNotas(cx, { produtorId, negocioId } = {}) {
  const { rows } = await cx.query(`select n.*, p.nome as produtor from nota_fiscal n left join produtor p on p.id = n.produtor_id
     where ($1::uuid is null or n.produtor_id = $1) and ($2::uuid is null or n.negocio_id = $2) order by n.emitida_em desc nulls last`,
  [produtorId ?? null, negocioId ?? null]);
  return rows;
}
export async function produtorPorDocumento(cx, doc) {
  const { rows } = await cx.query(`select pd.produtor_id from produtor_documento pd join produtor_vinculo pv on pv.produtor_id = pd.produtor_id
                                    where pd.valor = $1 limit 1`, [doc]);
  return rows[0]?.produtor_id ?? null;
}
