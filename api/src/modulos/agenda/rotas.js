import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Agenda Mestre, Central do Dia e lixeira.
export const rotasAgenda = Router();
rotasAgenda.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasAgenda.get('/central', r((req) => servico.central(req.ctx, req.query)));
rotasAgenda.get('/tarefas', r((req) => servico.listar(req.ctx, req.query)));
rotasAgenda.post('/tarefas', criado((req) => servico.criar(req.ctx, req.body ?? {})));
rotasAgenda.get('/tarefas/:id', r((req) => servico.obter(req.ctx, req.params.id)));
rotasAgenda.patch('/tarefas/:id', r((req) => servico.atualizar(req.ctx, req.params.id, req.body ?? {})));
rotasAgenda.post('/tarefas/:id/checkin', r((req) => servico.checkin(req.ctx, req.params.id, req.body ?? {})));
rotasAgenda.post('/tarefas/:id/concluir', r((req) => servico.concluir(req.ctx, req.params.id, req.body ?? {})));
rotasAgenda.post('/tarefas/:id/cancelar', r((req) => servico.cancelar(req.ctx, req.params.id, req.body ?? {})));
rotasAgenda.get('/lixeira', r((req) => servico.lixeira(req.ctx)));
rotasAgenda.post('/lixeira/:tipo/:id/restaurar', r((req) => servico.restaurar(req.ctx, req.params.tipo, req.params.id)));
