-- 058 · Conferência da carga (etapa 11): o gestor sobe o que o CRM antigo
-- mostra (totais por safra e cliente) e o sistema compara com o que ele
-- mesmo calcula a partir do livro de movimentações, dos pedidos oficiais e
-- da contraprestação. A conferência é uma fotografia: guarda o arquivo lido,
-- o resultado e quem conferiu, para a migração ter rastro. Nada é corrigido
-- por aqui; a diferença aponta onde olhar.

create table conferencia (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenant(id) on delete cascade,
  arquivo      text,
  safras       text[] not null default '{}',
  resumo       jsonb not null default '{}',
  resultado    jsonb not null default '{}',
  criado_por   uuid references usuario(id) on delete set null,
  criado_em    timestamptz not null default now()
);
create index conferencia_tenant_idx on conferencia (tenant_id, criado_em desc);
select app.aplicar_isolamento('conferencia');
