// SQL do estoque: entradas e baixas do estoque de canal; aquisições e vínculos
// do estoque próprio da franquia.

/* ------------------------------------------------------------ estoque de canal */

/** Entradas com saldo, mais antigas primeiro, travadas para a baixa. */
export async function entradasComSaldo(cx, canalId, safra, cultivar) {
  const { rows } = await cx.query(`
    select e.id, e.sacas - coalesce((select sum(b.sacas) from estoque_canal_baixa b join movimentacao m on m.id = b.movimentacao_id
                                       where b.entrada_id = e.id and m.cancelada_em is null), 0) as saldo
      from estoque_canal_entrada e
     where e.canal_id = $1 and e.safra = $2 and e.cultivar = $3 and e.cancelada_em is null
     order by e.data, e.criado_em
       for update of e`, [canalId, safra, cultivar]);
  return rows.map((r) => ({ id: r.id, saldo: Number(r.saldo) })).filter((r) => r.saldo > 0);
}

export async function baixar(cx, entradaId, movimentacaoId, sacas) {
  await cx.query(`insert into estoque_canal_baixa (tenant_id, entrada_id, movimentacao_id, sacas)
                  values (app.tenant_atual(), $1, $2, $3)`, [entradaId, movimentacaoId, sacas]);
}

export async function posicaoCanais(cx, safra) {
  const { rows } = await cx.query(`
    with ent as (
      select e.canal_id, e.cultivar, sum(e.sacas) as entrada
        from estoque_canal_entrada e where e.safra = $1 and e.cancelada_em is null group by 1, 2),
    bx as (
      select e.canal_id, e.cultivar, sum(b.sacas) as baixado
        from estoque_canal_baixa b join estoque_canal_entrada e on e.id = b.entrada_id
        join movimentacao m on m.id = b.movimentacao_id
       where e.safra = $1 and e.cancelada_em is null and m.cancelada_em is null group by 1, 2),
    ped as (
      select pc.canal_id, upper(coalesce(i.hibrido, i.material)) as cultivar, sum(i.sacas) as pedido, sum(i.faturado_sc) as faturado
        from pedido_cia pc join pedido_cia_item i on i.pedido_cia_id = pc.id
       where pc.safra = $1 and pc.canal_id is not null and coalesce(pc.status, '') <> 'cancelado' group by 1, 2),
    atrib as (
      select m.canal_id, upper(m.cultivar) as cultivar, sum(m.sacas) as atribuido
        from movimentacao m
       where m.safra = $1 and m.canal_id is not null and m.cancelada_em is null and m.tipo in ('venda', 'gd', 'bonificacao')
         and m.origem_volume <> 'estoque_canal'
       group by 1, 2)
    select c.id as canal_id, c.nome as canal, k.cultivar,
           coalesce(ent.entrada, 0) as entrada, coalesce(bx.baixado, 0) as baixado,
           coalesce(ped.pedido, 0) as pedido, coalesce(ped.faturado, 0) as faturado, coalesce(atrib.atribuido, 0) as atribuido
      from (select canal_id, cultivar from ent union select canal_id, cultivar from ped) k
      join parceiro c on c.id = k.canal_id
      left join ent on ent.canal_id = k.canal_id and ent.cultivar = k.cultivar
      left join bx on bx.canal_id = k.canal_id and bx.cultivar = k.cultivar
      left join ped on ped.canal_id = k.canal_id and ped.cultivar = k.cultivar
      left join atrib on atrib.canal_id = k.canal_id and atrib.cultivar = k.cultivar
     order by c.nome, k.cultivar`, [safra]);
  return rows;
}

export async function entradas(cx, safra, canalId) {
  const { rows } = await cx.query(`
    select e.*, c.nome as canal, u.nome as por, pc.numero_sap,
           e.sacas - coalesce((select sum(b.sacas) from estoque_canal_baixa b join movimentacao m on m.id = b.movimentacao_id
                                where b.entrada_id = e.id and m.cancelada_em is null), 0) as saldo,
           coalesce((select json_agg(json_build_object('codigo', m.codigo, 'produtor', p.nome, 'sacas', b.sacas, 'data', m.data, 'cancelada', m.cancelada_em is not null) order by m.data)
                       from estoque_canal_baixa b join movimentacao m on m.id = b.movimentacao_id join produtor p on p.id = m.produtor_id
                      where b.entrada_id = e.id), '[]') as baixas
      from estoque_canal_entrada e join parceiro c on c.id = e.canal_id
      left join usuario u on u.id = e.por_usuario left join pedido_cia pc on pc.id = e.pedido_cia_id
     where e.safra = $1 and ($2::uuid is null or e.canal_id = $2) and e.cancelada_em is null
     order by c.nome, e.cultivar, e.data`, [safra, canalId ?? null]);
  return rows;
}

export async function criarEntrada(cx, e) {
  const { rows } = await cx.query(`
    insert into estoque_canal_entrada (tenant_id, canal_id, safra, cultivar, sacas, data, origem, pedido_cia_id, observacao, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, coalesce($5::date, current_date), $6, $7, $8, app.usuario_atual()) returning id`,
  [e.canalId, e.safra, e.cultivar, e.sacas, e.data, e.origem, e.pedidoCiaId, e.observacao]);
  return rows[0].id;
}

