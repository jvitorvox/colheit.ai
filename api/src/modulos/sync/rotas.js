import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Sincronização central: lote do aparelho, pacote para trabalhar sem sinal,
// painel de aparelhos e a fila de conflitos.
export const rotasSync = Router();
rotasSync.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));

rotasSync.get('/tipos', r(() => servico.tipos()));
rotasSync.post('/lote', r((req) => servico.receberLote(req.ctx, req.body ?? {})));
rotasSync.get('/pacote', r((req) => servico.pacote(req.ctx, req.query)));
rotasSync.get('/painel', r((req) => servico.painel(req.ctx)));
rotasSync.post('/itens/:id/resolver', r((req) => servico.resolver(req.ctx, req.params.id, req.body ?? {})));
