-- 047 · Etapa 4 do CRM de franquia: contraprestação por componente, caixa e despesas.
--
--   contra_componente → o motor da safra como dado: cada componente com o seu
--       %, quando é pago e o que ele exige. A primeira leitura da safra copia o
--       padrão da rede; a partir daí o gestor ajusta.
--   recebimento → o que entrou no caixa, ligado (quando dá) à NF/faturamento.
--   despesa → com categoria, centro de custo e recorrência; cancela com motivo.
--
-- Cada linha de venda usa o % que ela cumpre. Meta e devolução só viram
-- "confirmado" depois do fechamento da safra; antes disso são "a confirmar".

create table contra_componente (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  safra       text not null,
  codigo      text not null,
  nome        text not null,
  pct         numeric(5,2) not null check (pct >= 0 and pct <= 30),
  tipo        text not null check (tipo in ('base', 'janela', 'meta', 'devolucao', 'manual')),
  quando      text not null check (quando in ('fluxo', 'bonus', 'ciclo')),
  meta_pct    numeric(5,1),           -- para tipo meta: 100, 110, 120
  atingido    boolean,                -- para tipo manual: o gestor diz; vazio = a confirmar
  ordem       smallint not null default 0,
  ativo       boolean not null default true,
  unique (tenant_id, safra, codigo)
);
select app.aplicar_isolamento('contra_componente');

create table contra_componente_padrao (
  codigo   text primary key,
  nome     text not null,
  pct      numeric(5,2) not null,
  tipo     text not null,
  quando   text not null,
  meta_pct numeric(5,1),
  ordem    smallint not null
);
insert into contra_componente_padrao values
  ('base',        'Base contratual',                          7.5, 'base',      'fluxo', null, 1),
  ('janela',      'Faturamento dentro do ano (abr–dez)',      0.5, 'janela',    'fluxo', null, 2),
  ('meta100',     'Meta 100%',                                0.5, 'meta',      'bonus', 100,  3),
  ('meta110',     'Meta 110%',                                0.5, 'meta',      'bonus', 110,  4),
  ('meta120',     'Meta 120%',                                0.5, 'meta',      'bonus', 120,  5),
  ('devolucao',   'Devolução · distribuição',                 0.5, 'devolucao', 'ciclo', null, 6),
  ('plano_safra', 'Plano Safra / critério adicional',         0.5, 'manual',    'bonus', null, 7);
grant select on contra_componente_padrao to public;

insert into regra_padrao values
  ('meta_sc',                    'null', 'Meta da safra em sacas (vazio = não definida)'),
  ('safra_fechada',              'false', 'Safra fechada: metas e devolução passam a confirmado'),
  ('contra_pagamento_dia_util',  '5',    'Contraprestação paga no N-ésimo dia útil do mês seguinte à NF'),
  ('preco_referencia_sc',        'null', 'Preço de referência por saca, quando a venda não tem preço (vazio = sem estimativa)');

create table recebimento (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenant(id) on delete cascade,
  safra            text,
  data             date not null,
  valor            numeric(14,2) not null check (valor > 0),
  descricao        text not null,
  origem           text not null default 'contraprestacao' check (origem in ('contraprestacao', 'revenda', 'outro')),
  nf               text,                -- NF a que o recebimento se refere, quando houver
  cancelado_em     timestamptz,
  motivo_cancelamento text,
  por_usuario      uuid references usuario(id) on delete set null,
  criado_em        timestamptz not null default now(),
  check (cancelado_em is null or motivo_cancelamento is not null)
);
create index on recebimento (tenant_id, data);
select app.aplicar_isolamento('recebimento');

create table despesa (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenant(id) on delete cascade,
  data             date not null,
  descricao        text not null,
  categoria        text not null,
  centro_custo     text,
  valor            numeric(14,2) check (valor >= 0),   -- vazio = valor a confirmar, não zero
  recorrencia      text not null default 'nenhuma' check (recorrencia in ('nenhuma', 'mensal', 'anual')),
  recorrente_ate   date,
  pago             boolean not null default false,
  importacao_id    uuid references importacao(id) on delete set null,
  cancelada_em     timestamptz,
  motivo_cancelamento text,
  por_usuario      uuid references usuario(id) on delete set null,
  criado_em        timestamptz not null default now(),
  check (cancelada_em is null or motivo_cancelamento is not null),
  check (recorrente_ate is null or recorrente_ate >= data)
);
create index on despesa (tenant_id, data);
select app.aplicar_isolamento('despesa');
