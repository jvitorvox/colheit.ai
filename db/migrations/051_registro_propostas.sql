-- 051 · Etapa 8 do CRM de franquia: Registro (texto livre do dia) e a fila de
-- propostas que a pessoa aprova.
--
-- A regra de ouro: quem lê o texto (as regras locais ou a IA, quando ligada)
-- só PROPÕE. Nada entra na carteira sem alguém aprovar, e aprovar pode corrigir
-- o que foi lido. Rejeitada continua guardada, com motivo.

create table registro (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  safra       text not null,
  texto       text not null,
  leitor      text not null check (leitor in ('regras', 'ia')),
  aviso       text,
  criado_por  uuid references usuario(id) on delete set null,
  criado_em   timestamptz not null default now()
);
create index registro_tenant_idx on registro (tenant_id, criado_em desc);
select app.aplicar_isolamento('registro');

create table proposta (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  registro_id   uuid references registro(id) on delete cascade,
  safra         text not null,
  tipo          text not null check (tipo in ('venda', 'gd', 'tarefa', 'visita', 'perdido')),
  dados         jsonb not null default '{}',
  resumo        text not null,
  trecho        text,
  confianca     numeric(3,2),
  leitor        text not null check (leitor in ('regras', 'ia')),
  status        text not null default 'pendente' check (status in ('pendente', 'aprovada', 'rejeitada')),
  motivo        text,
  resultado     jsonb,
  criado_por    uuid references usuario(id) on delete set null,
  decidido_por  uuid references usuario(id) on delete set null,
  decidido_em   timestamptz,
  criado_em     timestamptz not null default now()
);
create index proposta_pendente_idx on proposta (tenant_id, status, criado_em desc);
select app.aplicar_isolamento('proposta');
