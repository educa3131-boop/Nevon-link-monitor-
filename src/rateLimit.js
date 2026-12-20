'use strict';

/**
 * Limitação de taxa em memória (janela deslizante simplificada por IP).
 */
function createRateLimiter({ windowMs, max, name = 'api' }) {
  const hits = new Map(); // ip -> {count, resetAt}

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(ip);
    }
  }, windowMs);
  if (timer.unref) timer.unref();

  return function rateLimit(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress || 'desconhecido';
    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: `Limite de pedidos excedido (${name}). Tente novamente dentro de ${retryAfter}s.`,
        retryAfter,
      });
    }
    return next();
  };
}

module.exports = { createRateLimiter };
