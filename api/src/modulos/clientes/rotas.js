import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// A camada comercial do produtor. Área da empresa: o portal não entra.
export const rotasClientes = Router();
rotasClientes.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasClientes.get('/', r((req) => servico.listar(req.ctx, req.query)));
rotasClientes.get('/busca', r((req) => servico.buscar(req.ctx, req.query)));
rotasClientes.get('/visao-geral', r((req) => servico.visaoGeral(req.ctx, req.query)));
rotasClientes.get('/:id', r((req) => servico.ficha(req.ctx, req.params.id, req.query.safra)));
rotasClientes.patch('/:id/perfil', r((req) => servico.atualizarPerfil(req.ctx, req.params.id, req.body ?? {})));
rotasClientes.put('/:id/areas', r((req) => servico.gravarArea(req.ctx, req.params.id, req.body ?? {})));
rotasClientes.post('/:id/areas/copiar', criado((req) => servico.copiarAreas(req.ctx, req.params.id, req.body ?? {})));
rotasClientes.post('/:id/apelidos', criado((req) => servico.adicionarApelido(req.ctx, req.params.id, req.body ?? {})));
rotasClientes.delete('/:id/apelidos/:apelidoId', r((req) => servico.removerApelido(req.ctx, req.params.id, req.params.apelidoId)));
rotasClientes.put('/:id/concorrentes', r((req) => servico.gravarConcorrente(req.ctx, req.params.id, req.body ?? {})));
