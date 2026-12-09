-- 054 · Itens transversais do CRM de franquia: preferências por usuário
-- (menu organizável) e o que cada um já leu no sino.
--
-- O sino não guarda eventos: ele calcula, a cada leitura, o que pede atenção
-- (tarefa atrasada, proposta pendente, conflito de sincronização…). Aqui só
-- fica a marca de "já vi" por chave, para o contador não repetir.

create table usuario_preferencia (
  usuario_id    uuid primary key references usuario(id) on delete cascade,
  tenant_id     uuid not null references tenant(id) on delete cascade,
  menu          jsonb not null default '{}',
  atualizado_em timestamptz not null default now()
);
select app.aplicar_isolamento('usuario_preferencia');

create table notificacao_lida (
  tenant_id   uuid not null references tenant(id) on delete cascade,
  usuario_id  uuid not null references usuario(id) on delete cascade,
  chave       text not null,
  lida_em     timestamptz not null default now(),
  primary key (usuario_id, chave)
);
select app.aplicar_isolamento('notificacao_lida');
