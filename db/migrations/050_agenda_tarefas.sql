-- 050 · Etapa 7 do CRM de franquia: Agenda Mestre (tarefas), visita planejada
-- com check-in e o lançamento da conclusão.
--
-- Nada some: tarefa cancela com motivo e fica na lixeira; cada mudança deixa
-- de/para. Sem duplicidade: o mesmo envio (cliente_id) não cria duas, e a
-- mesma tarefa aberta (cliente + título + dia) é recusada com a que já existe.

create table tarefa (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenant(id) on delete cascade,
  codigo           text not null,
  cliente_id       text,
  titulo           text not null,
  descricao        text,
  tipo             text not null default 'tarefa' check (tipo in ('tarefa', 'visita', 'ligacao', 'reuniao')),
  status           text not null default 'a_fazer' check (status in ('a_fazer', 'agendado', 'em_andamento', 'aguardando_cliente',
                     'aguardando_interno', 'reagendar', 'concluido', 'cancelado')),
  prioridade       text not null default 'importante' check (prioridade in ('urgente', 'importante', 'circunstancial')),
  produtor_id      uuid references produtor(id) on delete set null,
  negocio_id       uuid references negocio(id) on delete set null,
  responsavel_id   uuid references usuario(id) on delete set null,
  vence_em         date,
  hora             time,
  local            text,
  origem           text not null default 'manual' check (origem in ('manual', 'conclusao', 'radar', 'ia', 'ajuste')),
  anterior_id      uuid references tarefa(id) on delete set null,
  desfechos        text[] not null default '{}',
  relato           text,
  motivo_cancelamento text,
  checkin_em       timestamptz,
  checkin_lat      numeric(9,6),
  checkin_lng      numeric(9,6),
  checkout_em      timestamptz,
  visita_id        uuid references visita(id) on delete set null,
  versao           integer not null default 1,
  criado_por       uuid references usuario(id) on delete set null,
  criado_em        timestamptz not null default now(),
  concluida_em     timestamptz,
  unique (tenant_id, codigo),
  unique (tenant_id, cliente_id),
  check (status <> 'cancelado' or motivo_cancelamento is not null),
  check (desfechos <@ array['venda', 'bonificacao', 'pedido', 'contato', 'sem_avanco', 'perdido']::text[])
);
create index on tarefa (tenant_id, status, vence_em);
create index on tarefa (tenant_id, responsavel_id, vence_em);
select app.aplicar_isolamento('tarefa');

create table tarefa_subtarefa (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id) on delete cascade,
  tarefa_id uuid not null references tarefa(id) on delete cascade,
  texto     text not null,
  feita     boolean not null default false,
  ordem     smallint not null default 0
);
select app.aplicar_isolamento('tarefa_subtarefa');

create table tarefa_historico (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  tarefa_id   uuid not null references tarefa(id) on delete cascade,
  campo       text not null,
  de          text,
  para        text,
  por_usuario uuid references usuario(id) on delete set null,
  em          timestamptz not null default now()
);
select app.aplicar_isolamento('tarefa_historico');
