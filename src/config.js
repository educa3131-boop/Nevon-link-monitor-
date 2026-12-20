'use strict';

/**
 * Configuração global da aplicação.
 * Todos os valores sensíveis vêm de variáveis de ambiente (ficheiro .env).
 */
const path = require('node:path');
const crypto = require('node:crypto');
require('dotenv').config();

const projectRoot = path.resolve(__dirname, '..');

function intEnv(name, def, min, max) {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? def : Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

const config = {
  projectRoot,
  nodeEnv: process.env.NODE_ENV || 'development',
  port: intEnv('PORT', 3000, 1, 65535),

  // Autenticação
  adminPassword: process.env.ADMIN_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  sessionTtlMs: 8 * 60 * 60 * 1000, // 8 horas
  cookieName: 'nevon_session',

  // Segurança de cookies
  secureCookies:
    process.env.SECURE_COOKIES === 'true' ||
    (process.env.SECURE_COOKIES !== 'false' && process.env.NODE_ENV === 'production'),

  // Apenas para desenvolvimento local — bloqueia SSRF quando falso.
  allowPrivateTargets: process.env.ALLOW_PRIVATE_TARGETS === 'true',

  // Armazenamento persistente em disco (JSON)
  dataDir: path.resolve(projectRoot, process.env.DATA_DIR || 'data'),

  // Limites de utilização e segurança
  limits: {
    maxLinks: 3,
    minRequestsPerTest: 1,
    maxRequestsPerTest: 1000,
    minConcurrency: 1,
    maxConcurrency: 50,
    minDurationSec: 0,
    maxDurationSec: 600,
    minIntervalMs: 0,
    maxIntervalMs: 10000,
    minTimeoutMs: 500,
    maxTimeoutMs: 30000,
    cooldownBetweenTestsMs: 15000,
    maxTestsPerHour: 12,
    maxHistoryEntries: 100,
    monitorMinIntervalMin: 1,
    monitorMaxIntervalMin: 60,
    scheduleMinIntervalMin: 15,
    scheduleMaxIntervalMin: 24 * 60,
    apiWindowMs: 60 * 1000,
    apiMaxRequests: 300,
    loginWindowMs: 15 * 60 * 1000,
    loginMaxAttempts: 10,
  },
};

/**
 * Valida e completa a configuração. Gera segredos temporários em
 * desenvolvimento; em produção exige variáveis de ambiente explícitas.
 */
function prepare(logger) {
  if (!config.adminPassword) {
    if (config.nodeEnv === 'production') {
      throw new Error(
        'ADMIN_PASSWORD é obrigatório em produção. Defina a variável de ambiente antes de iniciar o servidor.'
      );
    }
    config.adminPassword = crypto.randomBytes(12).toString('base64url');
    logger.warn(
      `ADMIN_PASSWORD não definido. Palavra-passe temporária de desenvolvimento gerada: ${config.adminPassword}`
    );
    logger.warn('Defina ADMIN_PASSWORD no ficheiro .env para sessões persistentes.');
  }
  if (!config.sessionSecret) {
    if (config.nodeEnv === 'production') {
      throw new Error(
        'SESSION_SECRET é obrigatório em produção. Defina a variável de ambiente antes de iniciar o servidor.'
      );
    }
    config.sessionSecret = crypto.randomBytes(32).toString('base64url');
    logger.warn('SESSION_SECRET não definido — foi gerado um segredo temporário (as sessões não sobrevivem a reinícios).');
  }
  return config;
}

module.exports = config;
module.exports.prepare = prepare;
