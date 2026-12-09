// SQL do financeiro: componentes da contraprestação, a base de cálculo
// (faturado, a faturar, sem pedido), recebimentos e despesas.

export async function componentes(cx, safra) {
  const { rows } = await cx.query('select * from contra_componente where safra = $1 order by ordem', [safra]);
  return rows;
}

/** Primeira leitura da safra: copia o motor padrão da rede. */
export async function semearComponentes(cx, safra) {
  await cx.query(`
    insert into contra_componente (tenant_id, safra, codigo, nome, pct, tipo, quando, meta_pct, ordem)
    select app.tenant_atual(), $1, codigo, nome, pct, tipo, quando, meta_pct, ordem from contra_componente_padrao
    on conflict do nothing`, [safra]);
}

export async function mudarComponente(cx, safra, codigo, c) {
  const { rows } = await cx.query(`
    update contra_componente set pct = coalesce($3, pct), ativo = coalesce($4, ativo),
           atingido = case when $5::boolean then $6::boolean else atingido end
     where safra = $1 and codigo = $2 returning *`, [safra, codigo, c.pct ?? null, c.ativo ?? null, c.mudaAtingido ?? false, c.atingido ?? null]);
  return rows[0] ?? null;
}

export async function regras(cx, safra, chaves) {
  const { rows } = await cx.query('select k, app.regra($1, k) as v from unnest($2::text[]) k', [safra, chaves]);
  return Object.fromEntries(rows.map((r) => [r.k, r.v]));
}

/** Linhas faturadas de venda (ZFD é bonificação: fora da contraprestação). */
export async function faturado(cx, safra) {
  const { rows } = await cx.query(`
    select f.id, f.nf, f.data_faturamento, f.sacas, f.receita, f.preco_sc, f.tipo_ordem,
           upper(coalesce(f.hibrido, f.material)) as cultivar, pc.produtor_id, p.nome as produtor, pc.numero_sap
      from faturamento_linha f join pedido_cia pc on pc.id = f.pedido_cia_id
      left join produtor p on p.id = pc.produtor_id
     where pc.safra = $1 and upper(coalesce(f.tipo_ordem, pc.tipo_ordem, '')) <> 'ZFD' and f.sacas > 0
     order by f.data_faturamento nulls last`, [safra]);
  return rows;
}

/** O que está em pedido oficial e ainda não faturou. */
export async function aFaturar(cx, safra) {
  const { rows } = await cx.query(`
    select i.id, upper(coalesce(i.hibrido, i.material)) as cultivar, i.sacas - i.faturado_sc as sacas,
           case when i.receita is not null and i.sacas > 0 then i.receita / i.sacas end as preco_sc,
           pc.produtor_id, p.nome as produtor, pc.numero_sap
      from pedido_cia_item i join pedido_cia pc on pc.id = i.pedido_cia_id
      left join produtor p on p.id = pc.produtor_id
     where pc.safra = $1 and upper(coalesce(pc.tipo_ordem, '')) <> 'ZFD' and coalesce(pc.status, '') <> 'cancelado'
       and i.sacas > i.faturado_sc`, [safra]);
  return rows;
}

/**
 * Vendido como venda nova (não sai de estoque de canal nem do estoque próprio:
 * esses já contaram uma vez) que ainda não tem pedido. Pedido vem da carteira,
 * onde o oficial prevalece sobre o manual.
 */
export async function semPedido(cx, safra) {
  const { rows } = await cx.query(`
    with vend as (
      select m.produtor_id, upper(m.cultivar) as cultivar, sum(m.sacas) as sacas,
             sum(m.sacas * m.preco_sc) filter (where m.preco_sc is not null) / nullif(sum(m.sacas) filter (where m.preco_sc is not null), 0) as preco_sc
        from movimentacao m
       where m.safra = $1 and m.cancelada_em is null and m.tipo in ('venda', 'gd') and m.origem_volume = 'nova'
       group by 1, 2),
    ped as (select produtor_id, cultivar, sum(pedido) as pedido from app.carteira_comercial($1) group by 1, 2)
    select v.produtor_id, p.nome as produtor, v.cultivar, v.sacas - coalesce(pe.pedido, 0) as sacas, v.preco_sc
      from vend v join produtor p on p.id = v.produtor_id
      left join ped pe on pe.produtor_id = v.produtor_id and pe.cultivar = v.cultivar
     where v.sacas > coalesce(pe.pedido, 0)`, [safra]);
  return rows;
}

