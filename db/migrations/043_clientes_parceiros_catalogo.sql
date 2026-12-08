-- 043 · Etapa 1 do CRM de franquia: cadastro completo.
--
--   cliente_perfil      → a camada comercial do produtor no tenant (prioridade,
--                         potencial, relacionamento, situação, canal, assessoria,
--                         pool, promotor, vendedor de revenda).
--   area_safra          → hectares por safra e ciclo. Copiar de uma safra para
--                         outra só manualmente, com motivo e registro.
--   produtor_apelido    → apelidos, que entram na busca.
--   cliente_concorrente → marcas na área do cliente, por safra.
--   vendedor_revenda    → vendedor do canal (3 Tentos, C-Vale…).
--   produto             → ganha híbrido, TSI e código SAP.
--
-- Busca sem acento sem depender de extensão: app.sem_acento é translate puro,
-- imutável, e serve de índice.

create or replace function app.sem_acento(t text) returns text
  language sql immutable parallel safe
  as $$
    select lower(translate(coalesce(t, ''),
      'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
      'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn'))
  $$;

create table vendedor_revenda (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  parceiro_id uuid not null references parceiro(id) on delete cascade,
  nome        text not null,
  telefone    text,
  ativo       boolean not null default true,
  criado_em   timestamptz not null default now(),
  unique (tenant_id, parceiro_id, nome)
);
select app.aplicar_isolamento('vendedor_revenda');

create table cliente_perfil (
  tenant_id        uuid not null references tenant(id) on delete cascade,
  produtor_id      uuid not null references produtor(id) on delete cascade,
  prioridade_fixa  text check (prioridade_fixa in ('P1', 'P2', 'P3', 'P4', 'P5')),
  potencial        text check (potencial in ('estrategico', 'alto', 'medio', 'baixo')),
  relacionamento   text check (relacionamento in ('forte', 'bom', 'desenvolvimento', 'baixo', 'sem_acesso')),
  situacao         text not null default 'prospect'
                     check (situacao in ('cliente', 'perdido', 'prospect', 'negociacao', 'futura', 'pos_venda', 'problema')),
  abertura         text,
  canal_id         uuid references parceiro(id) on delete set null,
  assessoria_id    uuid references parceiro(id) on delete set null,
  pool_id          uuid references parceiro(id) on delete set null,
  vendedor_revenda_id uuid references vendedor_revenda(id) on delete set null,
  promotor_id      uuid references usuario(id) on delete set null,
  observacao       text,
  -- Ficha editável mandada sem sinal: quem grava manda a versão que leu, e a
  -- mudança que chega atrasada vira conflito em vez de sobrescrever.
  versao           integer not null default 1,
  atualizado_em    timestamptz not null default now(),
  primary key (tenant_id, produtor_id)
);
select app.aplicar_isolamento('cliente_perfil');

create table area_safra (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenant(id) on delete cascade,
  produtor_id    uuid not null references produtor(id) on delete cascade,
  propriedade_id uuid references propriedade(id) on delete set null,
  safra          text not null,
  ciclo          text not null default 'safra' check (ciclo in ('safra', 'safrinha')),
  hectares       numeric(12,2) not null check (hectares >= 0),
  origem         text not null default 'informada' check (origem in ('informada', 'copiada', 'caderno', 'importacao')),
  copiada_de     text,
  motivo         text,
  por_usuario    uuid references usuario(id) on delete set null,
  criado_em      timestamptz not null default now(),
  check (origem <> 'copiada' or (copiada_de is not null and motivo is not null))
);
create unique index on area_safra (tenant_id, produtor_id, safra, ciclo, coalesce(propriedade_id, '00000000-0000-0000-0000-000000000000'));
select app.aplicar_isolamento('area_safra');

create table produtor_apelido (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  produtor_id uuid not null references produtor(id) on delete cascade,
  apelido     text not null,
  normalizado text generated always as (app.sem_acento(apelido)) stored,
  unique (tenant_id, produtor_id, normalizado)
);
select app.aplicar_isolamento('produtor_apelido');

create table cliente_concorrente (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  produtor_id   uuid not null references produtor(id) on delete cascade,
  safra         text not null,
  marca         text not null,
  participacao  numeric(5,2) check (participacao between 0 and 100),
  unique (tenant_id, produtor_id, safra, marca)
);
select app.aplicar_isolamento('cliente_concorrente');

alter table produto add column hibrido text;
alter table produto add column tsi text;
alter table produto add column codigo_sap text;

insert into regra_padrao values
  ('sc_por_ha', '1', 'Sacas de semente por hectare (potencial da área)')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Prioridade calculada, de P1 (mais urgente) a P5.
