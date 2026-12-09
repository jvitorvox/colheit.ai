import express, { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Conferência da carga: CRM antigo × colheit.ai, safra a safra.
export const rotasConferencia = Router();
rotasConferencia.use(identificar, soEmpresa);
const r = (fn) => rota(async (req, res) => res.json(await fn(req)));

rotasConferencia.get('/', r((req) => servico.listar(req.ctx)));
rotasConferencia.post('/', express.raw({ type: '*/*', limit: '8mb' }),
  rota(async (req, res) => res.status(201).json(await servico.conferir(req.ctx, Buffer.isBuffer(req.body) ? req.body : null, req.query))));
rotasConferencia.get('/:id', r((req) => servico.obter(req.ctx, req.params.id)));
