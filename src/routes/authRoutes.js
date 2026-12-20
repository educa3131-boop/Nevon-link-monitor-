'use strict';

/** Rotas de autenticação: login, logout e informação de sessão. */
const express = require('express');

function createAuthRoutes({ auth, loginLimiter, limits, loginRateLimit }) {
  const router = express.Router();

  router.post('/login', loginRateLimit || ((req, res, next) => next()), (req, res) => {
    const ip = req.ip || 'desconhecido';
    const gate = loginLimiter.check(ip);
    if (!gate.allowed) {
      res.setHeader('Retry-After', String(gate.retryAfter));
      return res.status(429).json({
        error: `Demasiadas tentativas. Tente novamente dentro de ${gate.retryAfter}s.`,
        retryAfter: gate.retryAfter,
      });
    }
    const password = req.body && req.body.password;
    if (!auth.checkPassword(password)) {
      loginLimiter.fail(ip);
      return res.status(401).json({ error: 'Palavra-passe inválida.' });
    }
    loginLimiter.success(ip);
    const session = auth.createSession();
    res.cookie(auth.cookieName(), session.token, auth.cookieOptions());
    return res.json({
      ok: true,
      csrfToken: session.csrf,
      expiresAt: session.expiresAt,
    });
  });

  router.post('/logout', (req, res) => {
    res.clearCookie(auth.cookieName(), { path: '/' });
    return res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    const token = auth.readCookie(req);
    const session = token ? auth.verifyToken(token) : null;
    if (!session) {
      return res.json({ authenticated: false });
    }
    return res.json({
      authenticated: true,
      csrfToken: session.csrf,
      expiresAt: new Date(session.exp).toISOString(),
      limits: {
        maxLinks: limits.maxLinks,
        maxRequestsPerTest: limits.maxRequestsPerTest,
        maxConcurrency: limits.maxConcurrency,
        maxDurationSec: limits.maxDurationSec,
        maxIntervalMs: limits.maxIntervalMs,
        maxTimeoutMs: limits.maxTimeoutMs,
        maxTestsPerHour: limits.maxTestsPerHour,
        cooldownBetweenTestsMs: limits.cooldownBetweenTestsMs,
        maxHistoryEntries: limits.maxHistoryEntries,
      },
    });
  });

  return router;
}

module.exports = { createAuthRoutes };
