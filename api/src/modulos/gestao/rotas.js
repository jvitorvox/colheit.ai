import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as gestao from './service.js';
import * as promotor from '../promotor/service.js';
import * as mercado from '../mercado/service.js';

// Gestão: equipe e custos, comissão, rentabilidade, promotor e mercado.
const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

export const rotasGestao = Router();
rotasGestao.use(identificar, soEmpresa);
rotasGestao.get('/equipe', r((req) => gestao.equipe(req.ctx)));
rotasGestao.post('/equipe', criado((req) => gestao.criarColaborador(req.ctx, req.body ?? {})));
rotasGestao.patch('/equipe/:id', r((req) => gestao.atualizarColaborador(req.ctx, req.params.id, req.body ?? {})));
rotasGestao.post('/equipe/:id/custos', criado((req) => gestao.adicionarCusto(req.ctx, req.params.id, req.body ?? {})));
rotasGestao.patch('/custos/:id', r((req) => gestao.atualizarCusto(req.ctx, req.params.id, req.body ?? {})));
rotasGestao.delete('/custos/:id', r((req) => gestao.removerCusto(req.ctx, req.params.id)));
rotasGestao.get('/comissao/regras', r((req) => gestao.regrasComissao(req.ctx, req.query)));
rotasGestao.post('/comissao/regras', criado((req) => gestao.criarRegraComissao(req.ctx, req.body ?? {})));
rotasGestao.delete('/comissao/regras/:id', r((req) => gestao.desativarRegraComissao(req.ctx, req.params.id)));
rotasGestao.get('/comissao', r((req) => gestao.comissao(req.ctx, req.query)));
rotasGestao.get('/rentabilidade', r((req) => gestao.rentabilidade(req.ctx, req.query)));

export const rotasPromotor = Router();
rotasPromotor.use(identificar, soEmpresa);
rotasPromotor.get('/indicadores', r(() => promotor.INDICADORES));
rotasPromotor.get('/', r((req) => promotor.painel(req.ctx, req.query)));
rotasPromotor.get('/equipe', r((req) => promotor.equipe(req.ctx, req.query)));
rotasPromotor.put('/metas', r((req) => promotor.definirMeta(req.ctx, req.body ?? {})));
rotasPromotor.get('/lancamentos', r((req) => promotor.lancamentos(req.ctx, req.query)));
rotasPromotor.post('/lancamentos', criado((req) => promotor.lancar(req.ctx, req.body ?? {})));
rotasPromotor.patch('/usuarios/:id/valores', r((req) => promotor.mudarVeValores(req.ctx, req.params.id, req.body ?? {})));

export const rotasMercado = Router();
rotasMercado.use(identificar, soEmpresa);
rotasMercado.get('/', r((req) => mercado.mercado(req.ctx, req.query)));
