// SQL do módulo clientes: a camada comercial do produtor no tenant.

const LISTA = 'select * from app.clientes_comerciais($1)';

// Busca por qualquer parte do nome, em qualquer ordem, sem acento; também por
// apelido, fazenda e cidade. Cada palavra precisa aparecer em algum lugar.
const FILTRO = `
  where ($2::text[] is null or (
          select bool_and(
            app.sem_acento(c.nome) like '%' || w || '%'
            or app.sem_acento(coalesce(c.municipio, '')) like '%' || w || '%'
            or exists (select 1 from unnest(coalesce(c.apelidos, '{}')) a where app.sem_acento(a) like '%' || w || '%')
            or exists (select 1 from produtor_propriedade pp join propriedade pr on pr.id = pp.propriedade_id
                        where pp.produtor_id = c.produtor_id and app.sem_acento(pr.nome) like '%' || w || '%'))
            from unnest($2::text[]) w))
    and ($3::text is null or c.prioridade = $3)
    and ($4::text is null or c.situacao = $4)
    and ($5::uuid is null or c.canal_id = $5)
    and ($6::uuid is null or c.promotor_id = $6)`;

export async function listar(cx, safra, f = {}) {
  const { rows } = await cx.query(`select c.* from (${LISTA}) c ${FILTRO} limit $7`,
    [safra, f.palavras ?? null, f.prioridade ?? null, f.situacao ?? null, f.canalId ?? null, f.promotorId ?? null, f.limite ?? 2000]);
  return rows;
}

export async function semAcento(cx, texto) {
  const { rows } = await cx.query('select app.sem_acento($1) as t', [texto]);
  return rows[0].t;
}

export async function um(cx, safra, produtorId) {
  const { rows } = await cx.query(`select c.* from (${LISTA}) c where c.produtor_id = $2`, [safra, produtorId]);
  return rows[0] ?? null;
}

export async function perfil(cx, produtorId) {
  const { rows } = await cx.query('select * from cliente_perfil where produtor_id = $1', [produtorId]);
  return rows[0] ?? null;
}

export async function gravarPerfil(cx, produtorId, p) {
  const { rows } = await cx.query(`
    insert into cliente_perfil (tenant_id, produtor_id, prioridade_fixa, potencial, relacionamento, situacao,
                                abertura, canal_id, assessoria_id, pool_id, vendedor_revenda_id, promotor_id, observacao)
    values (app.tenant_atual(), $1, $2, $3, $4, coalesce($5, 'prospect'), $6, $7, $8, $9, $10, $11, $12)
    on conflict (tenant_id, produtor_id) do update set
      prioridade_fixa = excluded.prioridade_fixa, potencial = excluded.potencial,
      relacionamento = excluded.relacionamento, situacao = excluded.situacao,
      abertura = excluded.abertura, canal_id = excluded.canal_id, assessoria_id = excluded.assessoria_id,
      pool_id = excluded.pool_id, vendedor_revenda_id = excluded.vendedor_revenda_id,
      promotor_id = excluded.promotor_id, observacao = excluded.observacao,
      versao = cliente_perfil.versao + 1, atualizado_em = now()
    returning *`,
  [produtorId, p.prioridade_fixa, p.potencial, p.relacionamento, p.situacao, p.abertura, p.canal_id,
    p.assessoria_id, p.pool_id, p.vendedor_revenda_id, p.promotor_id, p.observacao]);
  return rows[0];
}

export async function areas(cx, produtorId) {
  const { rows } = await cx.query(`
    select a.*, pr.nome as propriedade from area_safra a
      left join propriedade pr on pr.id = a.propriedade_id
     where a.produtor_id = $1 order by a.safra desc, a.ciclo, pr.nome nulls first`, [produtorId]);
  return rows;
}

