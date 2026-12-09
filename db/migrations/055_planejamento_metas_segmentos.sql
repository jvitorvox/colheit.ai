-- 055 · Planejamento comercial: portfólio em segmentos, planejamento de safra
-- com versões e metas em cascata (geral → canal/revenda → vendedor da revenda
-- e da franquia), acompanhadas do potencial ao faturado.
--
-- Canal e revenda são o mesmo cadastro aqui (parceiro tipo canal); o vendedor
-- da revenda é o vendedor_revenda daquele canal; o vendedor da franquia é o
-- usuário.

create table segmento (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  safra       text not null,
  nome        text not null,
  cultivares  text[] not null default '{}',
  preco_sc    numeric(10,2) check (preco_sc >= 0),   -- referência para o pipeline em R$; vazio = sem valor
  ordem       smallint not null default 0,
  ativo       boolean not null default true,
  unique (tenant_id, safra, nome)
);
select app.aplicar_isolamento('segmento');

create table planejamento (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  safra       text not null,
  versao      integer not null,
  nome        text not null,
  status      text not null default 'rascunho' check (status in ('rascunho', 'vigente', 'arquivado')),
  nota        text,
  criado_por  uuid references usuario(id) on delete set null,
  criado_em   timestamptz not null default now(),
  vigente_em  timestamptz,
  unique (tenant_id, safra, versao)
);
create unique index planejamento_um_vigente on planejamento (tenant_id, safra) where status = 'vigente';
select app.aplicar_isolamento('planejamento');

create table meta_comercial (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references tenant(id) on delete cascade,
  planejamento_id     uuid not null references planejamento(id) on delete cascade,
  nivel               text not null check (nivel in ('geral', 'canal', 'vendedor_revenda', 'usuario')),
  pai_id              uuid references meta_comercial(id) on delete cascade,
  canal_id            uuid references parceiro(id) on delete cascade,
  vendedor_revenda_id uuid references vendedor_revenda(id) on delete cascade,
  usuario_id          uuid references usuario(id) on delete cascade,
  segmento_id         uuid references segmento(id) on delete set null,
  sacas               numeric(12,2) not null check (sacas > 0),
  check ((nivel = 'geral') = (pai_id is null)),
  check (nivel <> 'canal' or canal_id is not null),
  check (nivel <> 'vendedor_revenda' or vendedor_revenda_id is not null),
  check (nivel <> 'usuario' or usuario_id is not null)
);
create index on meta_comercial (planejamento_id);
select app.aplicar_isolamento('meta_comercial');
