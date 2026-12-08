// SQL do módulo comercial: parceiros, negócios, o livro de movimentações, a
// Gestão de carteira e os Ajustes de CRM.

/* ------------------------------------------------------------------ apoio */

export async function proximoNumero(cx, serie) {
  const { rows } = await cx.query('select app.proximo_numero($1) as n', [serie]);
  return rows[0].n;
}

export async function produtorNaCarteira(cx, produtorId) {
  const { rows } = await cx.query(
    'select 1 from produtor_vinculo where produtor_id = $1 and tenant_id = app.tenant_atual()',
    [produtorId]);
  return rows.length > 0;
}

export async function estagios(cx) {
  const { rows } = await cx.query('select * from estagio_negocio order by ordem');
  return rows;
}

/* -------------------------------------------------------------- parceiros */

export async function criarParceiro(cx, p) {
  const { rows } = await cx.query(`
    insert into parceiro (tenant_id, tipo, nome, generico)
    values (app.tenant_atual(), $1, $2, $3) returning *`, [p.tipo, p.nome, p.generico]);
  return rows[0];
}

export async function listarParceiros(cx, tipo) {
  const { rows } = await cx.query(`
    select * from parceiro
     where arquivado_em is null and ($1::text is null or tipo = $1)
     order by tipo, nome`, [tipo ?? null]);
  return rows;
}

export async function parceiro(cx, id) {
  const { rows } = await cx.query('select * from parceiro where id = $1', [id]);
  return rows[0] ?? null;
}

/* --------------------------------------------------------------- negócios */

// Colunas derivadas num lugar só: a tela não recalcula probabilidade nem volume.
const NEGOCIO = `
  select n.*, e.nome as estagio_nome, e.aberto, c.generico as canal_generico,
         coalesce(n.probabilidade, e.probabilidade) as prob_efetiva,
         case when coalesce(n.vol_provavel, 0) > 0 then n.vol_provavel
              else n.vol_potencial end as volume,
         p.nome as produtor, c.nome as canal,
         coalesce((select sum(m.sacas) from movimentacao m
                    where m.negocio_id = n.id and m.cancelada_em is null
                      and m.tipo in ('venda', 'gd', 'bonificacao')), 0) as vinculado_sc,
         (n.fechar_ate < current_date and e.aberto) as vencido
    from negocio n
    join estagio_negocio e on e.codigo = n.estagio
    join produtor p on p.id = n.produtor_id
    left join parceiro c on c.id = n.canal_id`;

export async function abrirNegocio(cx, n) {
  const { rows } = await cx.query(`
    insert into negocio (tenant_id, codigo, produtor_id, safra, cultivar, canal_id, estagio,
                         probabilidade, vol_potencial, vol_provavel, fechar_ate, saldo_de,
                         responsavel_id)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, app.usuario_atual())
    returning id`,
  [n.codigo, n.produtorId, n.safra, n.cultivar, n.canalId, n.estagio, n.probabilidade,
    n.volPotencial, n.volProvavel, n.fecharAte, n.saldoDe ?? null]);
  return rows[0].id;
}

