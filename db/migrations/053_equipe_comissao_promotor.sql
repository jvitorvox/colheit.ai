-- 053 · Etapa 10 do CRM de franquia: equipe, custos, comissão, metas do
-- promotor e a permissão de ver valores em R$.
--
-- Salário e custo ficam em tabelas próprias e só o gestor chega nelas (a
-- trava está no serviço). Custo sem valor é orçamento incompleto, não zero.

alter table usuario add column ve_valores boolean not null default true;
comment on column usuario.ve_valores is 'false: a pessoa vê volumes e metas, nunca valores em R$ (promotor).';

create table colaborador (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  nome          text not null,
  cargo         text,
  centro_custo  text,
  usuario_id    uuid references usuario(id) on delete set null,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  unique (tenant_id, usuario_id)
);
select app.aplicar_isolamento('colaborador');

create table colaborador_custo (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenant(id) on delete cascade,
  colaborador_id  uuid not null references colaborador(id) on delete cascade,
  item            text not null,
  valor           numeric(14,2) check (valor >= 0),   -- vazio = a orçar
  recorrencia     text not null default 'mensal' check (recorrencia in ('mensal', 'anual', 'unica')),
  criado_em       timestamptz not null default now()
);
select app.aplicar_isolamento('colaborador_custo');

create table comissao_regra (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenant(id) on delete cascade,
  safra            text not null,
  colaborador_id   uuid references colaborador(id) on delete cascade,   -- vazio = todos
  valor_sc         numeric(10,2) not null check (valor_sc >= 0),
  produtos         text[],                                            -- vazio = todos
  vigencia_inicio  date,
  vigencia_fim     date,
  gatilho          text not null default 'faturamento' check (gatilho in ('faturamento', 'venda')),
  bonificacao_gera boolean not null default false,
  sellout          text not null default 'se_canal_nao_gerou' check (sellout in ('se_canal_nao_gerou', 'nao', 'sempre')),
  ativo            boolean not null default true,
  criado_em        timestamptz not null default now()
);
select app.aplicar_isolamento('comissao_regra');

create table meta (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  safra       text not null,
  usuario_id  uuid not null references usuario(id) on delete cascade,
  indicador   text not null,
  alvo        numeric(12,2) not null check (alvo > 0),
  peso        numeric(5,2) not null check (peso >= 0),
  unique (tenant_id, safra, usuario_id, indicador)
);
select app.aplicar_isolamento('meta');

-- Eventos, comparativos, emplacamentos, protocolo e feira: o que não sai
-- sozinho de outra tabela é lançado aqui, um a um, com data e descrição.
create table meta_lancamento (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  safra       text not null,
  usuario_id  uuid not null references usuario(id) on delete cascade,
  indicador   text not null,
  quantidade  numeric(10,2) not null default 1 check (quantidade > 0),
  data        date not null default current_date,
  descricao   text,
  completo    boolean not null default true,
  por_usuario uuid references usuario(id) on delete set null,
  criado_em   timestamptz not null default now()
);
select app.aplicar_isolamento('meta_lancamento');
