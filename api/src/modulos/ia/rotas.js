import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Registro (texto livre → propostas) e Aprovações.
export const rotasRegistro = Router();
rotasRegistro.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));

rotasRegistro.get('/estado', r(() => servico.estado()));
rotasRegistro.get('/', r((req) => servico.listarRegistros(req.ctx, req.query)));
rotasRegistro.post('/', rota(async (req, res) => res.status(201).json(await servico.registrar(req.ctx, req.body ?? {}))));
rotasRegistro.get('/propostas', r((req) => servico.listarPropostas(req.ctx, req.query)));
rotasRegistro.post('/propostas/:id/aprovar', r((req) => servico.aprovar(req.ctx, req.params.id, req.body ?? {})));
rotasRegistro.post('/propostas/:id/rejeitar', r((req) => servico.rejeitar(req.ctx, req.params.id, req.body ?? {})));
rotasRegistro.get('/aprovacoes', r((req) => servico.aprovacoes(req.ctx, req.query)));
