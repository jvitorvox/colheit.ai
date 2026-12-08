-- 049 · Etapa 6 do CRM de franquia: Geração de Demanda, pós-venda (RNC) e exportações.
--
--   gd_area (+ histórico, avaliação) → a área demonstrativa: onde, quanto, de
--       que híbrido, em que campanha e modalidade, e em que pé está no campo.
--   gd_decisao → a resposta da pessoa para o lançamento acima do corte:
--       "é GD" ou "não é GD" (reclassifica como venda comercial, fica no histórico).
--   gd_corte → corte por híbrido, quando o padrão da safra não serve.
--   rnc → não conformidade, contestação técnica e solução (bonificação RNC).
--   exportacao, rx_modelo → histórico das exportações e o modelo oficial do
--       Raio-X guardado como veio (cada download é uma cópia).
--
-- GD é uma visão dos lançamentos: nada aqui cria venda nem soma volume de novo.

create table gd_area (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenant(id) on delete cascade,
  produtor_id    uuid not null references produtor(id) on delete cascade,
  safra          text not null,
  cultivar       text not null check (cultivar = upper(cultivar)),
  propriedade_id uuid references propriedade(id) on delete set null,
  fazenda        text,
  talhao         text,
  ciclo          text not null default 'safra' check (ciclo in ('safra', 'safrinha')),
  volume_sc      numeric(12,2) check (volume_sc >= 0),
  area_ha        numeric(12,2) check (area_ha >= 0),
  canal_id       uuid references parceiro(id) on delete set null,
  campanha       text,
  modalidade     text not null default 'comercial' check (modalidade in ('comercial', 'subsidiada', 'bonificada')),
  concorrente    text,
  objetivo       text,
  status         text not null default 'planejada' check (status in (
                   'identificada', 'planejada', 'acesso_necessario', 'em_abordagem', 'em_negociacao', 'confirmada',
                   'pedido_lancado', 'entregue', 'plantada', 'em_acompanhamento', 'colhida', 'avaliada', 'concluida',
                   'cancelada', 'nao_aprovada', 'suspensa', 'nao_plantada', 'pendente_informacao')),
  plantio        date,
  natureza       text not null default 'planejamento' check (natureza in ('planejamento', 'realizado')),
  observacao     text,
  versao         integer not null default 1,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
create index on gd_area (tenant_id, safra, produtor_id);
select app.aplicar_isolamento('gd_area');

create table gd_area_historico (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  area_id     uuid not null references gd_area(id) on delete cascade,
  campo       text not null,
  de          text,
  para        text,
  por_usuario uuid references usuario(id) on delete set null,
  em          timestamptz not null default now()
);
select app.aplicar_isolamento('gd_area_historico');

create table gd_avaliacao (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  area_id       uuid not null references gd_area(id) on delete cascade,
  fase          text not null check (fase in ('emergencia', 'vegetativo', 'florescimento', 'enchimento', 'colheita')),
  data          date not null default current_date,
  nota          smallint check (nota between 1 and 5),
  produtividade_sc_ha numeric(8,2) check (produtividade_sc_ha >= 0),
  testemunha_sc_ha    numeric(8,2) check (testemunha_sc_ha >= 0),
  observacao    text,
  por_usuario   uuid references usuario(id) on delete set null,
  criado_em     timestamptz not null default now()
);
select app.aplicar_isolamento('gd_avaliacao');

create table gd_decisao (
  tenant_id   uuid not null references tenant(id) on delete cascade,
  produtor_id uuid not null references produtor(id) on delete cascade,
  safra       text not null,
  cultivar    text not null,
  decisao     text not null check (decisao in ('e_gd', 'nao_e_gd')),
  motivo      text,
  por_usuario uuid references usuario(id) on delete set null,
  em          timestamptz not null default now(),
  primary key (tenant_id, produtor_id, safra, cultivar)
);
select app.aplicar_isolamento('gd_decisao');

create table gd_corte (
  tenant_id uuid not null references tenant(id) on delete cascade,
  safra     text not null,
  cultivar  text not null,
  sacas     numeric(12,2) not null check (sacas >= 0),
  primary key (tenant_id, safra, cultivar)
);
select app.aplicar_isolamento('gd_corte');

create table rnc (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenant(id) on delete cascade,
  codigo          text not null,
  produtor_id     uuid not null references produtor(id) on delete cascade,
  safra           text not null,
  cultivar        text not null,
  lote            text,
  pedido          text,
  ocorrido        text not null,
  volume_sc       numeric(12,2) check (volume_sc >= 0),
  status          text not null default 'aberta' check (status in ('aberta', 'em_analise', 'contestada', 'resolvida', 'improcedente')),
  contestacao     text,
  solucao         text check (solucao in ('bonificacao', 'sem_solucao', 'outra')),
  solucao_detalhe text,
  movimentacao_id uuid references movimentacao(id) on delete set null,
  por_usuario     uuid references usuario(id) on delete set null,
  criado_em       timestamptz not null default now(),
  resolvida_em    timestamptz,
  unique (tenant_id, codigo)
);
select app.aplicar_isolamento('rnc');

create table exportacao (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  tipo        text not null,
  safra       text,
  arquivo     text not null,
  linhas      integer not null default 0,
  resumo      jsonb,
  por_usuario uuid references usuario(id) on delete set null,
  em          timestamptz not null default now()
);
create index on exportacao (tenant_id, em desc);
select app.aplicar_isolamento('exportacao');

create table rx_modelo (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  nome        text not null,
  conteudo    bytea not null,
  cfg         jsonb not null,
  ativo       boolean not null default true,
  por_usuario uuid references usuario(id) on delete set null,
  enviado_em  timestamptz not null default now()
);
create unique index on rx_modelo (tenant_id) where ativo;
select app.aplicar_isolamento('rx_modelo');
