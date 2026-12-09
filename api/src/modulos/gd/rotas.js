import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Geração de Demanda e pós-venda (RNC).
export const rotasGd = Router();
rotasGd.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasGd.get('/', r((req) => servico.visao(req.ctx, req.query)));
rotasGd.post('/decisoes', r((req) => servico.decidir(req.ctx, req.body ?? {})));
rotasGd.put('/cortes', r((req) => servico.mudarCorte(req.ctx, req.body ?? {})));
rotasGd.get('/painel', r((req) => servico.painel(req.ctx, req.query)));
rotasGd.get('/matriz', r((req) => servico.matriz(req.ctx, req.query)));
rotasGd.put('/matriz', r((req) => servico.gravarCelula(req.ctx, req.body ?? {})));
rotasGd.get('/radar', r((req) => servico.radar(req.ctx, req.query)));
rotasGd.get('/areas', r((req) => servico.listarAreas(req.ctx, req.query)));
rotasGd.post('/areas', criado((req) => servico.criarArea(req.ctx, req.body ?? {})));
rotasGd.get('/areas/:id', r((req) => servico.fichaArea(req.ctx, req.params.id)));
rotasGd.patch('/areas/:id', r((req) => servico.atualizarArea(req.ctx, req.params.id, req.body ?? {})));
rotasGd.post('/areas/:id/avaliacoes', criado((req) => servico.avaliar(req.ctx, req.params.id, req.body ?? {})));
rotasGd.get('/rnc', r((req) => servico.listarRnc(req.ctx, req.query)));
rotasGd.post('/rnc', criado((req) => servico.abrirRnc(req.ctx, req.body ?? {})));
rotasGd.patch('/rnc/:id', r((req) => servico.atualizarRnc(req.ctx, req.params.id, req.body ?? {})));
