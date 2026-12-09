-- 041 · Núcleo comercial (protótipo do modelo do CRM de franquia)
--
-- Três peças, e a ordem entre elas é a regra:
--
--   parceiro      → canais, assessorias e pools com nome (3 Tentos, C-Vale…).
--                   Cadastro do tenant, não tenant: o canal não usa o sistema.
--   negocio       → a oportunidade do CRM. Várias por produtor e safra (uma por
--                   híbrido, mais o saldo), com probabilidade por estágio.
--   movimentacao  → o livro do volume. Venda, GD vendido, bonificação (RNC é
--                   bonificação com motivo) e sell-out. Só se acrescenta: errar
--                   vira cancelamento com motivo, nunca linha reescrita.
--
-- O `oportunidade` da 021 fica como está — uma por produtor e safra, o funil de
-- prospecção. O negócio é a camada de baixo, a que encontra o volume.

-- ---------------------------------------------------------------------------
-- Numeração legível por tenant: NEG-2026-0001, MOV-0001.
-- O uuid continua sendo a chave; o código é o que a pessoa fala ao telefone.
-- ---------------------------------------------------------------------------
create table contador (
  tenant_id uuid not null references tenant(id) on delete cascade,
  serie     text not null,
  ultimo    integer not null default 0,
  primary key (tenant_id, serie)
);
select app.aplicar_isolamento('contador');

create or replace function app.proximo_numero(p_serie text) returns integer
  language sql
  as $$
    insert into contador (tenant_id, serie, ultimo)
    values (app.tenant_atual(), p_serie, 1)
    on conflict (tenant_id, serie) do update set ultimo = contador.ultimo + 1
    returning ultimo
  $$;

-- ---------------------------------------------------------------------------
-- Parceiros.
-- ---------------------------------------------------------------------------
create table parceiro (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id) on delete cascade,
  tipo      text not null check (tipo in ('canal', 'assessoria', 'pool')),
  nome      text not null,
  -- Venda direta é um canal como os outros, mas genérico: o cruzamento por
  -- canal + volume não basta nele, e a regra precisa saber disso.
  generico  boolean not null default false,
  arquivado_em timestamptz,
  criado_em timestamptz not null default now(),
  unique (tenant_id, tipo, nome)
);
select app.aplicar_isolamento('parceiro');

-- ---------------------------------------------------------------------------
-- Estágios do negócio. Probabilidade é dado, não código: muda de uma safra
-- para outra sem deploy.
-- ---------------------------------------------------------------------------
create table estagio_negocio (
  codigo        text primary key,
  ordem         smallint not null unique,
  nome          text not null,
  probabilidade smallint not null check (probabilidade between 0 and 100),
  aberto        boolean not null
);
insert into estagio_negocio values
  ('nao_prospectado',   1, 'Não prospectado',           0,   true),
  ('planejado',         2, 'Planejado',                 5,   true),
  ('prospeccao',        3, 'Em prospecção',             5,   true),
  ('identificada',      4, 'Oportunidade identificada', 10,  true),
  ('relacionamento',    5, 'Em relacionamento',         15,  true),
  ('geracao_demanda',   6, 'Em geração de demanda',     20,  true),
  ('negociacao',        7, 'Em negociação',             30,  true),
  ('proposta',          8, 'Proposta apresentada',      45,  true),
  ('aguardando',        9, 'Aguardando decisão',        60,  true),
  ('fechamento',       10, 'Fechamento provável',       80,  true),
  ('fechado',          11, 'Fechado',                   100, false),
  ('perdido',          12, 'Perdido',                   0,   false),
  ('suspenso',         13, 'Suspenso',                  0,   false);
-- Tabela de referência, igual para todos: leitura sem tenant.
grant select on estagio_negocio to public;

