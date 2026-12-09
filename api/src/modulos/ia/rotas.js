import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import express from 'express';
import * as servico from './service.js';
import * as assistente from './assistente.js';

// Registro (texto livre → propostas) e Aprovações.
export const rotasRegistro = Router();
rotasRegistro.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));

rotasRegistro.get('/estado', r(() => ({ ...servico.estado(), assistente: assistente.estadoAssistente() })));
rotasRegistro.post('/audio', express.raw({ type: 'audio/*', limit: '25mb' }), rota(async (req, res) => res.status(201).json(await servico.registrarAudio(req.ctx, req.body, { mime: req.get('content-type'), safra: req.query.safra }))));
rotasRegistro.post('/arquivo', express.raw({ type: () => true, limit: '2mb' }), rota(async (req, res) => res.status(201).json(await servico.registrarArquivo(req.ctx, req.body, { safra: req.query.safra, nome: req.query.nome }))));
rotasRegistro.post('/pendentes/ler', r((req) => servico.lerPendentes(req.ctx)));
rotasRegistro.post('/:id/transcricao', r((req) => servico.transcreverAMao(req.ctx, req.params.id, req.body ?? {})));
rotasRegistro.post('/assistente', r((req) => assistente.perguntar(req.ctx, req.body ?? {})));
rotasRegistro.get('/', r((req) => servico.listarRegistros(req.ctx, req.query)));
rotasRegistro.post('/', rota(async (req, res) => res.status(201).json(await servico.registrar(req.ctx, req.body ?? {}))));
rotasRegistro.get('/propostas', r((req) => servico.listarPropostas(req.ctx, req.query)));
rotasRegistro.post('/propostas/:id/aprovar', r((req) => servico.aprovar(req.ctx, req.params.id, req.body ?? {})));
rotasRegistro.post('/propostas/:id/rejeitar', r((req) => servico.rejeitar(req.ctx, req.params.id, req.body ?? {})));
rotasRegistro.get('/aprovacoes', r((req) => servico.aprovacoes(req.ctx, req.query)));
