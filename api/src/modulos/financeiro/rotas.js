import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Financeiro da franquia: contraprestação, caixa, recebimentos e despesas.
export const rotasFinanceiro = Router();
rotasFinanceiro.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasFinanceiro.get('/contraprestacao', r((req) => servico.contraprestacao(req.ctx, req.query)));
rotasFinanceiro.put('/contraprestacao/componentes/:codigo', r((req) => servico.mudarComponente(req.ctx, req.params.codigo, req.body ?? {})));
rotasFinanceiro.get('/caixa', r((req) => servico.caixa(req.ctx, req.query)));
rotasFinanceiro.post('/recebimentos', criado((req) => servico.lancarRecebimento(req.ctx, req.body ?? {})));
rotasFinanceiro.post('/recebimentos/:id/cancelar', r((req) => servico.cancelarRecebimento(req.ctx, req.params.id, req.body ?? {})));
rotasFinanceiro.post('/despesas', criado((req) => servico.lancarDespesa(req.ctx, req.body ?? {})));
rotasFinanceiro.patch('/despesas/:id', r((req) => servico.atualizarDespesa(req.ctx, req.params.id, req.body ?? {})));
rotasFinanceiro.post('/despesas/:id/cancelar', r((req) => servico.cancelarDespesa(req.ctx, req.params.id, req.body ?? {})));