create table negocio (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenant(id) on delete cascade,
  codigo         text not null,
  produtor_id    uuid not null references produtor(id) on delete cascade,
  safra          text not null,
  cultivar       text,
  canal_id       uuid references parceiro(id) on delete set null,
  estagio        text not null default 'identificada' references estagio_negocio(codigo),
  -- Nula = a do estágio. Informada manda, como o potencial do funil.
  probabilidade  smallint check (probabilidade between 0 and 100),
  vol_potencial  numeric(12,2) check (vol_potencial is null or vol_potencial >= 0),
  vol_provavel   numeric(12,2) check (vol_provavel is null or vol_provavel >= 0),
  fechar_ate     date,
  motivo         text,
  -- O saldo nasce de uma venda menor que o negócio, e aponta de onde veio.
  saldo_de       uuid references negocio(id) on delete set null,
  responsavel_id uuid references usuario(id) on delete set null,
  fechado_em     timestamptz,
  criado_em      timestamptz not null default now(),
  unique (tenant_id, codigo),
  check (estagio not in ('perdido', 'suspenso') or motivo is not null)
);
create index on negocio (tenant_id, safra, estagio);
create index on negocio (produtor_id);
select app.aplicar_isolamento('negocio');

comment on table negocio is
  'Várias por produtor e safra: uma por híbrido, e o saldo quando a venda vem '
  'menor. Fechar exige venda vinculada — a regra mora no service.';

-- Toda mudança vira de/para, com a origem. Nada some.
create table negocio_historico (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  negocio_id  uuid not null references negocio(id) on delete cascade,
  campo       text not null,
  de          text,
  para        text,
  origem      text not null default 'manual',
  observacao  text,
  por_usuario uuid references usuario(id) on delete set null,
  em          timestamptz not null default now()
);
create index on negocio_historico (negocio_id, em);
select app.aplicar_isolamento('negocio_historico');

-- ---------------------------------------------------------------------------
-- O livro de movimentações.
-- ---------------------------------------------------------------------------
create table movimentacao (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  codigo        text not null,
  -- Gerada no aparelho, repetida em todo reenvio — o mesmo freio da visita.
  cliente_id    text,
  tipo          text not null check (tipo in ('venda', 'gd', 'bonificacao', 'sellout')),
  motivo_bonif  text check (motivo_bonif is null or tipo = 'bonificacao'),
  produtor_id   uuid not null references produtor(id) on delete cascade,
  negocio_id    uuid references negocio(id) on delete set null,
  safra         text not null,
  cultivar      text not null,
  sacas         numeric(12,2) not null check (sacas > 0),
  canal_id      uuid references parceiro(id) on delete set null,
  preco_sc      numeric(12,4) check (preco_sc is null or preco_sc >= 0),
  vencimento    date,
  data          date not null default current_date,
  observacao    text,
  -- Correção = cancelar esta e lançar outra que aponta para ela.
  substitui_id  uuid references movimentacao(id) on delete set null,
  cancelada_em  timestamptz,
  motivo_cancelamento text,
  por_usuario   uuid references usuario(id) on delete set null,
  criado_em     timestamptz not null default now(),
  unique (tenant_id, codigo),
  unique (tenant_id, cliente_id),
  check (cancelada_em is null or motivo_cancelamento is not null)
);
create index on movimentacao (tenant_id, safra, produtor_id, cultivar);
create index on movimentacao (negocio_id);
select app.aplicar_isolamento('movimentacao');

comment on column movimentacao.tipo is
  'venda e gd contam como vendido; bonificacao entra no total e não no vendido '
  '(RNC = bonificacao com motivo_bonif RNC); sellout é estoque do canal já '
  'vendido, e fica FORA do vendido e do total.';

-- Só se acrescenta. O banco recusa reescrever volume, cliente ou tipo, e
-- recusa apagar — a regra deixa de depender de quem escreve o service.
create or replace function app.movimentacao_imutavel() returns trigger
  language plpgsql
  as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'movimentação não se apaga: cancele com motivo';
  end if;
  if (new.tipo, new.motivo_bonif, new.produtor_id, new.safra, new.cultivar, new.sacas,
      new.canal_id, new.preco_sc, new.vencimento, new.data, new.codigo, new.tenant_id)
     is distinct from
     (old.tipo, old.motivo_bonif, old.produtor_id, old.safra, old.cultivar, old.sacas,
      old.canal_id, old.preco_sc, old.vencimento, old.data, old.codigo, old.tenant_id) then
    raise exception 'movimentação não se reescreve: cancele e lance outra';
  end if;
  if old.cancelada_em is not null and new.cancelada_em is null then
    raise exception 'cancelamento não se desfaz: lance de novo';
  end if;
  return new;
