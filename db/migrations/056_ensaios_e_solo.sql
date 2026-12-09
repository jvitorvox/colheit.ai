-- 056 · Agro Field dentro do caderno: ensaios (comparativos de híbrido) e
-- análises de solo com o laudo anexo.
--
-- O comparativo só é válido com tudo que o protocolo pede (produtor, talhão,
-- os dois híbridos, manejo, semeadura acompanhada e identificação física): o
-- que faltar fica listado, e comparativo incompleto não conta na meta.

create table ensaio (
  id                     uuid primary key default gen_random_uuid(),
  tenant_id              uuid not null references tenant(id) on delete cascade,
  produtor_id            uuid not null references produtor(id) on delete cascade,
  talhao_id              uuid references talhao(id) on delete set null,
  gd_area_id             uuid references gd_area(id) on delete set null,
  safra                  text not null,
  nome                   text not null,
  tipo                   text not null default 'comparativo' check (tipo in ('comparativo', 'faixa', 'parcela')),
  manejo                 text,
  plantio                date,
  semeadura_acompanhada  boolean not null default false,
  identificacao_fisica   boolean not null default false,
  status                 text not null default 'planejado' check (status in ('planejado', 'plantado', 'colhido', 'concluido', 'cancelado')),
  observacao             text,
  por_usuario            uuid references usuario(id) on delete set null,
  criado_em              timestamptz not null default now()
);
create index on ensaio (tenant_id, safra);
select app.aplicar_isolamento('ensaio');

create table ensaio_tratamento (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references tenant(id) on delete cascade,
  ensaio_id            uuid not null references ensaio(id) on delete cascade,
  cultivar             text not null check (cultivar = upper(cultivar)),
  marca                text,
  testemunha           boolean not null default false,
  area_ha              numeric(10,2) check (area_ha > 0),
  populacao            numeric(12,0) check (populacao > 0),
  produtividade_sc_ha  numeric(8,2) check (produtividade_sc_ha >= 0),
  umidade_pct          numeric(5,2) check (umidade_pct between 0 and 100),
  observacao           text
);
select app.aplicar_isolamento('ensaio_tratamento');

create table analise_solo (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenant(id) on delete cascade,
  produtor_id     uuid not null references produtor(id) on delete cascade,
  talhao_id       uuid references talhao(id) on delete set null,
  safra           text,
  data_coleta     date not null,
  laboratorio     text,
  profundidade    text not null default '0-20',
  ph_cacl2        numeric(4,2) check (ph_cacl2 between 0 and 14),
  mo_g_dm3        numeric(8,2) check (mo_g_dm3 >= 0),
  p_mg_dm3        numeric(8,2) check (p_mg_dm3 >= 0),
  k_cmolc_dm3     numeric(8,3) check (k_cmolc_dm3 >= 0),
  ca_cmolc_dm3    numeric(8,2) check (ca_cmolc_dm3 >= 0),
  mg_cmolc_dm3    numeric(8,2) check (mg_cmolc_dm3 >= 0),
  al_cmolc_dm3    numeric(8,2) check (al_cmolc_dm3 >= 0),
  ctc_cmolc_dm3   numeric(8,2) check (ctc_cmolc_dm3 >= 0),
  v_pct           numeric(5,2) check (v_pct between 0 and 100),
  argila_pct      numeric(5,2) check (argila_pct between 0 and 100),
  midia_id        uuid references midia(id) on delete set null,
  observacao      text,
  por_usuario     uuid references usuario(id) on delete set null,
  criado_em       timestamptz not null default now()
);
create index on analise_solo (tenant_id, produtor_id, data_coleta desc);
select app.aplicar_isolamento('analise_solo');
