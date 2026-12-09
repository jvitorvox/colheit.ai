import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Busca, sino, preferências do menu e "atualizar tudo".
export const rotasTransversal = Router();
rotasTransversal.use(identificar, soEmpresa);
const r = (fn) => rota(async (req, res) => res.json(await fn(req)));

rotasTransversal.get('/busca', r((req) => servico.buscar(req.ctx, req.query)));
rotasTransversal.get('/notificacoes', r((req) => servico.notificacoes(req.ctx, req.query)));
rotasTransversal.post('/notificacoes/lidas', r((req) => servico.marcarLidas(req.ctx, req.body ?? {})));
rotasTransversal.get('/preferencias', r((req) => servico.preferencias(req.ctx)));
rotasTransversal.put('/preferencias', r((req) => servico.gravarPreferencias(req.ctx, req.body ?? {})));
rotasTransversal.post('/atualizar', r((req) => servico.atualizarTudo(req.ctx, req.body ?? {})));