end $$;

create trigger movimentacao_imutavel
  before update or delete on movimentacao
  for each row execute function app.movimentacao_imutavel();

-- ---------------------------------------------------------------------------
-- Gestão de carteira: produtor × híbrido, na safra.
--
--   total     = vendido + bonificado          (sell-out fica fora)
--   vendido   = venda + gd
--   pedido    = itens de pedido não cancelado
--   faturado  = itens de pedido da etapa 4 em diante
--   sem_pedido= total − pedido, por híbrido   (um a mais num não abate outro)
--   a_faturar = pedido − faturado
--
-- `security invoker` (o padrão): a política de quem chama decide as linhas.
-- O pedido aqui é o do próprio tenant; o pedido oficial da companhia entra
-- numa etapa seguinte e passa a prevalecer quando chegar.
-- ---------------------------------------------------------------------------
create or replace function app.carteira_comercial(p_safra text)
  returns table (
    produtor_id uuid, produtor text, cultivar text,
    vendido numeric, bonificado numeric, total numeric,
    pedido numeric, faturado numeric, sem_pedido numeric, a_faturar numeric,
    sellout numeric, gd_automatica boolean
  )
  language sql stable
  as $$
    with mov as (
      select m.produtor_id, upper(m.cultivar) as cultivar,
             sum(m.sacas) filter (where m.tipo in ('venda', 'gd'))   as vendido,
             sum(m.sacas) filter (where m.tipo = 'bonificacao')       as bonificado,
             sum(m.sacas) filter (where m.tipo = 'sellout')           as sellout,
             -- GD automática: venda + GD + bonificação sem RNC, até 100 sc
             -- por produtor + safra + híbrido. Visão, não lançamento.
             sum(m.sacas) filter (where m.tipo in ('venda', 'gd', 'bonificacao')
                                    and coalesce(m.motivo_bonif, '') <> 'RNC') as base_gd
        from movimentacao m
       where m.safra = p_safra and m.cancelada_em is null
       group by 1, 2
    ),
    ped as (
      select pe.produtor_id, upper(i.cultivar) as cultivar,
             sum(i.quantidade)                              as pedido,
             sum(i.quantidade) filter (where pe.etapa >= 4) as faturado
        from pedido pe
        join pedido_item i on i.pedido_id = pe.id
       where pe.safra = p_safra and pe.situacao <> 'cancelado'
       group by 1, 2
    ),
    junto as (
      select coalesce(m.produtor_id, p.produtor_id) as produtor_id,
             coalesce(m.cultivar, p.cultivar)       as cultivar,
             coalesce(m.vendido, 0)    as vendido,
             coalesce(m.bonificado, 0) as bonificado,
             coalesce(m.sellout, 0)    as sellout,
             coalesce(p.pedido, 0)     as pedido,
             coalesce(p.faturado, 0)   as faturado,
             m.base_gd
        from mov m
        full join ped p on p.produtor_id = m.produtor_id and p.cultivar = m.cultivar
    )
    select j.produtor_id, pr.nome, j.cultivar,
           j.vendido, j.bonificado, j.vendido + j.bonificado,
           j.pedido, j.faturado,
           greatest(j.vendido + j.bonificado - j.pedido, 0),
           greatest(j.pedido - j.faturado, 0),
           j.sellout,
           coalesce(j.base_gd > 0 and j.base_gd <= 100, false)
      from junto j
      join produtor pr on pr.id = j.produtor_id
     -- Só quem tem venda: a carteira não é a lista de clientes.
     where j.vendido + j.bonificado + j.pedido > 0
     order by pr.nome, j.cultivar
  $$;

-- ---------------------------------------------------------------------------
-- Ajustes de CRM descartados ("não é a mesma"). Sem isto a lista cobraria a
-- mesma dúvida para sempre; com isto a resposta fica registrada, com motivo.
-- ---------------------------------------------------------------------------
create table ajuste_descartado (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  regra       text not null,
  chave       text not null,
  motivo      text,
  por_usuario uuid references usuario(id) on delete set null,
  em          timestamptz not null default now(),
  unique (tenant_id, regra, chave)
);
select app.aplicar_isolamento('ajuste_descartado');
