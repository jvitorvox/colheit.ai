import { comContexto } from '../../contexto.js';
import { safraValida } from '../comercial/service.js';
import { sharePorMarca } from '../caderno/service.js';

// Inteligência de mercado: o que os talhões dizem (fonte principal), o que o
// cliente declarou (segunda fonte, marcada), perdas pelo motivo, espaços em
// branco na carteira e a evolução de 3 a 5 safras. Hectare e saca não se
// misturam: share é em hectare, venda é em saca.

const r2 = (n) => Math.round(n * 100) / 100;
const safraAnterior = (s, n) => { const a = Number(s.slice(0, 2)) - n; return `${String(a).padStart(2, '0')}/${String(a + 1).padStart(2, '0')}`; };

export async function mercado(ctx, { safra } = {}) {
  const s = safraValida(safra);
  const campo = await sharePorMarca(ctx, s).catch(() => null);
  return comContexto(ctx, async (cx) => {
    const { rows: declarado } = await cx.query(`
      select marca, count(distinct produtor_id)::int clientes, round(avg(participacao), 1) participacao_media
        from cliente_concorrente where safra = $1 group by marca order by clientes desc, marca`, [s]);
    const { rows: perdas } = await cx.query(`
      select coalesce(nullif(trim(n.motivo), ''), 'sem motivo') motivo, count(*)::int negocios,
             sum(coalesce(n.vol_provavel, n.vol_potencial)) sacas
        from negocio n where n.safra = $1 and n.estagio = 'perdido' group by 1 order by negocios desc`, [s]);
    const { rows: brancos } = await cx.query(`
      select p.id, p.nome, (select sum(a.hectares) from area_safra a where a.produtor_id = p.id and a.safra = $1) hectares,
             cp.situacao, cp.potencial
        from produtor p left join cliente_perfil cp on cp.produtor_id = p.id
       where not exists (select 1 from negocio n where n.produtor_id = p.id and n.safra = $1)
         and not exists (select 1 from movimentacao m where m.produtor_id = p.id and m.safra = $1 and m.cancelada_em is null)
       order by hectares desc nulls last, p.nome limit 50`, [s]);
    const safras = [4, 3, 2, 1, 0].map((n) => safraAnterior(s, n));
    const { rows: evo } = await cx.query(`
      select safra, sum(sacas) filter (where tipo in ('venda', 'gd') and origem_volume <> 'estoque_canal') vendido,
             sum(sacas) filter (where tipo = 'bonificacao') bonificado, count(distinct produtor_id)::int clientes
        from movimentacao where cancelada_em is null and safra = any($1) group by safra`, [safras]);
    const { rows: area } = await cx.query('select safra, sum(hectares) ha from area_safra where safra = any($1) group by safra', [safras]);
    const { rows: [pen] } = await cx.query(`
      select count(*)::int carteira,
             count(*) filter (where exists (select 1 from movimentacao m where m.produtor_id = p.id and m.safra = $1 and m.cancelada_em is null and m.tipo in ('venda', 'gd')))::int compraram,
             count(*) filter (where exists (select 1 from visita v where v.produtor_id = p.id and v.em > now() - interval '12 months'))::int acessados
        from produtor p`, [s]);
    const { rows: futuras } = await cx.query(`
      select to_char(n.fechar_ate, 'YYYY-MM') mes, count(*)::int negocios, sum(coalesce(n.vol_provavel, n.vol_potencial, 0) * coalesce(n.probabilidade, 0) / 100.0) ponderado
        from negocio n join estagio_negocio e on e.codigo = n.estagio
       where n.safra = $1 and e.aberto and n.fechar_ate >= current_date group by 1 order by 1`, [s]);
    return {
      safra: s,
      campo: campo && campo.marcas?.length ? { ...campo, fonte: 'talhões do caderno' } : null,
      declarado: declarado.map((d) => ({ marca: d.marca, clientes: d.clientes, participacaoMedia: d.participacao_media === null ? null : Number(d.participacao_media), fonte: 'declarado' })),
      penetracao: { ...pen, sharePct: pen.carteira ? r2((pen.compraram / pen.carteira) * 100) : null, shareAcessadaPct: pen.acessados ? r2((pen.compraram / pen.acessados) * 100) : null },
      perdas: perdas.map((p) => ({ motivo: p.motivo, negocios: p.negocios, sacas: p.sacas === null ? null : Number(p.sacas) })),
      espacosEmBranco: brancos.map((b) => ({ produtorId: b.id, nome: b.nome, hectares: b.hectares === null ? null : Number(b.hectares), situacao: b.situacao, potencial: b.potencial })),
      oportunidadesFuturas: futuras.map((f) => ({ mes: f.mes, negocios: f.negocios, ponderadoSc: r2(Number(f.ponderado)) })),
      evolucao: safras.map((sf) => {
        const e = evo.find((x) => x.safra === sf); const a = area.find((x) => x.safra === sf);
        return { safra: sf, vendidoSc: e?.vendido === null || !e ? null : Number(e.vendido), bonificadoSc: e?.bonificado ? Number(e.bonificado) : null, clientes: e?.clientes ?? null, areaHa: a ? Number(a.ha) : null };
      }),
    };
  });
}
