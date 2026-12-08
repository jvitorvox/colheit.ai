-- 048 · Etapa 5 do CRM de franquia: estoque de canal (sell-in → sell-out) e
-- estoque próprio da franquia.
--
--   estoque_canal_entrada → o que o canal tem de semente já vendida a ele
--       (sell-in faturado). Entra à mão ou a partir do pedido oficial do canal.
--   estoque_canal_baixa → cada venda fechada no canal que sai desse estoque,
--       do mais antigo para o mais novo. A baixa aponta a movimentação: se ela
--       for cancelada, o volume volta ao estoque sem mais nada.
--   aquisicao, aquisicao_vinculo → a franquia comprando da companhia (conta
--       uma vez na contraprestação) e o que ela destina a produtores.
--
-- Sell-out (venda que saiu do estoque do canal) fica fora do vendido, do total
-- e da contraprestação: a Gestão de carteira passa a mostrá-lo na coluna própria.

create table estoque_canal_entrada (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  canal_id      uuid not null references parceiro(id) on delete cascade,
  safra         text not null,
  cultivar      text not null,
  sacas         numeric(12,2) not null check (sacas > 0),
  data          date not null default current_date,
  origem        text not null default 'manual' check (origem in ('manual', 'pedido_cia')),
  pedido_cia_id uuid references pedido_cia(id) on delete set null,
  observacao    text,
  cancelada_em  timestamptz,
  motivo_cancelamento text,
  por_usuario   uuid references usuario(id) on delete set null,
  criado_em     timestamptz not null default now(),
  check (cancelada_em is null or motivo_cancelamento is not null),
  check (cultivar = upper(cultivar))
);
create index on estoque_canal_entrada (tenant_id, canal_id, safra, cultivar);
create unique index on estoque_canal_entrada (tenant_id, pedido_cia_id, cultivar) where pedido_cia_id is not null and cancelada_em is null;
select app.aplicar_isolamento('estoque_canal_entrada');

create table estoque_canal_baixa (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenant(id) on delete cascade,
  entrada_id      uuid not null references estoque_canal_entrada(id) on delete cascade,
  movimentacao_id uuid not null references movimentacao(id) on delete cascade,
  sacas           numeric(12,2) not null check (sacas > 0),
  criado_em       timestamptz not null default now()
);
create index on estoque_canal_baixa (entrada_id);
create index on estoque_canal_baixa (movimentacao_id);
select app.aplicar_isolamento('estoque_canal_baixa');

create table aquisicao (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  safra         text not null,
  cultivar      text not null check (cultivar = upper(cultivar)),
  sacas         numeric(12,2) not null check (sacas > 0),
  faturado_sc   numeric(12,2) not null default 0 check (faturado_sc >= 0),
  etapa         text not null default 'prevista' check (etapa in ('prevista', 'pedido', 'faturado', 'recebido')),
  numero_sap    text,
  pedido_cia_id uuid references pedido_cia(id) on delete set null,
  preco_sc      numeric(12,4),
  data          date not null default current_date,
  observacao    text,
  cancelada_em  timestamptz,
  motivo_cancelamento text,
  por_usuario   uuid references usuario(id) on delete set null,
  criado_em     timestamptz not null default now(),
  check (cancelada_em is null or motivo_cancelamento is not null)
);
-- Mesmo número de pedido = mesma aquisição: não duplica.
create unique index on aquisicao (tenant_id, numero_sap, cultivar) where numero_sap is not null and cancelada_em is null;
select app.aplicar_isolamento('aquisicao');

create table aquisicao_vinculo (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenant(id) on delete cascade,
  aquisicao_id    uuid not null references aquisicao(id) on delete cascade,
  movimentacao_id uuid not null references movimentacao(id) on delete cascade,
  parcela         text not null check (parcela in ('efetivo', 'futuro')),
  sacas           numeric(12,2) not null check (sacas > 0),
  criado_em       timestamptz not null default now(),
  unique (aquisicao_id, movimentacao_id, parcela)
);
select app.aplicar_isolamento('aquisicao_vinculo');

