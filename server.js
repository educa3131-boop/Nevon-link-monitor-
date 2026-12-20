'use strict';

/**
 * Nevon Link Monitor — ponto de entrada do servidor.
 *
 * Arranque:
 *   1. Valida configuração e cria directórios de dados.
 *   2. Recupera testes interrompidos por reinícios anteriores.
 *   3. Inicia o motor de testes, a monitorização (3 min) e o agendador.
 *   4. Serve a API e a interface web.
 *
 * O trabalho corre no servidor (monitorização, testes e agendamentos),
 * mesmo com o navegador fechado.
 */
const config = require('./src/config');
const logger = require('./src/logger');
const { JsonStore, ensureDir } = require('./src/storage');
const { AuthService, LoginLimiter } = require('./src/auth');
const { LinkStore } = require('./src/linkStore');
const { SettingsStore } = require('./src/settingsStore');
const { StatusStore } = require('./src/statusStore');
const { StateStore } = require('./src/stateStore');
const { HistoryStore } = require('./src/historyStore');
const { TestEngine } = require('./src/testEngine');
const { Monitor } = require('./src/monitor');
const { TestScheduler } = require('./src/scheduler');
const { createApp } = require('./src/app');

async function main() {
  config.prepare(logger);
  await ensureDir(config.dataDir);
  logger.info(`Dados persistentes em: ${config.dataDir}`);

  // Armazenamento JSON em disco
  const linksJson = new JsonStore(`${config.dataDir}/links.json`, { links: [] });
  const settingsJson = new JsonStore(`${config.dataDir}/settings.json`, {
    monitor: { enabled: true, intervalMin: 3, timeoutMs: 10000 },
    test: { totalRequests: 300, durationSec: 30, concurrency: 10, intervalMs: 100, timeoutMs: 5000 },
    schedule: { enabled: false, intervalMin: 60, authorized: false },
  });
  const statusJson = new JsonStore(`${config.dataDir}/status.json`, { links: {} });
  const stateJson = new JsonStore(`${config.dataDir}/state.json`, {
    activeTest: null,
    lastTest: null,
    testStarts: [],
  });
  await Promise.all([linksJson.init(), settingsJson.init(), statusJson.init(), stateJson.init()]);

  const linkStore = new LinkStore({
    store: linksJson,
    maxLinks: config.limits.maxLinks,
    allowPrivateTargets: config.allowPrivateTargets,
  });
  const settingsStore = new SettingsStore({ store: settingsJson, limits: config.limits });
  const statusStore = new StatusStore({ store: statusJson });
  const stateStore = new StateStore({ store: stateJson });
  const historyStore = new HistoryStore({
    dataDir: config.dataDir,
    maxEntries: config.limits.maxHistoryEntries,
  });
  await historyStore.init();

  // Recuperação de estado após reinício
  const recovered = await historyStore.recoverInterrupted();
  if (recovered > 0) {
    logger.warn(`${recovered} execução(ões) interrompida(s) recuperada(s) do histórico.`);
  }

  const auth = new AuthService({
    password: config.adminPassword,
    secret: config.sessionSecret,
    ttlMs: config.sessionTtlMs,
    cookieName: config.cookieName,
    secure: config.secureCookies,
  });
  const loginLimiter = new LoginLimiter({
    maxFailures: 5,
    lockMs: config.limits.loginWindowMs,
    windowMs: config.limits.loginWindowMs,
    maxAttempts: config.limits.loginMaxAttempts,
  });

  const testEngine = new TestEngine({
    historyStore,
    linkStore,
    stateStore,
    limits: config.limits,
    allowPrivateTargets: config.allowPrivateTargets,
  });
  await testEngine.init();

  const monitor = new Monitor({
    linkStore,
    statusStore,
    settingsStore,
    allowPrivateTargets: config.allowPrivateTargets,
  });
  const scheduler = new TestScheduler({
    settingsStore,
    linkStore,
    testEngine,
    limits: config.limits,
  });

  const app = createApp({
    config,
    auth,
    loginLimiter,
    linkStore,
    statusStore,
    settingsStore,
    testEngine,
    monitor,
    historyStore,
  });

  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info(`Nevon Link Monitor a escutar em http://0.0.0.0:${config.port}`);
    if (config.nodeEnv === 'production' && !config.secureCookies) {
      logger.warn('SECURE_COOKIES=false em produção — use apenas atrás de HTTPS.');
    }
    if (config.allowPrivateTargets) {
      logger.warn('ALLOW_PRIVATE_TARGETS=true — bloqueio anti-SSRF desactivado (apenas para desenvolvimento).');
    }
  });

  monitor.start();
  scheduler.start();

  // Encerramento gracioso
  let closing = false;
  async function shutdown(signal) {
    if (closing) return;
    closing = true;
    logger.info(`${signal} recebido — a encerrar...`);
    monitor.stop();
    scheduler.stop();
    if (testEngine.isActive()) {
      testEngine.cancel();
      // Dá um breve intervalo para gravar os resultados parciais.
      await new Promise((r) => setTimeout(r, 1500));
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => logger.error('Promise não tratada:', e && e.message ? e.message : e));
}

main().catch((e) => {
  logger.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
