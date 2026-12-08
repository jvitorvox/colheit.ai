-- 046 · Etapa 3 do CRM de franquia: o oficial da companhia e a importação.
--
--   importacao, importacao_linha, importacao_efeito → prévia, conciliação,
--       aplicar e desfazer pela importação inteira.
--   pedido_cia, pedido_cia_item, pedido_cia_versao → o relatório oficial de
--       vendas, uma linha por pedido e uma por item. Reimportar atualiza pelo
--       número SAP; cada arquivo deixa a versão do que trouxe.
--   faturamento_linha → item × NF, com tipo de ordem (ZOR venda, ZFD
--       bonificação, ZORC outra modalidade), receita e data de faturamento.
--   credito, credito_historico → funil de seis etapas, com garantia.
--   nota_fiscal → NF anexada (XML lido direto; PDF/foto viram proposta).
--
-- O pedido oficial prevalece sobre o manual na Gestão de carteira: onde há
-- oficial para o cliente + híbrido, é ele que conta; onde não há, vale o
-- pedido lançado aqui e o pedido do próprio tenant.

create table importacao (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  tipo        text not null,
  safra       text,
  arquivo     text not null,
  tamanho     integer,
  estado      text not null default 'previa' check (estado in ('previa', 'aplicada', 'desfeita', 'descartada')),
  mapa        jsonb,
  resumo      jsonb,
  por_usuario uuid references usuario(id) on delete set null,
  criado_em   timestamptz not null default now(),
  aplicada_em timestamptz,
  desfeita_em timestamptz
);
create index on importacao (tenant_id, criado_em desc);
select app.aplicar_isolamento('importacao');

create table importacao_linha (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  importacao_id uuid not null references importacao(id) on delete cascade,
  numero        integer not null,
  chave         text,
  bruto         jsonb not null,
  dado          jsonb not null,
  produtor_id   uuid references produtor(id) on delete set null,
  canal_id      uuid references parceiro(id) on delete set null,
  acao          text not null check (acao in ('criar', 'atualizar', 'ignorar', 'conflito', 'sem_mudanca')),
  motivo        text,
  sugestoes     jsonb,
  unique (importacao_id, numero)
);
create index on importacao_linha (importacao_id, acao);
select app.aplicar_isolamento('importacao_linha');

create table importacao_efeito (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  importacao_id uuid not null references importacao(id) on delete cascade,
  tabela        text not null,
  registro_id   uuid not null,
  operacao      text not null check (operacao in ('insert', 'update')),
  antes         jsonb,
  ordem         serial
);
create index on importacao_efeito (importacao_id, ordem desc);
select app.aplicar_isolamento('importacao_efeito');

create table pedido_cia (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  numero_sap    text not null,
  ref_cliente   text,
  tipo_ordem    text,
  comprador     text,
  canal_id      uuid references parceiro(id) on delete set null,
  produtor_id   uuid references produtor(id) on delete set null,
  negocio_id    uuid references negocio(id) on delete set null,
  pedido_id     uuid references pedido(id) on delete set null,
  vinculo_origem text check (vinculo_origem in ('direto', 'canal', 'manual')),
  safra         text not null,
  status        text,
  data_pedido   date,
  importacao_id uuid references importacao(id) on delete set null,
  atualizado_em timestamptz not null default now(),
  criado_em     timestamptz not null default now(),
  unique (tenant_id, numero_sap)
);
create index on pedido_cia (tenant_id, safra, produtor_id);
select app.aplicar_isolamento('pedido_cia');

create table pedido_cia_item (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  pedido_cia_id uuid not null references pedido_cia(id) on delete cascade,
  material      text not null,
  hibrido       text,
  produto_id    uuid references produto(id) on delete set null,
  sacas         numeric(12,2) not null default 0,
  faturado_sc   numeric(12,2) not null default 0,
  receita       numeric(14,2),
  unique (pedido_cia_id, material)
);
select app.aplicar_isolamento('pedido_cia_item');

create table pedido_cia_versao (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  pedido_cia_id uuid not null references pedido_cia(id) on delete cascade,
  importacao_id uuid references importacao(id) on delete set null,
  dado          jsonb not null,
  em            timestamptz not null default now()
);
select app.aplicar_isolamento('pedido_cia_versao');

create table faturamento_linha (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenant(id) on delete cascade,
  pedido_cia_id    uuid not null references pedido_cia(id) on delete cascade,
  material         text not null,
  hibrido          text,
  nf               text not null default '',
  tipo_ordem       text,
  ref_cliente      text,
  sacas            numeric(12,2) not null default 0,
  receita          numeric(14,2),
  juros            numeric(14,2),
  preco_sc         numeric(12,4),
  status           text,
  data_faturamento date,
  importacao_id    uuid references importacao(id) on delete set null,
  unique (pedido_cia_id, material, nf)
);
create index on faturamento_linha (tenant_id, data_faturamento);
select app.aplicar_isolamento('faturamento_linha');

create table credito (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenant(id) on delete cascade,
  produtor_id  uuid not null references produtor(id) on delete cascade,
  safra        text not null,
  negocio_id   uuid references negocio(id) on delete set null,
  etapa        text not null default 'nao_solicitado'
                 check (etapa in ('nao_solicitado', 'documentacao', 'analise', 'garantia', 'aprovado', 'liberado', 'recusado')),
  garantia     text,
  limite       numeric(14,2),
  observacao   text,
  atualizado_em timestamptz not null default now(),
  unique (tenant_id, produtor_id, safra)
);
select app.aplicar_isolamento('credito');

create table credito_historico (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  credito_id  uuid not null references credito(id) on delete cascade,
  de          text,
  para        text not null,
  observacao  text,
  origem      text not null default 'manual',
  por_usuario uuid references usuario(id) on delete set null,
  em          timestamptz not null default now()
);
select app.aplicar_isolamento('credito_historico');

create table nota_fiscal (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenant(id) on delete cascade,
  chave          text check (chave is null or chave ~ '^[0-9]{44}$'),
  numero         text not null,
  serie          text,
  emitida_em     date,
  valor          numeric(14,2),
  emitente       text,
  destinatario   text,
  documento_dest text,
  produtor_id    uuid references produtor(id) on delete set null,
  negocio_id     uuid references negocio(id) on delete set null,
  pedido_cia_id  uuid references pedido_cia(id) on delete set null,
  itens          jsonb not null default '[]',
  origem         text not null check (origem in ('xml', 'leitura', 'manual')),
  midia_id       uuid references midia(id) on delete set null,
  criado_em      timestamptz not null default now(),
  unique (tenant_id, chave)
);
select app.aplicar_isolamento('nota_fiscal');

-- ---------------------------------------------------------------------------
-- Gestão de carteira com o oficial. Corte da GD vem da regra da safra.
-- ---------------------------------------------------------------------------
drop function app.carteira_comercial(text);
create function app.carteira_comercial(p_safra text)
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
             sum(m.sacas) filter (where m.tipo in ('venda', 'gd'))   as vendido,
             sum(m.sacas) filter (where m.tipo = 'bonificacao')       as bonificado,
             sum(m.sacas) filter (where m.tipo = 'sellout')           as sellout,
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
     where j.vendido + j.bonificado + j.pedido > 0
     order by pr.nome, j.cultivar
  $$;
