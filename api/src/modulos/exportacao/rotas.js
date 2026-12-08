import express, { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Exportações em .xlsx e o modelo oficial do Raio-X.
export const rotasExportacao = Router();
rotasExportacao.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const arquivo = (fn) => rota(async (req, res) => {
  const { arquivo: nome, buf, resumo } = await fn(req);
  res.set('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('content-disposition', `attachment; filename="${nome}"`);
  if (resumo) res.set('x-resumo', encodeURIComponent(JSON.stringify(resumo)));
  res.send(buf);
});

rotasExportacao.get('/', r((req) => servico.historico(req.ctx)));
rotasExportacao.get('/carteira.xlsx', arquivo((req) => servico.carteira(req.ctx, req.query)));
rotasExportacao.get('/gd.xlsx', arquivo((req) => servico.planilhaGd(req.ctx, req.query)));
rotasExportacao.get('/raio-x/modelo', r((req) => servico.modelo(req.ctx)));
rotasExportacao.put('/raio-x/modelo', express.raw({ type: '*/*', limit: '20mb' }), r((req) => servico.guardarModelo(req.ctx, Buffer.isBuffer(req.body) ? req.body : null, req.query)));
rotasExportacao.get('/raio-x.xlsx', arquivo((req) => servico.raioX(req.ctx, req.query)));