--
-- Pontos, somados:
--   sacas da safra (vendido + bonificado + negócios abertos ponderados)
--        ≥ 500 → 3 · ≥ 150 → 2 · > 0 → 1
--   área da safra ≥ 2.000 ha → 2 · ≥ 500 → 1
--   potencial estratégico 3 · alto 2 · médio 1
--   situação em negociação ou problema → 2; pós-venda → 1
--   negócio com data vencida → 2
--   sem visita há mais de 30 dias (com relacionamento) → 1
--   perdido → −2
-- ≥ 9 P1 · ≥ 6 P2 · ≥ 4 P3 · ≥ 2 P4 · senão P5.
-- A fixada manda; a calculada continua visível ao lado.
-- ---------------------------------------------------------------------------
create or replace function app.clientes_comerciais(p_safra text)
  returns table (
    produtor_id uuid, nome text, municipio text, apelidos text[],
    prioridade text, prioridade_calculada text, prioridade_fixa text, pontos integer,
    potencial text, relacionamento text, situacao text,
    canal_id uuid, canal text, assessoria_id uuid, assessoria text, pool_id uuid, pool text,
    vendedor_revenda_id uuid, vendedor_revenda text, promotor_id uuid, promotor text,
    area_ha numeric, vendido numeric, bonificado numeric, potencial_sc numeric, share numeric,
    negocios_abertos integer, ponderado numeric, vencidos integer,
    ultima_visita timestamptz, versao integer, observacao text, abertura text
  )
  language sql stable
  as $$
    with base as (
      select p.id, p.nome
        from produtor_vinculo pv
        join produtor p on p.id = pv.produtor_id and p.fundido_em is null
    ),
    mun as (
      select distinct on (pp.produtor_id) pp.produtor_id, pr.municipio
        from produtor_propriedade pp join propriedade pr on pr.id = pp.propriedade_id
       where pp.fim is null and pr.municipio is not null
       order by pp.produtor_id, pr.area_ha desc nulls last
    ),
    area as (
      select a.produtor_id, sum(a.hectares) as ha from area_safra a where a.safra = p_safra group by 1
    ),
    mov as (
      select m.produtor_id,
             sum(m.sacas) filter (where m.tipo in ('venda', 'gd')) as vendido,
             sum(m.sacas) filter (where m.tipo = 'bonificacao') as bonificado
        from movimentacao m where m.safra = p_safra and m.cancelada_em is null group by 1
    ),
    neg as (
      select n.produtor_id, count(*)::int as abertos,
             sum(coalesce(case when coalesce(n.vol_provavel, 0) > 0 then n.vol_provavel else n.vol_potencial end, 0)
                 * coalesce(n.probabilidade, e.probabilidade) / 100.0) as ponderado,
             count(*) filter (where n.fechar_ate < current_date)::int as vencidos
        from negocio n join estagio_negocio e on e.codigo = n.estagio
       where n.safra = p_safra and e.aberto group by 1
    ),
    vis as (select v.produtor_id, max(v.em) as em from visita v group by 1),
    conta as (
      select b.id, b.nome, cp.*,
             ar.ha, coalesce(mv.vendido, 0) as vendido, coalesce(mv.bonificado, 0) as bonificado,
             coalesce(ng.abertos, 0) as abertos, coalesce(ng.ponderado, 0) as ponderado,
             coalesce(ng.vencidos, 0) as vencidos, vs.em as ultima_visita, mu.municipio,
             (case when coalesce(mv.vendido, 0) + coalesce(mv.bonificado, 0) + coalesce(ng.ponderado, 0) >= 500 then 3
                   when coalesce(mv.vendido, 0) + coalesce(mv.bonificado, 0) + coalesce(ng.ponderado, 0) >= 150 then 2
                   when coalesce(mv.vendido, 0) + coalesce(mv.bonificado, 0) + coalesce(ng.ponderado, 0) > 0 then 1 else 0 end
              + case when ar.ha >= 2000 then 2 when ar.ha >= 500 then 1 else 0 end
              + case cp.potencial when 'estrategico' then 3 when 'alto' then 2 when 'medio' then 1 else 0 end
              + case when cp.situacao in ('negociacao', 'problema') then 2 when cp.situacao = 'pos_venda' then 1 else 0 end
              + case when coalesce(ng.vencidos, 0) > 0 then 2 else 0 end
              + case when cp.relacionamento is distinct from 'sem_acesso'
                      and (vs.em is null or vs.em < now() - interval '30 days') then 1 else 0 end
              - case when cp.situacao = 'perdido' then 2 else 0 end)::int as pontos
        from base b
        left join cliente_perfil cp on cp.produtor_id = b.id
        left join area ar on ar.produtor_id = b.id
        left join mov mv on mv.produtor_id = b.id
        left join neg ng on ng.produtor_id = b.id
        left join vis vs on vs.produtor_id = b.id
        left join mun mu on mu.produtor_id = b.id
    )
    select c.id, c.nome, c.municipio,
           (select array_agg(a.apelido order by a.apelido) from produtor_apelido a where a.produtor_id = c.id),
           coalesce(c.prioridade_fixa, pc.p), pc.p, c.prioridade_fixa, c.pontos,
           c.potencial, c.relacionamento, coalesce(c.situacao, 'prospect'),
           c.canal_id, ca.nome, c.assessoria_id, ass.nome, c.pool_id, po.nome,
           c.vendedor_revenda_id, vr.nome, c.promotor_id, u.nome,
           c.ha, c.vendido, c.bonificado,
           round(c.ha * (app.regra(p_safra, 'sc_por_ha'))::text::numeric, 2),
           -- Share da mesma safra. Sem área da safra: nulo ("não calculada").
           case when c.ha > 0 then round(c.vendido / (c.ha * (app.regra(p_safra, 'sc_por_ha'))::text::numeric) * 100, 1) end,
           c.abertos, round(c.ponderado, 2), c.vencidos, c.ultima_visita,
           coalesce(c.versao, 0), c.observacao, c.abertura
      from conta c
      cross join lateral (select case when c.pontos >= 9 then 'P1' when c.pontos >= 6 then 'P2'
                                      when c.pontos >= 4 then 'P3' when c.pontos >= 2 then 'P4' else 'P5' end as p) pc
      left join parceiro ca on ca.id = c.canal_id
      left join parceiro ass on ass.id = c.assessoria_id
      left join parceiro po on po.id = c.pool_id
      left join vendedor_revenda vr on vr.id = c.vendedor_revenda_id
      left join usuario u on u.id = c.promotor_id
     order by coalesce(c.prioridade_fixa, pc.p), c.nome
  $$;
