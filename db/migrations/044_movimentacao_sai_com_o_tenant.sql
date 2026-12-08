-- 044 · A movimentação continua sem se apagar sozinha, mas sai junto quando o
-- tenant ou o produtor inteiro sai (cascade). Sem isto, apagar um tenant de
-- teste ou de uma conta encerrada falhava na trava do livro.
create or replace function app.movimentacao_imutavel() returns trigger
  language plpgsql
  as $$
begin
  if tg_op = 'DELETE' then
    -- No cascade, a linha-mãe já saiu quando a trava roda.
    if not exists (select 1 from tenant where id = old.tenant_id)
       or not exists (select 1 from produtor where id = old.produtor_id) then
      return old;
    end if;
    raise exception 'movimentação não se apaga: cancele com motivo';
  end if;
  if (new.tipo, new.motivo_bonif, new.produtor_id, new.safra, new.cultivar, new.sacas,
      new.canal_id, new.preco_sc, new.vencimento, new.data, new.codigo, new.tenant_id)
     is distinct from
     (old.tipo, old.motivo_bonif, old.produtor_id, old.safra, old.cultivar, old.sacas,
      old.canal_id, old.preco_sc, old.vencimento, old.data, old.codigo, old.tenant_id) then
    -- O set null de um canal arquivado e apagado também é cascade, não reescrita.
    if new.canal_id is null and old.canal_id is not null
       and not exists (select 1 from parceiro where id = old.canal_id)
       and (new.tipo, new.motivo_bonif, new.produtor_id, new.safra, new.cultivar, new.sacas,
            new.preco_sc, new.vencimento, new.data, new.codigo, new.tenant_id)
           is not distinct from
           (old.tipo, old.motivo_bonif, old.produtor_id, old.safra, old.cultivar, old.sacas,
            old.preco_sc, old.vencimento, old.data, old.codigo, old.tenant_id) then
      return new;
    end if;
    raise exception 'movimentação não se reescreve: cancele e lance outra';
  end if;
  if old.cancelada_em is not null and new.cancelada_em is null then
    raise exception 'cancelamento não se desfaz: lance de novo';
  end if;
  return new;
end $$;
