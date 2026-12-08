import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Estoque de canal e estoque próprio da franquia.
export const rotasEstoque = Router();
rotasEstoque.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasEstoque.get('/canal', r((req) => servico.posicaoCanais(req.ctx, req.query)));
rotasEstoque.get('/canal/entradas', r((req) => servico.entradasCanal(req.ctx, req.query)));
rotasEstoque.post('/canal/entradas', criado((req) => servico.criarEntradaCanal(req.ctx, req.body ?? {})));
rotasEstoque.post('/canal/entradas/do-pedido/:pedidoCiaId', criado((req) => servico.entradaDoPedido(req.ctx, req.params.pedidoCiaId)));
rotasEstoque.post('/canal/entradas/:id/cancelar', r((req) => servico.cancelarEntradaCanal(req.ctx, req.params.id, req.body ?? {})));
rotasEstoque.get('/proprio', r((req) => servico.estoqueProprio(req.ctx, req.query)));
rotasEstoque.post('/proprio/aquisicoes', criado((req) => servico.criarAquisicao(req.ctx, req.body ?? {})));
rotasEstoque.patch('/proprio/aquisicoes/:id', r((req) => servico.atualizarAquisicao(req.ctx, req.params.id, req.body ?? {})));
rotasEstoque.post('/proprio/aquisicoes/:id/cancelar', r((req) => servico.cancelarAquisicao(req.ctx, req.params.id, req.body ?? {})));
rotasEstoque.post('/proprio/vinculos', criado((req) => servico.vincular(req.ctx, req.body ?? {})));
rotasEstoque.delete('/proprio/vinculos/:id', r((req) => servico.desvincular(req.ctx, req.params.id)));