export async function negocio(cx, id) {
  const { rows } = await cx.query(`${NEGOCIO} where n.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listarNegocios(cx, { safra, produtorId, aberto } = {}) {
  const { rows } = await cx.query(`${NEGOCIO}
     where ($1::text is null or n.safra = $1)
       and ($2::uuid is null or n.produtor_id = $2)
       and ($3::boolean is null or e.aberto = $3)
     order by e.aberto desc, n.fechar_ate nulls last, p.nome`,
  [safra ?? null, produtorId ?? null, aberto ?? null]);
  return rows;
}

/** Abertos do produtor na safra, do mesmo híbrido ou sem híbrido definido. */
export async function negociosCompativeis(cx, produtorId, safra, cultivar) {
  const { rows } = await cx.query(`${NEGOCIO}
     where n.produtor_id = $1 and n.safra = $2 and e.aberto
       and (n.cultivar is null or upper(n.cultivar) = upper($3))
     order by n.criado_em`, [produtorId, safra, cultivar]);
  return rows;
}

/**
 * Abertos de OUTRO produtor que batem com a venda: mesmo canal, mesmo híbrido,
 * volume a 10%, aberto antes do lançamento. Canal genérico (venda direta) não
 * entra — ali canal + volume casa com meio mundo.
 */
export async function negociosDeOutroCliente(cx, mov, tolerancia = 0.1) {
  const { rows } = await cx.query(`select x.* from (${NEGOCIO}) x
     where x.produtor_id <> $1 and x.safra = $2 and x.aberto
       and x.canal_id = $3
       and upper(x.cultivar) = upper($4)
       and abs(coalesce(nullif(x.vol_provavel, 0), x.vol_potencial) - $5) <= $5 * $6
       and x.criado_em <= coalesce($7, now())
       and not ($8::uuid = any(x.nao_relacionar))
     order by x.criado_em`,
  [mov.produtor_id, mov.safra, mov.canal_id, mov.cultivar, mov.sacas, tolerancia, mov.criado_em ?? null, mov.id]);
  return rows;
}

export async function gravarVendedor(cx, movId, v) {
  await cx.query(`insert into movimentacao_vendedor (tenant_id, movimentacao_id, usuario_id, participacao)
                  values (app.tenant_atual(), $1, $2, $3)`, [movId, v.usuarioId, v.participacao]);
}

export async function naoRelacionar(cx, negocioId, movId) {
  await cx.query(`update negocio set nao_relacionar = array_append(nao_relacionar, $2)
                   where id = $1 and not ($2 = any(nao_relacionar))`, [negocioId, movId]);
}

const PEDIDO_MANUAL = `select pm.*, p.nome as produtor from pedido_manual pm join produtor p on p.id = pm.produtor_id`;

export async function pedidoManualPorCliente(cx, clienteId) {
  const { rows } = await cx.query(`${PEDIDO_MANUAL} where pm.cliente_id = $1`, [clienteId]);
  return rows[0] ?? null;
}
export async function pedidoManual(cx, id) {
  const { rows } = await cx.query(`${PEDIDO_MANUAL} where pm.id = $1`, [id]);
  return rows[0] ?? null;
}
export async function lancarPedidoManual(cx, p) {
  const { rows } = await cx.query(`
    insert into pedido_manual (tenant_id, codigo, cliente_id, produtor_id, negocio_id, safra, cultivar, sacas, status,
                               faturado_sc, canal_id, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7::numeric, $8, case when $8 = 'faturado' then $7::numeric else 0 end, $9, app.usuario_atual())
    returning id`, [p.codigo, p.clienteId, p.produtorId, p.negocioId, p.safra, p.cultivar, p.sacas, p.status, p.canalId]);
  return pedidoManual(cx, rows[0].id);
}
export async function atualizarPedidoManual(cx, id, p) {
  await cx.query(`update pedido_manual set status = $2, motivo = $3, sacas = $4, faturado_sc = $5, atualizado_em = now()
                   where id = $1`, [id, p.status, p.motivo, p.sacas, p.faturado]);
  return pedidoManual(cx, id);
}
export async function listarPedidosManuais(cx, safra, produtorId) {
  const { rows } = await cx.query(`${PEDIDO_MANUAL}
     where ($1::text is null or pm.safra = $1) and ($2::uuid is null or pm.produtor_id = $2)
     order by pm.criado_em desc`, [safra, produtorId]);
  return rows;
}

const CAMPOS_NEGOCIO = {
  estagio: 'estagio', probabilidade: 'probabilidade', volPotencial: 'vol_potencial',
  volProvavel: 'vol_provavel', fecharAte: 'fechar_ate', motivo: 'motivo',
  cultivar: 'cultivar', canalId: 'canal_id',
};

export async function atualizarNegocio(cx, id, mudancas) {
  const sets = [];
  const valores = [id];
  for (const [chave, valor] of Object.entries(mudancas)) {
    valores.push(valor);
    sets.push(`${CAMPOS_NEGOCIO[chave]} = $${valores.length}`);
    if (chave === 'estagio') {
      sets.push(`fechado_em = case when $${valores.length}::text
                   in ('fechado', 'perdido', 'suspenso') then now() else null end`);
    }
  }
  if (sets.length) await cx.query(`update negocio set ${sets.join(', ')} where id = $1`, valores);
}

export const registrarHistorico = (cx, negocioId, { campo, de, para, origem, observacao }) =>
  cx.query(`
    insert into negocio_historico (tenant_id, negocio_id, campo, de, para, origem, observacao, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, app.usuario_atual())`,
  [negocioId, campo, de == null ? null : String(de), para == null ? null : String(para),
    origem ?? 'manual', observacao ?? null]);

export async function historico(cx, negocioId) {
  const { rows } = await cx.query(`
    select h.campo, h.de, h.para, h.origem, h.observacao, h.em, u.nome as por
      from negocio_historico h left join usuario u on u.id = h.por_usuario
     where h.negocio_id = $1 order by h.em, h.id`, [negocioId]);
  return rows;
}

export async function temSaldo(cx, negocioId) {
  const { rows } = await cx.query('select 1 from negocio where saldo_de = $1', [negocioId]);
  return rows.length > 0;
}

/* ----------------------------------------------------------- movimentações */

const MOV = `
  select m.*, p.nome as produtor, c.nome as canal, n.codigo as negocio_codigo,
         (select json_agg(json_build_object('usuarioId', mv.usuario_id, 'nome', u.nome, 'participacao', mv.participacao))
            from movimentacao_vendedor mv join usuario u on u.id = mv.usuario_id
           where mv.movimentacao_id = m.id) as vendedores
    from movimentacao m
    join produtor p on p.id = m.produtor_id
    left join parceiro c on c.id = m.canal_id
    left join negocio n on n.id = m.negocio_id`;

export async function lancar(cx, m) {
  const { rows } = await cx.query(`
    insert into movimentacao (tenant_id, codigo, cliente_id, tipo, motivo_bonif, produtor_id,
                              negocio_id, safra, cultivar, sacas, canal_id, preco_sc,
                              vencimento, data, observacao, substitui_id, por_usuario,
                              origem_volume, vendedor_revenda_id, lancamento_id)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
            coalesce($13::date, current_date), $14, $15, app.usuario_atual(),
            coalesce($16, 'nova'), $17, $18)
    on conflict (tenant_id, cliente_id) do nothing
    returning id`,
  [m.codigo, m.clienteId, m.tipo, m.motivoBonif, m.produtorId, m.negocioId, m.safra,
    m.cultivar, m.sacas, m.canalId, m.precoSc, m.vencimento, m.data, m.observacao,
    m.substituiId ?? null, m.origemVolume ?? null, m.vendedorRevendaId ?? null, m.lancamentoId ?? null]);
  return rows[0]?.id ?? null;
}

export async function porClienteId(cx, clienteId) {
  const { rows } = await cx.query(`${MOV} where m.cliente_id = $1`, [clienteId]);
  return rows[0] ?? null;
}

export async function movimentacao(cx, id) {
  const { rows } = await cx.query(`${MOV} where m.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listarMovimentacoes(cx, { safra, produtorId, negocioId, canceladas } = {}) {
  const { rows } = await cx.query(`${MOV}
     where ($1::text is null or m.safra = $1)
       and ($2::uuid is null or m.produtor_id = $2)
       and ($3::uuid is null or m.negocio_id = $3)
       and ($4::boolean or m.cancelada_em is null)
     order by m.data desc, m.criado_em desc`,
  [safra ?? null, produtorId ?? null, negocioId ?? null, canceladas ?? false]);
  return rows;
}

/** Mesmo produtor, híbrido, sacas e tipo, a até 3 dias. */
export async function duplicadas(cx, m) {
  const { rows } = await cx.query(`${MOV}
     where m.produtor_id = $1 and upper(m.cultivar) = upper($2) and m.sacas = $3
       and m.tipo = $4 and m.cancelada_em is null
       and abs(m.data - coalesce($5::date, current_date)) <= 3`,
  [m.produtorId, m.cultivar, m.sacas, m.tipo, m.data ?? null]);
  return rows;
}

export const cancelar = (cx, id, motivo) =>
  cx.query(`update movimentacao set cancelada_em = now(), motivo_cancelamento = $2
             where id = $1 and cancelada_em is null`, [id, motivo]);

export const vincular = (cx, id, negocioId) =>
  cx.query('update movimentacao set negocio_id = $2 where id = $1', [id, negocioId]);

/* ------------------------------------------------------ Gestão de carteira */

export async function carteira(cx, safra) {
  const { rows } = await cx.query('select * from app.carteira_comercial($1)', [safra]);
  return rows;
}

/* ---------------------------------------------------------- Ajustes de CRM */

export async function descartados(cx) {
  const { rows } = await cx.query('select regra, chave from ajuste_descartado');
  return new Set(rows.map((r) => `${r.regra}:${r.chave}`));
}

export const descartar = (cx, regra, chave, motivo) =>
  cx.query(`
    insert into ajuste_descartado (tenant_id, regra, chave, motivo, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, app.usuario_atual())
    on conflict (tenant_id, regra, chave) do nothing`, [regra, chave, motivo ?? null]);

/** Venda lançada fora de negócio, com negócio aberto compatível do mesmo cliente. */
export async function ajusteVendaSemNegocio(cx, safra) {
  const { rows } = await cx.query(`
    select m.id as mov_id, m.codigo as mov_codigo, m.sacas, m.cultivar, p.nome as produtor,
           n.id as negocio_id, n.codigo as negocio_codigo
      from movimentacao m
      join produtor p on p.id = m.produtor_id
      join negocio n on n.produtor_id = m.produtor_id and n.safra = m.safra
                    and (n.cultivar is null or upper(n.cultivar) = upper(m.cultivar))
      join estagio_negocio e on e.codigo = n.estagio and e.aberto
     where m.safra = $1 and m.negocio_id is null and m.cancelada_em is null
       and m.tipo in ('venda', 'gd', 'bonificacao')
     order by m.data`, [safra]);
  return rows;
}

/** Fechado sem venda ativa — inclusive quando a venda foi cancelada depois. */
export async function ajusteFechadoSemVenda(cx, safra) {
  const { rows } = await cx.query(`
    select n.id as negocio_id, n.codigo as negocio_codigo, p.nome as produtor, n.cultivar,
           exists (select 1 from movimentacao m where m.negocio_id = n.id) as teve_venda
      from negocio n join produtor p on p.id = n.produtor_id
     where n.safra = $1 and n.estagio = 'fechado'
       and not exists (select 1 from movimentacao m
                        where m.negocio_id = n.id and m.cancelada_em is null)`, [safra]);
  return rows;
}

/** Fechado com venda menor que o volume, e sem saldo aberto. */
export async function ajusteVendaMenor(cx, safra) {
  const { rows } = await cx.query(`
    select * from (${NEGOCIO}) x
     where x.safra = $1 and x.estagio = 'fechado'
       and x.vinculado_sc > 0 and x.volume > x.vinculado_sc
       and not exists (select 1 from negocio s where s.saldo_de = x.id)`, [safra]);
  return rows;
}

/** Pares de movimentação iguais a até 3 dias. */
export async function ajusteDuplicadas(cx, safra) {
  const { rows } = await cx.query(`
    select a.id as a_id, a.codigo as a_codigo, b.id as b_id, b.codigo as b_codigo,
           a.sacas, a.cultivar, a.tipo, p.nome as produtor
      from movimentacao a
      join movimentacao b on b.produtor_id = a.produtor_id and b.tipo = a.tipo
                         and upper(b.cultivar) = upper(a.cultivar) and b.sacas = a.sacas
                         and b.id > a.id and abs(b.data - a.data) <= 3
                         and b.cancelada_em is null
      join produtor p on p.id = a.produtor_id
     where a.safra = $1 and a.cancelada_em is null`, [safra]);
  return rows;
}

/** Pedido lançado no híbrido, e o negócio desse híbrido ainda aberto. */
export async function ajustePedidoComNegocioAberto(cx, safra) {
  const { rows } = await cx.query(`
    select distinct n.id as negocio_id, n.codigo as negocio_codigo, p.nome as produtor,
           n.cultivar, pe.numero as pedido
      from negocio n
      join estagio_negocio e on e.codigo = n.estagio and e.aberto
      join produtor p on p.id = n.produtor_id
      join pedido pe on pe.produtor_id = n.produtor_id and pe.safra = n.safra
                    and pe.situacao <> 'cancelado'
      join pedido_item i on i.pedido_id = pe.id and upper(i.cultivar) = upper(n.cultivar)
     where n.safra = $1`, [safra]);
  return rows;
}

/** Faturado pela companhia e o negócio do cliente + híbrido segue aberto. */
export async function ajusteFaturadoComNegocioAberto(cx, safra) {
  const { rows } = await cx.query(`
    select n.id as negocio_id, n.codigo as negocio_codigo, p.nome as produtor, n.cultivar,
           sum(i.faturado_sc) as faturado, min(pc.numero_sap) as numero_sap
      from negocio n
      join estagio_negocio e on e.codigo = n.estagio and e.aberto
      join produtor p on p.id = n.produtor_id
      join pedido_cia pc on pc.produtor_id = n.produtor_id and pc.safra = n.safra
      join pedido_cia_item i on i.pedido_cia_id = pc.id and upper(coalesce(i.hibrido, i.material)) = upper(n.cultivar)
     where n.safra = $1 and i.faturado_sc > 0
     group by n.id, n.codigo, p.nome, n.cultivar`, [safra]);
  return rows;
}

/** Crédito aprovado/liberado e nenhum pedido (oficial, da empresa ou lançado) na safra. */
export async function ajusteCreditoSemPedido(cx, safra) {
  const { rows } = await cx.query(`
    select c.id as credito_id, c.produtor_id, p.nome as produtor, c.etapa
      from credito c join produtor p on p.id = c.produtor_id
     where c.safra = $1 and c.etapa in ('aprovado', 'liberado')
       and not exists (select 1 from pedido_cia pc where pc.produtor_id = c.produtor_id and pc.safra = $1)
       and not exists (select 1 from pedido pe where pe.produtor_id = c.produtor_id and pe.safra = $1 and pe.situacao <> 'cancelado')
       and not exists (select 1 from pedido_manual pm where pm.produtor_id = c.produtor_id and pm.safra = $1 and pm.status <> 'cancelado')`, [safra]);
  return rows;
}

/** Pedido oficial que veio sem cliente reconhecido. */
export async function ajustePedidoOficialSemCliente(cx, safra) {
  const { rows } = await cx.query(`
    select pc.id, pc.numero_sap, pc.comprador, c.nome as canal,
           (select coalesce(sum(i.sacas), 0) from pedido_cia_item i where i.pedido_cia_id = pc.id) as sacas
      from pedido_cia pc left join parceiro c on c.id = pc.canal_id
     where pc.safra = $1 and pc.produtor_id is null and coalesce(pc.status, '') <> 'cancelado'`, [safra]);
  return rows;
}

/* ------------------------------------------------------- regras da safra */

export async function regras(cx, safra) {
  const { rows } = await cx.query(`
    select p.chave, p.descricao, p.valor as padrao, app.regra($1, p.chave) as valor,
           (select json_agg(json_build_object('valor', r.valor, 'em', r.vigente_desde,
                    'motivo', r.motivo, 'por', u.nome) order by r.vigente_desde desc)
              from regra_safra r left join usuario u on u.id = r.criado_por
             where r.safra = $1 and r.chave = p.chave) as historico
      from regra_padrao p order by p.chave`, [safra]);
  return rows;
}

export async function existeRegra(cx, chave) {
  const { rows } = await cx.query('select valor from regra_padrao where chave = $1', [chave]);
  return rows[0] ?? null;
}

export async function gravarRegra(cx, r) {
  await cx.query(`
    insert into regra_safra (tenant_id, safra, chave, valor, criado_por, motivo)
    values (app.tenant_atual(), $1, $2, $3, app.usuario_atual(), $4)`,
  [r.safra, r.chave, JSON.stringify(r.valor), r.motivo]);
}

export async function regra(cx, safra, chave) {
  const { rows } = await cx.query('select app.regra($1, $2) as v', [safra, chave]);
  return rows[0]?.v ?? null;
}

/* ------------------------------------------- vendedores de revenda e canais */

export async function vendedores(cx, parceiroId) {
  const { rows } = await cx.query(`
    select v.*, p.nome as canal from vendedor_revenda v join parceiro p on p.id = v.parceiro_id
     where ($1::uuid is null or v.parceiro_id = $1) order by p.nome, v.nome`, [parceiroId ?? null]);
  return rows;
}

export async function criarVendedor(cx, v) {
  const { rows } = await cx.query(`
    insert into vendedor_revenda (tenant_id, parceiro_id, nome, telefone)
    values (app.tenant_atual(), $1, $2, $3) returning *`, [v.parceiroId, v.nome, v.telefone]);
  return rows[0];
}

// Canal → cliente → produto. Vendido e bonificado do livro; pedido e faturado
// do pedido do tenant (o oficial entra na etapa 3 e passa a prevalecer).
export async function resumoCanais(cx, safra) {
  const { rows } = await cx.query(`
    with mov as (
      select m.canal_id, m.produtor_id, upper(m.cultivar) as cultivar,
             sum(m.sacas) filter (where m.tipo in ('venda', 'gd')) as vendido,
             sum(m.sacas) filter (where m.tipo = 'bonificacao') as bonificado,
             sum(m.sacas) filter (where m.tipo = 'sellout') as sellout
        from movimentacao m where m.safra = $1 and m.cancelada_em is null
       group by 1, 2, 3)
    select p.id as canal_id, p.nome as canal, p.generico, m.produtor_id, pr.nome as produtor, m.cultivar,
           coalesce(m.vendido, 0) as vendido, coalesce(m.bonificado, 0) as bonificado, coalesce(m.sellout, 0) as sellout
      from parceiro p
      left join mov m on m.canal_id = p.id
      left join produtor pr on pr.id = m.produtor_id
     where p.tipo = 'canal' and p.arquivado_em is null
     order by p.nome, pr.nome, m.cultivar`, [safra]);
  return rows;
}

// Vendedor de cada cliente: o da ficha. Ranking pelo que os clientes dele compraram.
export async function rankingVendedores(cx, safra) {
  const { rows } = await cx.query(`
    select v.id, v.nome, p.nome as canal, count(distinct cp.produtor_id)::int as clientes,
           coalesce(sum(m.sacas) filter (where m.tipo in ('venda', 'gd')), 0) as vendido
      from vendedor_revenda v
      join parceiro p on p.id = v.parceiro_id
      left join cliente_perfil cp on cp.vendedor_revenda_id = v.id
      left join movimentacao m on m.produtor_id = cp.produtor_id and m.safra = $1 and m.cancelada_em is null
     where v.ativo
     group by v.id, v.nome, p.nome
     order by vendido desc, v.nome`, [safra]);
  return rows;
}

export async function clientesSemVendedor(cx, safra) {
  const { rows } = await cx.query(`
    select distinct pr.id, pr.nome from movimentacao m
      join produtor pr on pr.id = m.produtor_id
      left join cliente_perfil cp on cp.produtor_id = m.produtor_id
      left join parceiro c on c.id = m.canal_id
     where m.safra = $1 and m.cancelada_em is null and cp.vendedor_revenda_id is null
       and c.id is not null and not c.generico
     order by pr.nome`, [safra]);
  return rows;
}

// Posição por produto (híbrido): vendido, bonificado, pedido, faturado.
export async function posicaoProdutos(cx, safra) {
  const { rows } = await cx.query(`
    select c.cultivar, sum(c.vendido) as vendido, sum(c.bonificado) as bonificado, sum(c.total) as total,
           sum(c.pedido) as pedido, sum(c.faturado) as faturado, sum(c.sem_pedido) as sem_pedido,
           (select json_agg(json_build_object('id', p.id, 'nome', p.nome, 'tsi', p.tsi, 'embalagem', p.embalagem, 'codigoSap', p.codigo_sap))
              from produto p where upper(p.hibrido) = c.cultivar) as produtos
      from app.carteira_comercial($1) c group by c.cultivar order by sum(c.total) desc`, [safra]);
  return rows;
}

/** Fechado sem venda própria, e a venda do cliente está em outro negócio. */
export async function ajusteFechadoVendaEmOutroNegocio(cx, safra) {
  const { rows } = await cx.query(`
    select n.id as negocio_id, n.codigo as negocio_codigo, p.nome as produtor,
           m.id as mov_id, m.codigo as mov_codigo, m.sacas, m.cultivar, o.codigo as outro_codigo
      from negocio n
      join produtor p on p.id = n.produtor_id
      join movimentacao m on m.produtor_id = n.produtor_id and m.safra = n.safra and m.cancelada_em is null
                         and m.tipo in ('venda', 'gd', 'bonificacao')
                         and (n.cultivar is null or upper(m.cultivar) = upper(n.cultivar))
      join negocio o on o.id = m.negocio_id and o.id <> n.id
     where n.safra = $1 and n.estagio = 'fechado'
       and not (m.id = any(n.nao_relacionar))
       and not exists (select 1 from movimentacao x where x.negocio_id = n.id and x.cancelada_em is null)`, [safra]);
  return rows;
}

/** Fechado sem venda, e há venda sem negócio em outro nome: mesmo canal, híbrido e volume. */
export async function ajusteFechadoVendaOutroNome(cx, safra, tolerancia) {
  const { rows } = await cx.query(`
    select n.id as negocio_id, n.codigo as negocio_codigo, p.nome as produtor, c.generico,
           m.id as mov_id, m.codigo as mov_codigo, m.sacas, m.cultivar, q.nome as outro_produtor
      from (${NEGOCIO}) n
      join produtor p on p.id = n.produtor_id
      join movimentacao m on m.safra = n.safra and m.produtor_id <> n.produtor_id and m.negocio_id is null
                         and m.cancelada_em is null and m.canal_id = n.canal_id
                         and m.tipo in ('venda', 'gd', 'bonificacao')
                         and upper(m.cultivar) = upper(n.cultivar)
                         and abs(n.volume - m.sacas) <= m.sacas * $2
                         and m.criado_em >= n.criado_em
      join produtor q on q.id = m.produtor_id
      left join parceiro c on c.id = n.canal_id
     where n.safra = $1 and n.estagio = 'fechado'
       and not (m.id = any(n.nao_relacionar))
       and not exists (select 1 from movimentacao x where x.negocio_id = n.id and x.cancelada_em is null)`, [safra, tolerancia]);
  return rows;
}