/** Preço médio das vendas do cliente + híbrido, para quando a linha oficial não traz. */
export async function precosDeVenda(cx, safra) {
  const { rows } = await cx.query(`
    select produtor_id, upper(cultivar) as cultivar, sum(sacas * preco_sc) / sum(sacas) as preco_sc
      from movimentacao where safra = $1 and cancelada_em is null and preco_sc is not null and tipo in ('venda', 'gd')
     group by 1, 2`, [safra]);
  return new Map(rows.map((r) => [`${r.produtor_id}:${r.cultivar}`, Number(r.preco_sc)]));
}

export async function vendidoTotal(cx, safra) {
  const { rows } = await cx.query(`select coalesce(sum(vendido), 0) as v from app.carteira_comercial($1)`, [safra]);
  return Number(rows[0].v);
}

export async function safrasComOficial(cx) {
  const { rows } = await cx.query('select distinct safra from pedido_cia order by safra');
  return rows.map((r) => r.safra);
}

/* ------------------------------------------------------------- recebimento */

export async function recebimentos(cx, { de, ate, safra } = {}) {
  const { rows } = await cx.query(`
    select r.*, u.nome as por from recebimento r left join usuario u on u.id = r.por_usuario
     where r.cancelado_em is null and ($1::date is null or r.data >= $1) and ($2::date is null or r.data <= $2)
       and ($3::text is null or r.safra = $3)
     order by r.data`, [de ?? null, ate ?? null, safra ?? null]);
  return rows;
}
export async function criarRecebimento(cx, r) {
  const { rows } = await cx.query(`
    insert into recebimento (tenant_id, safra, data, valor, descricao, origem, nf, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, app.usuario_atual()) returning *`,
  [r.safra, r.data, r.valor, r.descricao, r.origem, r.nf]);
  return rows[0];
}
export async function cancelarRecebimento(cx, id, motivo) {
  const { rows } = await cx.query(`update recebimento set cancelado_em = now(), motivo_cancelamento = $2
                                    where id = $1 and cancelado_em is null returning id`, [id, motivo]);
  return rows[0] ?? null;
}

/* ----------------------------------------------------------------- despesa */

export async function despesas(cx, { ate } = {}) {
  // Recorrente que começou antes do período ainda vale: o filtro de início fica no serviço.
  const { rows } = await cx.query(`
    select d.*, u.nome as por from despesa d left join usuario u on u.id = d.por_usuario
     where d.cancelada_em is null and ($1::date is null or d.data <= $1)
     order by d.data`, [ate ?? null]);
  return rows;
}
export async function despesa(cx, id) {
  const { rows } = await cx.query('select * from despesa where id = $1', [id]);
  return rows[0] ?? null;
}
export async function criarDespesa(cx, d) {
  const { rows } = await cx.query(`
    insert into despesa (tenant_id, data, descricao, categoria, centro_custo, valor, recorrencia, recorrente_ate, pago, importacao_id, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, app.usuario_atual()) returning *`,
  [d.data, d.descricao, d.categoria, d.centroCusto, d.valor, d.recorrencia, d.recorrenteAte, d.pago, d.importacaoId ?? null]);
  return rows[0];
}
export async function atualizarDespesa(cx, id, d) {
  const { rows } = await cx.query(`
    update despesa set valor = case when $2::boolean then $3::numeric else valor end, pago = coalesce($4, pago),
           categoria = coalesce($5, categoria), centro_custo = coalesce($6, centro_custo)
     where id = $1 and cancelada_em is null returning *`,
  [id, d.mudaValor ?? false, d.valor ?? null, d.pago ?? null, d.categoria ?? null, d.centroCusto ?? null]);
  return rows[0] ?? null;
}
export async function cancelarDespesa(cx, id, motivo) {
  const { rows } = await cx.query(`update despesa set cancelada_em = now(), motivo_cancelamento = $2
                                    where id = $1 and cancelada_em is null returning id`, [id, motivo]);
  return rows[0] ?? null;
}
