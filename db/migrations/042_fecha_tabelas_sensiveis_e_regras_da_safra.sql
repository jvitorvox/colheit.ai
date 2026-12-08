-- 042 · Etapa 0 do CRM de franquia: base segura e regras da safra.
--
-- 1. Tabelas sensíveis fora do alcance da aplicação.
--
--    produtor_acesso, codigo_acesso, tentativa_login, recuperacao_senha,
--    cadastro_pendente, cadastro_tentativa e plataforma_usuario só eram
--    revogadas de PUBLIC. Mas db/init/00-papel-aplicacao.sh dá DML ao papel da
--    aplicação por default privileges, então ela lia e gravava nelas direto.
--    Quem precisa delas são as funções `security definer` de autenticação e
--    cadastro, que rodam como dono. O nome do papel da aplicação vem do .env,
--    por isso a revogação vale para todo papel que não é o dono.
do $$
declare
  t text;
  r record;
begin
  foreach t in array array['produtor_acesso', 'codigo_acesso', 'tentativa_login',
                           'recuperacao_senha', 'cadastro_pendente',
                           'cadastro_tentativa', 'plataforma_usuario'] loop
    if to_regclass(t) is null then continue; end if;
    for r in select distinct grantee from information_schema.role_table_grants
              where table_schema = 'public' and table_name = t
                and grantee not in (current_user, 'PUBLIC') loop
      execute format('revoke all on %I from %I', t, r.grantee);
    end loop;
  end loop;
end $$;

-- 2. Regras da safra.
--
--    O que muda de uma safra para outra é dado, não código: o corte da GD
--    automática, a janela do adicional de contraprestação, a comissão padrão.
--    Cada mudança é uma linha nova (vale daqui para frente); a anterior fica
--    para quem quiser saber com que regra um número nasceu.
create table regra_safra (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenant(id) on delete cascade,
  safra        text not null,
  chave        text not null,
  valor        jsonb not null,
  vigente_desde timestamptz not null default now(),
  criado_por   uuid references usuario(id),
  motivo       text
);
create index on regra_safra (tenant_id, safra, chave, vigente_desde desc);
select app.aplicar_isolamento('regra_safra');

-- Padrões da rede, quando o tenant não definiu nada.
create table regra_padrao (
  chave     text primary key,
  valor     jsonb not null,
  descricao text not null
);
insert into regra_padrao values
  ('gd_corte_sc',            '100',  'GD automática: até quantas sacas por cliente + safra + híbrido'),
  ('contra_base_pct',        '7.5',  'Contraprestação: base contratual (%)'),
  ('contra_teto_pct',        '10.5', 'Contraprestação: teto (%)'),
  ('contra_janela_inicio',   '"04-01"', 'Adicional de faturamento dentro do ano: início (MM-DD)'),
  ('contra_janela_fim',      '"12-31"', 'Adicional de faturamento dentro do ano: fim (MM-DD)'),
  ('duplicidade_dias',       '3',    'Aviso de venda duplicada: janela em dias'),
  ('cruzamento_tolerancia',  '0.1',  'Cruzamento venda × negócio de outro cliente: tolerância de volume'),
  ('comissao_bonificacao',   'false','Bonificação gera comissão?'),
  ('promotor_contribuicao_sc','40',  'ROI do promotor: contribuição por saca (R$)'),
  ('gd_revenda_limite_sc',   '100',  'GD na revenda do estoque próprio: limite sem área demonstrativa');
grant select on regra_padrao to public;

-- A regra que vale agora: a mais recente do tenant, senão a padrão.
create or replace function app.regra(p_safra text, p_chave text) returns jsonb
  language sql stable
  as $$
    select coalesce(
      (select valor from regra_safra
        where safra = p_safra and chave = p_chave
        order by vigente_desde desc limit 1),
      (select valor from regra_padrao where chave = p_chave))
  $$;