-- ---------------------------------------------------------------------------
-- Gestão de carteira: venda que saiu do estoque do canal é sell-out.
-- ---------------------------------------------------------------------------
create or replace function app.carteira_comercial(p_safra text)
  returns table (
    produtor_id uuid, produtor text, cultivar text,
    vendido numeric, bonificado numeric, total numeric,
    pedido numeric, faturado numeric, sem_pedido numeric, a_faturar numeric,
    sellout numeric, gd_automatica boolean, fonte_pedido text
  )
  language sql stable
  as $$
    with corte as (select coalesce((app.regra(p_safra, 'gd_corte_sc'))::text::numeric, 100) as sc),
    mov as (
      select m.produtor_id, upper(m.cultivar) as cultivar,
             sum(m.sacas) filter (where m.tipo in ('venda', 'gd') and m.origem_volume <> 'estoque_canal') as vendido,
             sum(m.sacas) filter (where m.tipo = 'bonificacao')       as bonificado,
             sum(m.sacas) filter (where m.tipo = 'sellout'
                                    or (m.tipo in ('venda', 'gd') and m.origem_volume = 'estoque_canal')) as sellout,
             sum(m.sacas) filter (where m.tipo in ('venda', 'gd', 'bonificacao')
                                    and coalesce(m.motivo_bonif, '') <> 'RNC') as base_gd
        from movimentacao m
       where m.safra = p_safra and m.cancelada_em is null
       group by 1, 2
    ),
    oficial as (
      select pc.produtor_id, upper(coalesce(i.hibrido, i.material)) as cultivar,
             sum(i.sacas) as pedido, sum(i.faturado_sc) as faturado
        from pedido_cia pc join pedido_cia_item i on i.pedido_cia_id = pc.id
       where pc.safra = p_safra and pc.produtor_id is not null and coalesce(pc.status, '') <> 'cancelado'
       group by 1, 2
    ),
    manual as (
      select x.produtor_id, x.cultivar, sum(x.pedido) as pedido, sum(x.faturado) as faturado from (
        select pe.produtor_id, upper(i.cultivar) as cultivar, i.quantidade as pedido,
               case when pe.etapa >= 4 then i.quantidade else 0 end as faturado
          from pedido pe join pedido_item i on i.pedido_id = pe.id
         where pe.safra = p_safra and pe.situacao <> 'cancelado'
           and not exists (select 1 from pedido_cia pc where pc.pedido_id = pe.id)
        union all
        select pm.produtor_id, upper(pm.cultivar), pm.sacas, pm.faturado_sc
          from pedido_manual pm where pm.safra = p_safra and pm.status <> 'cancelado') x
       group by 1, 2
    ),
    ped as (
      select coalesce(o.produtor_id, ma.produtor_id) as produtor_id, coalesce(o.cultivar, ma.cultivar) as cultivar,
             coalesce(o.pedido, ma.pedido) as pedido, coalesce(o.faturado, ma.faturado) as faturado,
             case when o.produtor_id is not null then 'oficial' else 'manual' end as fonte
        from oficial o full join manual ma on ma.produtor_id = o.produtor_id and ma.cultivar = o.cultivar
    ),
    junto as (
      select coalesce(m.produtor_id, p.produtor_id) as produtor_id,
             coalesce(m.cultivar, p.cultivar)       as cultivar,
             coalesce(m.vendido, 0)    as vendido,
             coalesce(m.bonificado, 0) as bonificado,
             coalesce(m.sellout, 0)    as sellout,
             coalesce(p.pedido, 0)     as pedido,
             coalesce(p.faturado, 0)   as faturado,
             m.base_gd, p.fonte
        from mov m
        full join ped p on p.produtor_id = m.produtor_id and p.cultivar = m.cultivar
    )
    select j.produtor_id, pr.nome, j.cultivar,
           j.vendido, j.bonificado, j.vendido + j.bonificado,
           j.pedido, j.faturado,
           greatest(j.vendido + j.bonificado - j.pedido, 0),
           greatest(j.pedido - j.faturado, 0),
           j.sellout,
           coalesce(j.base_gd > 0 and j.base_gd <= (select sc from corte), false),
           j.fonte
      from junto j
      join produtor pr on pr.id = j.produtor_id
     where j.vendido + j.bonificado + j.pedido + j.sellout > 0
     order by pr.nome, j.cultivar
  $$;