export async function gravarArea(cx, a) {
  const { rows } = await cx.query(`
    insert into area_safra (tenant_id, produtor_id, propriedade_id, safra, ciclo, hectares, origem, copiada_de, motivo, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, app.usuario_atual())
    on conflict (tenant_id, produtor_id, safra, ciclo, coalesce(propriedade_id, '00000000-0000-0000-0000-000000000000'))
    do update set hectares = excluded.hectares, origem = excluded.origem, copiada_de = excluded.copiada_de,
                  motivo = excluded.motivo, por_usuario = excluded.por_usuario, criado_em = now()
    returning *`, [a.produtorId, a.propriedadeId, a.safra, a.ciclo, a.hectares, a.origem, a.copiadaDe, a.motivo]);
  return rows[0];
}

export async function apelidos(cx, produtorId) {
  const { rows } = await cx.query('select id, apelido from produtor_apelido where produtor_id = $1 order by apelido', [produtorId]);
  return rows;
}
export async function addApelido(cx, produtorId, apelido) {
  await cx.query(`insert into produtor_apelido (tenant_id, produtor_id, apelido) values (app.tenant_atual(), $1, $2)
                  on conflict do nothing`, [produtorId, apelido]);
}
export async function removerApelido(cx, produtorId, id) {
  await cx.query('delete from produtor_apelido where produtor_id = $1 and id = $2', [produtorId, id]);
}

export async function concorrentes(cx, produtorId) {
  const { rows } = await cx.query('select * from cliente_concorrente where produtor_id = $1 order by safra desc, participacao desc nulls last', [produtorId]);
  return rows;
}
export async function gravarConcorrente(cx, produtorId, c) {
  await cx.query(`insert into cliente_concorrente (tenant_id, produtor_id, safra, marca, participacao)
                  values (app.tenant_atual(), $1, $2, $3, $4)
                  on conflict (tenant_id, produtor_id, safra, marca) do update set participacao = excluded.participacao`,
  [produtorId, c.safra, c.marca, c.participacao]);
}

export async function produtorVisivel(cx, produtorId) {
  const { rows } = await cx.query(`select 1 from produtor_vinculo where produtor_id = $1`, [produtorId]);
  return rows.length > 0;
}

// O que a ficha mostra das outras áreas, numa ida só.
export async function historico(cx, produtorId) {
  const q = async (sql) => (await cx.query(sql, [produtorId])).rows;
  // Em sequência: a mesma conexão não roda duas consultas ao mesmo tempo.
  const consultas = [
    `select n.id, n.codigo, n.safra, n.cultivar, n.estagio, e.nome as estagio_nome, n.vol_potencial, n.vol_provavel
         from negocio n join estagio_negocio e on e.codigo = n.estagio where n.produtor_id = $1 order by n.criado_em desc limit 50`,
    `select id, codigo, tipo, motivo_bonif, safra, cultivar, sacas, data, cancelada_em
         from movimentacao where produtor_id = $1 order by data desc, criado_em desc limit 50`,
    `select id, em, estagio, observacao from visita where produtor_id = $1 order by em desc limit 20`,
    `select id, numero, safra, etapa, situacao from pedido where produtor_id = $1 order by criado_em desc limit 20`,
    `select pr.id, pr.nome, pr.municipio, pr.uf, pr.area_ha, pp.papel from produtor_propriedade pp
         join propriedade pr on pr.id = pp.propriedade_id where pp.produtor_id = $1 and pp.fim is null order by pr.nome`,
  ];
  const r = [];
  for (const sql of consultas) r.push(await q(sql));
  return { negocios: r[0], movimentacoes: r[1], visitas: r[2], pedidos: r[3], propriedades: r[4] };
}

export async function matriz(cx, safra) {
  const { rows } = await cx.query(`select produtor_id, nome, prioridade, area_ha, share, vendido, potencial_sc, ultima_visita, situacao, relacionamento
                                     from app.clientes_comerciais($1)`, [safra]);
  return rows;
}
