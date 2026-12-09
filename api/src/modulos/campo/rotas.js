import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Agro Field no caderno: ensaios e análises de solo.
export const rotasCampo = Router();
rotasCampo.use(identificar, soEmpresa);
const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasCampo.get('/talhoes', r((req) => servico.talhoes(req.ctx, req.query)));
rotasCampo.get('/ensaios', r((req) => servico.ensaios(req.ctx, req.query)));
rotasCampo.post('/ensaios', criado((req) => servico.criarEnsaio(req.ctx, req.body ?? {})));
rotasCampo.patch('/ensaios/:id', r((req) => servico.atualizarEnsaio(req.ctx, req.params.id, req.body ?? {})));
rotasCampo.get('/solo', r((req) => servico.analises(req.ctx, req.query)));
rotasCampo.post('/solo', criado((req) => servico.registrarAnalise(req.ctx, req.body ?? {})));
rotasCampo.delete('/solo/:id', r((req) => servico.removerAnalise(req.ctx, req.params.id)));