export async function cancelarEntrada(cx, id, motivo) {
  const { rows } = await cx.query(`
    update estoque_canal_entrada e set cancelada_em = now(), motivo_cancelamento = $2
     where e.id = $1 and e.cancelada_em is null
       and not exists (select 1 from estoque_canal_baixa b join movimentacao m on m.id = b.movimentacao_id
                        where b.entrada_id = e.id and m.cancelada_em is null)
    returning id`, [id, motivo]);
  return rows[0] ?? null;
}

/* ---------------------------------------------------------- estoque próprio */

export async function aquisicoes(cx, safra) {
  const { rows } = await cx.query(`
    select a.*, pc.numero_sap as pedido_numero,
           (select coalesce(sum(i.sacas), 0) from pedido_cia_item i where i.pedido_cia_id = a.pedido_cia_id and upper(coalesce(i.hibrido, i.material)) = a.cultivar) as oficial_sacas,
           (select coalesce(sum(i.faturado_sc), 0) from pedido_cia_item i where i.pedido_cia_id = a.pedido_cia_id and upper(coalesce(i.hibrido, i.material)) = a.cultivar) as oficial_faturado
      from aquisicao a left join pedido_cia pc on pc.id = a.pedido_cia_id
     where a.safra = $1 and a.cancelada_em is null order by a.cultivar, a.data, a.criado_em`, [safra]);
  return rows;
}
export async function aquisicao(cx, id) {
  const { rows } = await cx.query('select * from aquisicao where id = $1 and cancelada_em is null', [id]);
  return rows[0] ?? null;
}
export async function criarAquisicao(cx, a) {
  const { rows } = await cx.query(`
    insert into aquisicao (tenant_id, safra, cultivar, sacas, faturado_sc, etapa, numero_sap, pedido_cia_id, preco_sc, data, observacao, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, coalesce($9::date, current_date), $10, app.usuario_atual()) returning id`,
  [a.safra, a.cultivar, a.sacas, a.faturadoSc, a.etapa, a.numeroSap, a.pedidoCiaId, a.precoSc, a.data, a.observacao]);
  return rows[0].id;
}
export async function atualizarAquisicao(cx, id, a) {
  await cx.query(`
    update aquisicao set etapa = coalesce($2, etapa), faturado_sc = coalesce($3, faturado_sc), numero_sap = coalesce($4, numero_sap),
           pedido_cia_id = coalesce($5, pedido_cia_id), sacas = coalesce($6, sacas), preco_sc = coalesce($7, preco_sc)
     where id = $1`, [id, a.etapa ?? null, a.faturadoSc ?? null, a.numeroSap ?? null, a.pedidoCiaId ?? null, a.sacas ?? null, a.precoSc ?? null]);
}
export async function cancelarAquisicao(cx, id, motivo) {
  const { rows } = await cx.query(`update aquisicao set cancelada_em = now(), motivo_cancelamento = $2 where id = $1 and cancelada_em is null returning id`, [id, motivo]);
  if (rows[0]) await cx.query('delete from aquisicao_vinculo where aquisicao_id = $1', [id]);
  return rows[0] ?? null;
}

/** Destinações: o que saiu do estoque próprio para produtores. */
export async function destinacoes(cx, safra) {
  const { rows } = await cx.query(`
    select m.id, m.codigo, m.tipo, upper(m.cultivar) as cultivar, m.sacas, m.data, m.produtor_id, p.nome as produtor, m.preco_sc
      from movimentacao m join produtor p on p.id = m.produtor_id
     where m.safra = $1 and m.cancelada_em is null and m.origem_volume = 'estoque_proprio'
     order by m.data, m.criado_em`, [safra]);
  return rows;
}
export async function vinculos(cx, safra) {
  const { rows } = await cx.query(`
    select v.* from aquisicao_vinculo v join aquisicao a on a.id = v.aquisicao_id
     where a.safra = $1 and a.cancelada_em is null`, [safra]);
  return rows;
}
export async function criarVinculo(cx, v) {
  const { rows } = await cx.query(`
    insert into aquisicao_vinculo (tenant_id, aquisicao_id, movimentacao_id, parcela, sacas)
    values (app.tenant_atual(), $1, $2, $3, $4)
    on conflict (aquisicao_id, movimentacao_id, parcela) do update set sacas = excluded.sacas returning id`,
  [v.aquisicaoId, v.movimentacaoId, v.parcela, v.sacas]);
  return rows[0].id;
}
export async function removerVinculo(cx, id) {
  const { rowCount } = await cx.query('delete from aquisicao_vinculo where id = $1', [id]);
  return rowCount > 0;
}

/** Pedidos oficiais que podem ser a aquisição: sem cliente, mesmo híbrido, volume parecido, ainda livres. */
export async function pedidosCandidatos(cx, safra, cultivar, sacas) {
  const { rows } = await cx.query(`
    select pc.id, pc.numero_sap, pc.comprador, i.sacas, i.faturado_sc
      from pedido_cia pc join pedido_cia_item i on i.pedido_cia_id = pc.id
     where pc.safra = $1 and pc.produtor_id is null and upper(coalesce(i.hibrido, i.material)) = $2
       and abs(i.sacas - $3) <= $3 * 0.05
       and not exists (select 1 from aquisicao a where a.pedido_cia_id = pc.id and a.cancelada_em is null)`, [safra, cultivar, sacas]);
  return rows;
}
export async function pedidoCiaPorNumero(cx, numero) {
  const { rows } = await cx.query('select id from pedido_cia where numero_sap = $1', [numero]);
  return rows[0]?.id ?? null;
}
