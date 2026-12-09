-- 045 · Etapa 2 do CRM de franquia: o lançamento completo.
--
--   movimentacao      → ganha a origem do volume (venda nova Forseed, estoque do
--                       canal, estoque próprio), o vendedor da revenda e o
--                       lancamento_id que agrupa as linhas de um formulário.
--   movimentacao_vendedor → vendedores da franquia e a participação de cada um
--                       numa venda conjunta. Sem ninguém marcado, a venda é do
--                       titular (quem lançou).
--   pedido_manual     → o "Lançar pedido" do celular: status por produto
--                       (inserido, aguardando aprovação, parcial, faturado). O
--                       relatório oficial prevalece quando chega.
--   negocio           → nao_relacionar: movimentações que a pessoa já disse que
--                       não são deste negócio, para não sugerir de novo.
alter table movimentacao add column origem_volume text not null default 'nova'
  check (origem_volume in ('nova', 'estoque_canal', 'estoque_proprio'));
alter table movimentacao add column vendedor_revenda_id uuid references vendedor_revenda(id) on delete set null;
alter table movimentacao add column lancamento_id uuid;
create index on movimentacao (lancamento_id) where lancamento_id is not null;

comment on column movimentacao.origem_volume is
  'nova = venda nova Forseed (pedido no CRM); estoque_canal = sai do estoque do canal '
  '(vira sell-out e abate o estoque); estoque_proprio = revenda do estoque da franquia. '
  'Aquisição para o estoque próprio não é movimentação: é aquisicao_propria.';

create table movimentacao_vendedor (
  tenant_id       uuid not null references tenant(id) on delete cascade,
  movimentacao_id uuid not null references movimentacao(id) on delete cascade,
  usuario_id      uuid not null references usuario(id) on delete cascade,
  participacao    numeric(5,2) not null check (participacao > 0 and participacao <= 100),
  primary key (movimentacao_id, usuario_id)
);
select app.aplicar_isolamento('movimentacao_vendedor');

create table pedido_manual (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenant(id) on delete cascade,
  codigo       text not null,
  cliente_id   text,
  produtor_id  uuid not null references produtor(id) on delete cascade,
  negocio_id   uuid references negocio(id) on delete set null,
  safra        text not null,
  cultivar     text not null,
  sacas        numeric(12,2) not null check (sacas > 0),
  faturado_sc  numeric(12,2) not null default 0 check (faturado_sc >= 0),
  status       text not null default 'inserido'
                 check (status in ('inserido', 'aguardando', 'parcial', 'faturado', 'cancelado')),
  canal_id     uuid references parceiro(id) on delete set null,
  motivo       text,
  por_usuario  uuid references usuario(id) on delete set null,
  criado_em    timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (tenant_id, codigo),
  unique (tenant_id, cliente_id),
  check (status <> 'cancelado' or motivo is not null)
);
create index on pedido_manual (tenant_id, safra, produtor_id);
select app.aplicar_isolamento('pedido_manual');

alter table negocio add column nao_relacionar uuid[] not null default '{}';

-- A trava do livro passa a cobrir as colunas novas que dizem o que foi vendido.
create or replace function app.movimentacao_imutavel() returns trigger
  language plpgsql
  as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from tenant where id = old.tenant_id)
       or not exists (select 1 from produtor where id = old.produtor_id) then
      return old;
    end if;
    raise exception 'movimentação não se apaga: cancele com motivo';
  end if;
  if (new.tipo, new.motivo_bonif, new.produtor_id, new.safra, new.cultivar, new.sacas,
      new.preco_sc, new.vencimento, new.data, new.codigo, new.tenant_id, new.origem_volume,
      new.lancamento_id)
     is distinct from
     (old.tipo, old.motivo_bonif, old.produtor_id, old.safra, old.cultivar, old.sacas,
      old.preco_sc, old.vencimento, old.data, old.codigo, old.tenant_id, old.origem_volume,
      old.lancamento_id) then
    raise exception 'movimentação não se reescreve: cancele e lance outra';
  end if;
  -- Canal: só pode sumir pelo set null de um canal apagado.
  if new.canal_id is distinct from old.canal_id
     and not (new.canal_id is null and not exists (select 1 from parceiro where id = old.canal_id)) then
    raise exception 'movimentação não se reescreve: cancele e lance outra';
  end if;
  if old.cancelada_em is not null and new.cancelada_em is null then
    raise exception 'cancelamento não se desfaz: lance de novo';
  end if;
  return new;
end $$;
