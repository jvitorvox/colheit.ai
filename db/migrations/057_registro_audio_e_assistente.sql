-- 057 · Registro por áudio e por arquivo do Plaud, e o assistente de IA.
--
-- Áudio sem IA ligada não se perde: fica guardado e aguardando transcrição;
-- quando a IA ligar, "ler pendentes" transcreve e propõe. A pessoa também pode
-- transcrever à mão. O assistente só lê e propõe: escrever continua sendo
-- aprovar uma proposta.

alter table registro alter column texto drop not null;
alter table registro add column origem text not null default 'texto' check (origem in ('texto', 'audio', 'arquivo', 'assistente'));
alter table registro add column midia_id uuid references midia(id) on delete set null;
alter table registro add column situacao text not null default 'lido' check (situacao in ('lido', 'aguardando_transcricao'));
alter table registro add column arquivo text;
alter table registro drop constraint registro_leitor_check;
alter table registro add constraint registro_leitor_check check (leitor in ('regras', 'ia', 'nenhum'));
alter table registro add constraint registro_texto_ou_pendente check (texto is not null or situacao = 'aguardando_transcricao');

alter table proposta drop constraint proposta_leitor_check;
alter table proposta add constraint proposta_leitor_check check (leitor in ('regras', 'ia', 'assistente'));

create table assistente_conversa (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenant(id) on delete cascade,
  usuario_id  uuid references usuario(id) on delete cascade,
  safra       text not null,
  mensagens   jsonb not null default '[]',
  criado_em   timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
select app.aplicar_isolamento('assistente_conversa');
