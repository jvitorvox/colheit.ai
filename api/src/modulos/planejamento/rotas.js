import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Portfólio em segmentos, planejamento com versões e metas em cascata.
export const rotasPlanejamento = Router();
rotasPlanejamento.use(identificar, soEmpresa);
const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasPlanejamento.get('/segmentos', r((req) => servico.segmentos(req.ctx, req.query)));
rotasPlanejamento.post('/segmentos', criado((req) => servico.criarSegmento(req.ctx, req.body ?? {})));
rotasPlanejamento.patch('/segmentos/:id', r((req) => servico.atualizarSegmento(req.ctx, req.params.id, req.body ?? {})));
rotasPlanejamento.get('/', r((req) => servico.planejamentos(req.ctx, req.query)));
rotasPlanejamento.post('/', criado((req) => servico.criarPlanejamento(req.ctx, req.body ?? {})));
rotasPlanejamento.post('/:id/vigente', r((req) => servico.tornarVigente(req.ctx, req.params.id)));
rotasPlanejamento.get('/:id/metas', r((req) => servico.metas(req.ctx, req.params.id)));
rotasPlanejamento.post('/:id/metas', criado((req) => servico.criarMeta(req.ctx, req.params.id, req.body ?? {})));
rotasPlanejamento.patch('/metas/:id', r((req) => servico.atualizarMeta(req.ctx, req.params.id, req.body ?? {})));
rotasPlanejamento.delete('/metas/:id', r((req) => servico.removerMeta(req.ctx, req.params.id)));
