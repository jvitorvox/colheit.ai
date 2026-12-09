import express, { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// O oficial da companhia: pedido SAP, faturamento, crédito e NF.
export const rotasOficial = Router();
rotasOficial.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasOficial.get('/pedidos', r((req) => servico.listarPedidos(req.ctx, req.query)));
rotasOficial.get('/pedidos/:id', r((req) => servico.buscarPedido(req.ctx, req.params.id)));
rotasOficial.post('/pedidos/:id/conciliar', r((req) => servico.conciliar(req.ctx, req.params.id, req.body ?? {})));
rotasOficial.get('/faturamento', r((req) => servico.faturamento(req.ctx, req.query)));
rotasOficial.get('/credito', r((req) => servico.funilCredito(req.ctx, req.query)));
rotasOficial.get('/credito/:produtorId', r((req) => servico.historicoCredito(req.ctx, req.params.produtorId, req.query)));
rotasOficial.patch('/credito/:produtorId', r((req) => servico.mudarCredito(req.ctx, req.params.produtorId, req.body ?? {})));
rotasOficial.get('/notas', r((req) => servico.listarNotas(req.ctx, req.query)));
rotasOficial.post('/notas', criado((req) => servico.lancarNota(req.ctx, req.body ?? {})));
rotasOficial.post('/notas/arquivo', express.raw({ type: '*/*', limit: '5mb' }),
  criado((req) => servico.anexarNota(req.ctx, req.body, { mime: req.get('content-type'), ...req.query })));
