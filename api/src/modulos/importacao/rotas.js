import express, { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Central de importação: prévia, conciliação, aplicar e desfazer.
export const rotasImportacao = Router();
rotasImportacao.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasImportacao.get('/tipos', r(() => servico.tipos()));
rotasImportacao.get('/', r((req) => servico.listar(req.ctx)));
// O arquivo vem cru no corpo; tipo, safra, nome e aba vêm na query.
rotasImportacao.post('/', express.raw({ type: '*/*', limit: '8mb' }),
  criado((req) => servico.previa(req.ctx, Buffer.isBuffer(req.body) ? req.body : null, req.query)));
rotasImportacao.get('/:id', r((req) => servico.obter(req.ctx, req.params.id, req.query)));
rotasImportacao.put('/:id/linhas/:numero', r((req) => servico.resolver(req.ctx, req.params.id, req.params.numero, req.body ?? {})));
rotasImportacao.post('/:id/aplicar', r((req) => servico.aplicar(req.ctx, req.params.id)));
rotasImportacao.post('/:id/desfazer', r((req) => servico.desfazer(req.ctx, req.params.id)));
rotasImportacao.post('/:id/descartar', r((req) => servico.descartar(req.ctx, req.params.id)));
