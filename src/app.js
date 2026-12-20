'use strict';

/**
 * Aplicação Express: middleware de segurança, API JSON e interface web.
 */
const path = require('node:path');
const express = require('express');

const { createRateLimiter } = require('./rateLimit');
const { createAuthRoutes } = require('./routes/authRoutes');
const { createLinkRoutes } = require('./routes/linkRoutes');
const { createTestRoutes } = require('./routes/testRoutes');
const { createHistoryRoutes } = require('./routes/historyRoutes');
const { createStatusRoutes } = require('./routes/statusRoutes');
const { createSettingsRoutes } = require('./routes/settingsRoutes');

function createApp(ctx) {
  const { config, auth, loginLimiter, linkStore, statusStore, settingsStore, testEngine, monitor, historyStore } = ctx;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render termina HTTPS num proxy

  // Cabeçalhos de segurança
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    if (req.path.startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.use(express.json({ limit: '256kb' }));

  // Limitação de taxa global da API
  const apiLimiter = createRateLimiter({
    windowMs: config.limits.apiWindowMs,
    max: config.limits.apiMaxRequests,
    name: 'api',
  });
  const loginLimiterMw = createRateLimiter({
    windowMs: config.limits.loginWindowMs,
    max: config.limits.loginMaxAttempts,
    name: 'login',
  });

  // API
  const api = express.Router();
  api.use(
    '/auth',
    createAuthRoutes({ auth, loginLimiter, limits: config.limits, loginRateLimit: loginLimiterMw })
  );

  const requireAuth = auth.middleware();
  const requireCsrf = auth.csrfProtection();

  // Mutações exigem sessão válida + token CSRF (antes de chegar às rotas)
  const mutating = (req, res, next) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    return requireCsrf(req, res, next);
  };

  api.use('/links', requireAuth, mutating, createLinkRoutes({ linkStore, statusStore }));
  api.use('/test', requireAuth, mutating, createTestRoutes({ testEngine, settingsStore }));
  api.use('/history', requireAuth, mutating, createHistoryRoutes({ historyStore }));
  api.use('/status', requireAuth, mutating, createStatusRoutes({ linkStore, statusStore, monitor }));
  api.use('/settings', requireAuth, mutating, createSettingsRoutes({ settingsStore, monitor, limits: config.limits }));

  api.use((req, res) => res.status(404).json({ error: 'Endpoint não encontrado.' }));

  app.use('/api', apiLimiter, api);

  // Interface web (ficheiros estáticos)
  const publicDir = path.join(config.projectRoot, 'public');
  app.use(express.static(publicDir, { extensions: ['html'] }));

  // Fallback: qualquer outra rota serve a aplicação
  app.get('*', (req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  // Tratamento de erros (JSON inválido, etc.)
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Corpo JSON inválido.' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Pedido demasiado grande.' });
    }
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  });

  return app;
}

module.exports = { createApp };
