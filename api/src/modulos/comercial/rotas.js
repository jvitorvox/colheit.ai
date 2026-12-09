import { Router } from 'express';
import { rota } from '../../http/erros.js';
import { identificar, soEmpresa } from '../../http/identificar.js';
import * as servico from './service.js';

// Camada comercial inteira: nenhuma tabela daqui tem política de produtor, e a
// sessão do portal não entra.
export const rotasComercial = Router();
rotasComercial.use(identificar, soEmpresa);

const r = (fn) => rota(async (req, res) => res.json(await fn(req)));
const criado = (fn) => rota(async (req, res) => res.status(201).json(await fn(req)));

rotasComercial.get('/parceiros', r((req) => servico.listarParceiros(req.ctx, req.query)));
rotasComercial.post('/parceiros', criado((req) => servico.criarParceiro(req.ctx, req.body ?? {})));

rotasComercial.get('/estagios', r((req) => servico.estagios(req.ctx)));
rotasComercial.get('/negocios', r((req) => servico.listarNegocios(req.ctx, req.query)));
rotasComercial.post('/negocios', criado((req) => servico.abrirNegocio(req.ctx, req.body ?? {})));
rotasComercial.get('/negocios/:id', r((req) => servico.buscarNegocio(req.ctx, req.params.id)));
rotasComercial.patch('/negocios/:id', r((req) => servico.atualizarNegocio(req.ctx, req.params.id, req.body ?? {})));
rotasComercial.post('/negocios/:id/vincular', r((req) => servico.vincular(req.ctx, req.params.id, req.body ?? {})));
rotasComercial.post('/negocios/:id/manter-saldo', criado((req) => servico.manterSaldo(req.ctx, req.params.id)));

rotasComercial.get('/movimentacoes', r((req) => servico.listarMovimentacoes(req.ctx, req.query)));
rotasComercial.post('/movimentacoes', criado((req) => servico.lancar(req.ctx, req.body ?? {})));
rotasComercial.post('/movimentacoes/:id/cancelar', r((req) => servico.cancelar(req.ctx, req.params.id, req.body ?? {})));

rotasComercial.get('/carteira', r((req) => servico.carteira(req.ctx, req.query)));
rotasComercial.get('/ajustes', r((req) => servico.ajustes(req.ctx, req.query)));
rotasComercial.post('/ajustes/descartar', r((req) => servico.descartarAjuste(req.ctx, req.body ?? {})));

rotasComercial.get('/regras', r((req) => servico.regras(req.ctx, req.query.safra)));
rotasComercial.put('/regras/:chave', r((req) => servico.mudarRegra(req.ctx, req.body?.safra, req.params.chave, req.body ?? {})));

rotasComercial.get('/vendedores', r((req) => servico.listarVendedores(req.ctx, req.query.parceiroId)));
rotasComercial.post('/parceiros/:id/vendedores', criado((req) => servico.criarVendedor(req.ctx, req.params.id, req.body ?? {})));
rotasComercial.get('/canais', r((req) => servico.resumoCanais(req.ctx, req.query)));
rotasComercial.get('/produtos', r((req) => servico.posicaoProdutos(req.ctx, req.query)));

rotasComercial.post('/lancamentos', criado((req) => servico.lancarFormulario(req.ctx, req.body ?? {})));
rotasComercial.get('/negocios-compativeis', r((req) => servico.compativeis(req.ctx, req.query)));
rotasComercial.post('/negocios/:id/nao-relacionar', r((req) => servico.naoRelacionar(req.ctx, req.params.id, req.body ?? {})));
rotasComercial.get('/pedidos-manuais', r((req) => servico.listarPedidos(req.ctx, req.query)));
rotasComercial.post('/pedidos-manuais', criado((req) => servico.lancarPedido(req.ctx, req.body ?? {})));
rotasComercial.patch('/pedidos-manuais/:id', r((req) => servico.atualizarPedido(req.ctx, req.params.id, req.body ?? {})));
