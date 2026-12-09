// SQL da central de importação: a importação, as linhas da prévia e os efeitos
// gravados (para o desfazer).

export async function criar(cx, i) {
  const { rows } = await cx.query(`
    insert into importacao (tenant_id, tipo, safra, arquivo, tamanho, mapa, resumo, por_usuario)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, app.usuario_atual()) returning *`,
  [i.tipo, i.safra, i.arquivo, i.tamanho, JSON.stringify(i.mapa), JSON.stringify(i.resumo)]);
  return rows[0];
}

export async function inserirLinha(cx, importacaoId, l) {
  await cx.query(`
    insert into importacao_linha (tenant_id, importacao_id, numero, chave, bruto, dado, produtor_id, canal_id, acao, motivo, sugestoes)
    values (app.tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
  [importacaoId, l.numero, l.chave ?? null, JSON.stringify(l.bruto), JSON.stringify(l.dado), l.produtorId ?? null,
    l.canalId ?? null, l.acao, l.motivo ?? null, l.sugestoes ? JSON.stringify(l.sugestoes) : null]);
}

export async function importacao(cx, id) {
  const { rows } = await cx.query(`select i.*, u.nome as por from importacao i left join usuario u on u.id = i.por_usuario where i.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listar(cx) {
  const { rows } = await cx.query(`
    select i.*, u.nome as por,
           (select count(*) from importacao_linha l where l.importacao_id = i.id)::int as linhas,
           (select count(*) from importacao_linha l where l.importacao_id = i.id and l.acao = 'conflito')::int as conflitos
      from importacao i left join usuario u on u.id = i.por_usuario
     order by i.criado_em desc limit 100`);
  return rows;
}

export async function linhas(cx, importacaoId, acao) {
  const { rows } = await cx.query(`
    select l.*, p.nome as produtor, c.nome as canal from importacao_linha l
      left join produtor p on p.id = l.produtor_id left join parceiro c on c.id = l.canal_id
     where l.importacao_id = $1 and ($2::text is null or l.acao = $2) order by l.numero`, [importacaoId, acao ?? null]);
  return rows;
}

export async function linha(cx, importacaoId, numero) {
  const { rows } = await cx.query('select * from importacao_linha where importacao_id = $1 and numero = $2', [importacaoId, numero]);
  return rows[0] ?? null;
}

export async function resolverLinha(cx, id, r) {
  await cx.query(`update importacao_linha set produtor_id = $2, canal_id = coalesce($3, canal_id), acao = $4, motivo = $5 where id = $1`,
    [id, r.produtorId, r.canalId ?? null, r.acao, r.motivo ?? null]);
}

export async function marcar(cx, id, estado) {
  await cx.query(`update importacao set estado = $2,
                    aplicada_em = case when $2 = 'aplicada' then now() else aplicada_em end,
                    desfeita_em = case when $2 = 'desfeita' then now() else desfeita_em end
                   where id = $1`, [id, estado]);
}

export async function resumir(cx, id, resumo) {
  await cx.query('update importacao set resumo = $2 where id = $1', [id, JSON.stringify(resumo)]);
}

// O efeito guarda o "antes" do registro inteiro: desfazer é devolver o antes.
export async function efeito(cx, importacaoId, tabela, registroId, operacao, antes) {
  await cx.query(`insert into importacao_efeito (tenant_id, importacao_id, tabela, registro_id, operacao, antes)
                  values (app.tenant_atual(), $1, $2, $3, $4, $5)`,
  [importacaoId, tabela, registroId, operacao, antes ? JSON.stringify(antes) : null]);
}

export async function efeitos(cx, importacaoId) {
  const { rows } = await cx.query('select * from importacao_efeito where importacao_id = $1 order by ordem desc', [importacaoId]);
  return rows;
}

const TABELAS = new Set(['pedido_cia', 'pedido_cia_item', 'faturamento_linha', 'pedido_cia_versao', 'produtor_vinculo',
  'cliente_perfil', 'area_safra', 'produtor_apelido', 'despesa', 'gd_area', 'pedido', 'pedido_etapa']);

export async function antes(cx, tabela, id) {
  if (!TABELAS.has(tabela)) throw new Error(`tabela ${tabela} fora da importação`);
  const { rows } = await cx.query(`select to_jsonb(t) as j from ${tabela} t where id = $1`, [id]);
  return rows[0]?.j ?? null;
}

export async function desfazerEfeito(cx, e) {
  if (!TABELAS.has(e.tabela)) throw new Error(`tabela ${e.tabela} fora da importação`);
  if (e.operacao === 'insert') {
    await cx.query(`delete from ${e.tabela} where id = $1`, [e.registro_id]);
    return;
  }
  const cols = Object.keys(e.antes).filter((c) => c !== 'id' && c !== 'tenant_id').map((c) => `"${c.replace(/"/g, '')}"`);
  await cx.query(`update ${e.tabela} set (${cols.join(', ')}) = (select ${cols.join(', ')} from jsonb_populate_record(null::${e.tabela}, $2)) where id = $1`,
    [e.registro_id, JSON.stringify(e.antes)]);
}

/* ------------------------------------------------------- casamento de nomes */

export async function nomesDeClientes(cx) {
  const { rows } = await cx.query(`
    select p.id, p.nome, coalesce(array_agg(a.apelido) filter (where a.apelido is not null), '{}') as apelidos,
           coalesce(array_agg(distinct pr.nome) filter (where pr.nome is not null), '{}') as fazendas
      from produtor_vinculo pv join produtor p on p.id = pv.produtor_id and p.fundido_em is null
      left join produtor_apelido a on a.produtor_id = p.id
      left join produtor_propriedade pp on pp.produtor_id = p.id and pp.fim is null
      left join propriedade pr on pr.id = pp.propriedade_id
     group by p.id, p.nome`);
  return rows;
}

export async function canais(cx) {
  const { rows } = await cx.query(`select id, nome, generico from parceiro where tipo = 'canal' and arquivado_em is null`);
  return rows;
}

export async function produtosPorSap(cx) {
  const { rows } = await cx.query(`select id, codigo_sap, upper(hibrido) as hibrido, nome from produto where codigo_sap is not null or hibrido is not null`);
  return rows;
}

// Vendas do CRM no canal + híbrido, para casar pedido de canal com o cliente.
export async function vendasNoCanal(cx, safra, canalId, hibrido) {
  const { rows } = await cx.query(`
    select m.produtor_id, p.nome, sum(m.sacas) as sacas from movimentacao m join produtor p on p.id = m.produtor_id
     where m.safra = $1 and m.canal_id = $2 and upper(m.cultivar) = upper($3) and m.cancelada_em is null
       and m.tipo in ('venda', 'gd', 'bonificacao')
     group by m.produtor_id, p.nome`, [safra, canalId, hibrido]);
  return rows;
}
