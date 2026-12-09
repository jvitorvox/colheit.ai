// Registro por áudio e por arquivo (Plaud), transcrição à mão, e o assistente
// com ferramentas — que só lê e propõe.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encerrar, dono } from '../api/src/db.js';
import { migrar } from '../api/src/migrar.js';
import { subirApi, criarTenant, criarUsuario, entrar, limparBase } from './ajuda.js';
import { usarProvedor } from '../api/src/modulos/ia/provedor.js';
import { limparTranscricao } from '../api/src/modulos/ia/service.js';

const S = '26/27';
let req, base, fechar, t, tAna, agro, ana, sabo, marli;
const enviar = (caminho, corpo, tipo, token = t) => fetch(`${base}${caminho}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': tipo }, body: corpo })
  .then(async (r) => ({ status: r.status, corpo: await r.json() }));

before(async () => {
  await migrar({ silencioso: true });
  await limparBase();
  agro = await criarTenant('AgroLodo', '22222222000122', 'franqueado');
  await criarUsuario(agro, 'Lucas', 'lucas@agrolodo.com', 'gestor');
  ana = await criarUsuario(agro, 'Ana', 'ana@agrolodo.com', 'consultor');
  ({ req, base, fechar } = await subirApi());
  t = await entrar(req, 'lucas@agrolodo.com');
  tAna = await entrar(req, 'ana@agrolodo.com');
  sabo = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'José Cesar Sabo' } })).corpo.id;
  marli = (await req('/cadastro/produtores', { metodo: 'POST', token: t, corpo: { nome: 'Marli Feldhaus' } })).corpo.id;
  await req('/cadastro/carteira', { metodo: 'POST', token: t, corpo: { usuarioId: ana, produtorId: sabo } });
});
after(async () => { usarProvedor(null); await fechar(); await encerrar(); });

test('arquivo do Plaud: tira numeração, tempo e falante, e lê', async () => {
  assert.equal(limparTranscricao('1\n00:00:01,000 --> 00:00:04,000\nSpeaker 1: Vendi 200 sc FS695 pro Sabo.\n\n2\n00:00:05,000 --> 00:00:07,000\nSpeaker 2: Ótimo.'),
    'Vendi 200 sc FS695 pro Sabo.\nÓtimo.');
  const r = await enviar(`/registro/arquivo?safra=${encodeURIComponent(S)}&nome=reuniao.srt`, '1\n00:00:01,000 --> 00:00:04,000\nSpeaker 1: Vendi 200 sc FS695 pro Sabo.\n', 'text/plain');
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  assert.equal(r.corpo.registro.origem, 'arquivo');
  assert.equal(r.corpo.registro.arquivo, 'reuniao.srt');
  assert.equal(r.corpo.propostas[0].tipo, 'venda');
  assert.equal(r.corpo.propostas[0].dados.sacas, 200);
});

test('áudio: sem IA fica guardado aguardando; com IA transcreve na hora; "ler pendentes" transcreve os guardados', async () => {
  usarProvedor(null);
  const sem = await enviar(`/registro/audio?safra=${encodeURIComponent(S)}`, Buffer.from('OggS-falso'), 'audio/ogg', tAna);
  assert.equal(sem.status, 201, JSON.stringify(sem.corpo));
  assert.equal(sem.corpo.registro.situacao, 'aguardando_transcricao');
  assert.ok(sem.corpo.registro.midiaId);
  assert.equal((await enviar(`/registro/audio?safra=${encodeURIComponent(S)}`, Buffer.from('x'), 'text/plain')).status, 400);
  usarProvedor({ transcrever: async (bytes, mime) => { assert.equal(mime, 'audio/ogg'); return 'Amanhã ligar para o Sabo.'; }, ler: async () => [{ tipo: 'tarefa', trecho: 'Amanhã ligar para o Sabo', cliente: 'Sabo', data: '2026-12-10', tipoTarefa: 'ligacao', confianca: 0.9 }] });
  const com = await enviar(`/registro/audio?safra=${encodeURIComponent(S)}`, Buffer.from('OggS-falso'), 'audio/ogg', tAna);
  assert.equal(com.status, 201, JSON.stringify(com.corpo));
  assert.equal(com.corpo.registro.origem, 'audio');
  assert.equal(com.corpo.registro.texto, 'Amanhã ligar para o Sabo.');
  assert.equal(com.corpo.propostas[0].dados.produtorId, sabo);
  const lp = await req('/registro/pendentes/ler', { metodo: 'POST', token: tAna });
  assert.equal(lp.status, 200, JSON.stringify(lp.corpo));
  assert.equal(lp.corpo.lidos, 1);
  usarProvedor(null);
});

test('áudio aguardando transcrição: transcrever à mão vira registro lido', async () => {
  const { rows: [u] } = await dono.query(`select id from usuario where email = 'ana@agrolodo.com'`);
  const { rows: [r] } = await dono.query(`insert into registro (tenant_id, safra, texto, leitor, origem, situacao, criado_por) values ($1, $2, null, 'nenhum', 'audio', 'aguardando_transcricao', $3) returning id`, [agro, S, u.id]);
  const lista = (await req(`/registro?safra=${encodeURIComponent(S)}`, { token: tAna })).corpo;
  assert.equal(lista.find((x) => x.id === r.id).situacao, 'aguardando_transcricao');
  assert.equal((await req('/registro/pendentes/ler', { metodo: 'POST', token: tAna })).status, 409);
  const m = await req(`/registro/${r.id}/transcricao`, { metodo: 'POST', token: tAna, corpo: { texto: 'Visitei o Sabo.' } });
  assert.equal(m.status, 200, JSON.stringify(m.corpo));
  assert.equal(m.corpo.registro.situacao, 'lido');
  assert.equal(m.corpo.propostas[0].tipo, 'visita');
  assert.equal((await req(`/registro/${r.id}/transcricao`, { metodo: 'POST', token: tAna, corpo: { texto: 'de novo' } })).status, 409);
});

test('assistente: desligado sem IA; com IA usa ferramentas na carteira de quem pergunta e só propõe', async () => {
  assert.equal((await req('/registro/estado', { token: t })).corpo.assistente.ligado, false);
  assert.equal((await req('/registro/assistente', { metodo: 'POST', token: tAna, corpo: { safra: S, pergunta: 'oi' } })).status, 409);
  const vistos = [];
  usarProvedor({
    conversar: async ({ mensagens, ferramentas }) => {
      assert.ok(ferramentas.some((f) => f.nome === 'propor'));
      const ult = mensagens.at(-1);
      if (ult.papel === 'usuario') return { chamadas: [{ nome: 'buscar_clientes', args: { nome: 'feldhaus' } }, { nome: 'buscar_clientes', args: { nome: 'sabo' } }] };
      if (ult.papel === 'ferramenta' && ult.resultados[0].nome === 'buscar_clientes') {
        vistos.push(...ult.resultados.map((x) => x.resultado));
        return { chamadas: [{ nome: 'propor', args: { tipo: 'tarefa', produtorId: sabo, titulo: 'Levar proposta FS695', venceEm: '2026-12-11' } }] };
      }
      return { texto: 'Propus uma tarefa para o Sabo; aprove em Aprovações.' };
    },
  });
  const r = await req('/registro/assistente', { metodo: 'POST', token: tAna, corpo: { safra: S, pergunta: 'Marca uma tarefa pro Sabo levar a proposta' } });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  assert.deepEqual(vistos, [[], [{ id: sabo, nome: 'José Cesar Sabo' }]]);   // Marli é fora da carteira da Ana
  assert.equal(r.corpo.propostas.length, 1);
  assert.match(r.corpo.resposta, /aprove/);
  assert.equal((await req('/agenda/tarefas?status=abertas', { token: tAna })).corpo.length, 0);
  const pend = (await req('/registro/propostas', { token: tAna })).corpo.find((p) => p.leitor === 'assistente');
  assert.equal((await req(`/registro/propostas/${pend.id}/aprovar`, { metodo: 'POST', token: tAna })).status, 200);
  assert.equal((await req('/agenda/tarefas?status=abertas', { token: tAna })).corpo[0].titulo, 'Levar proposta FS695');
  const seg = await req('/registro/assistente', { metodo: 'POST', token: t, corpo: { safra: S, pergunta: 'e agora?', conversaId: r.corpo.conversaId } });
  assert.equal(seg.status, 404);
  usarProvedor(null);
});
