-- 052 · Etapa 9 do CRM de franquia: sincronização central.
--
-- O servidor já é a base central; o que faltava é saber o que está NO APARELHO
-- de cada um e o que chegou com problema. Cada item que um aparelho entrega
-- fica registrado pelo clienteId (reenviar devolve a mesma resposta), e o que
-- deu conflito ou foi recusado espera alguém decidir — nunca some.

create table sync_dispositivo (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenant(id) on delete cascade,
  usuario_id     uuid not null references usuario(id) on delete cascade,
  dispositivo    text not null,
  descricao      text,
  pendentes      integer not null default 0 check (pendentes >= 0),
  mais_antigo_em timestamptz,
  ultimo_envio   timestamptz,
  ultima_leitura timestamptz,
  unique (tenant_id, usuario_id, dispositivo)
);
select app.aplicar_isolamento('sync_dispositivo');

create table sync_item (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenant(id) on delete cascade,
  usuario_id    uuid references usuario(id) on delete set null,
  dispositivo   text,
  cliente_id    text not null,
  tipo          text not null,
  alvo_id       uuid,
  corpo         jsonb not null default '{}',
  feito_em      timestamptz,
  status        text not null check (status in ('ok', 'conflito', 'recusado', 'descartado')),
  erro          text,
  atual         jsonb,
  resposta      jsonb,
  tentativas    integer not null default 1,
  recebido_em   timestamptz not null default now(),
  resolvido_por uuid references usuario(id) on delete set null,
  resolvido_em  timestamptz,
  unique (tenant_id, cliente_id)
);
create index sync_item_status_idx on sync_item (tenant_id, status, recebido_em desc);
select app.aplicar_isolamento('sync_item');
