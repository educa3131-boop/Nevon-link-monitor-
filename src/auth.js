'use strict';

/**
 * Autenticação por palavra-passe única de administrador + sessão com
 * cookie HttpOnly assinado (HMAC-SHA256) e token CSRF embutido.
 */
const crypto = require('node:crypto');

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

class AuthService {
  constructor({ password, secret, ttlMs, cookieName, secure }) {
    this._passwordHash = sha256(password);
    this._secret = secret;
    this._ttlMs = ttlMs;
    this._cookieName = cookieName;
    this._secure = secure;
  }

  /** Comparação em tempo constante (via hash SHA-256). */
  checkPassword(candidate) {
    if (typeof candidate !== 'string' || candidate.length === 0) return false;
    return crypto.timingSafeEqual(sha256(candidate), this._passwordHash);
  }

  createSession() {
    const payload = {
      sid: crypto.randomBytes(12).toString('hex'),
      csrf: crypto.randomBytes(24).toString('hex'),
      exp: Date.now() + this._ttlMs,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', this._secret).update(body).digest('base64url');
    return {
      token: `${body}.${sig}`,
      csrf: payload.csrf,
      expiresAt: new Date(payload.exp).toISOString(),
    };
  }

  verifyToken(token) {
    if (typeof token !== 'string' || !token.includes('.')) return null;
    const idx = token.lastIndexOf('.');
    const body = token.slice(0, idx);
    const sig = token.slice(idx + 1);
    if (!body || !sig) return null;
    const expect = crypto.createHmac('sha256', this._secret).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    let data;
    try {
      data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!data || !data.exp || Date.now() > data.exp) return null;
    return data;
  }

  cookieOptions() {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: this._secure,
      path: '/',
      maxAge: this._ttlMs,
    };
  }

  cookieName() {
    return this._cookieName;
  }

  /** Extrai o token da sessão a partir do header Cookie. */
  readCookie(req) {
    const header = req.headers.cookie;
    if (!header) return null;
    for (const part of header.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === this._cookieName) {
        try {
          return decodeURIComponent(rest.join('='));
        } catch {
          return rest.join('=');
        }
      }
    }
    return null;
  }

  /** Middleware: exige sessão válida. */
  middleware() {
    return (req, res, next) => {
      const token = this.readCookie(req);
      const session = token ? this.verifyToken(token) : null;
      if (!session) {
        return res.status(401).json({ error: 'Sessão inválida ou expirada. Autentique-se novamente.' });
      }
      req.session = session;
      return next();
    };
  }

  /** Middleware: exige token CSRF em métodos que alteram estado. */
  csrfProtection() {
    return (req, res, next) => {
      const method = req.method.toUpperCase();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
      if (!req.session) {
        return res.status(401).json({ error: 'Sessão inválida.' });
      }
      const header = req.get('x-csrf-token') || '';
      const a = Buffer.from(String(header));
      const b = Buffer.from(String(req.session.csrf || ''));
      if (a.length !== b.length || a.length === 0 || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({ error: 'Token CSRF inválido. Recarregue a página.' });
      }
      return next();
    };
  }
}

/** Protecção contra força bruta no endpoint de login. */
class LoginLimiter {
  constructor({ maxFailures = 5, lockMs = 15 * 60 * 1000, windowMs = 15 * 60 * 1000, maxAttempts = 10 }) {
    this.maxFailures = maxFailures;
    this.lockMs = lockMs;
    this.windowMs = windowMs;
    this.maxAttempts = maxAttempts;
    this._entries = new Map();
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [ip, e] of this._entries) {
        if (e.lockUntil <= now && e.resetAt <= now) this._entries.delete(ip);
      }
    }, 60 * 1000);
    if (timer.unref) timer.unref();
  }

  _entry(ip) {
    const now = Date.now();
    let e = this._entries.get(ip);
    if (!e || e.resetAt <= now) {
      e = { failures: 0, attempts: 0, lockUntil: 0, resetAt: now + this.windowMs };
      this._entries.set(ip, e);
    }
    return e;
  }

  check(ip) {
    const e = this._entry(ip);
    const now = Date.now();
    if (e.lockUntil > now) {
      return { allowed: false, retryAfter: Math.ceil((e.lockUntil - now) / 1000) };
    }
    if (e.attempts >= this.maxAttempts) {
      e.lockUntil = now + this.lockMs;
      return { allowed: false, retryAfter: Math.ceil(this.lockMs / 1000) };
    }
    e.attempts += 1;
    return { allowed: true };
  }

  fail(ip) {
    const e = this._entry(ip);
    e.failures += 1;
    if (e.failures >= this.maxFailures) {
      e.lockUntil = Date.now() + this.lockMs;
    }
  }

  success(ip) {
    this._entries.delete(ip);
  }
}

module.exports = { AuthService, LoginLimiter };
