'use strict';

/**
 * Agendamento opcional de testes de carga.
 * Só executa quando o administrador activa o agendamento E confirma a
 * autorização dos proprietários dos destinos (nas definições).
 * Intervalo mínimo de 15 minutos — limite de segurança contra sobrecarga.
 */
const logger = require('./logger');

const TICK_MS = 30 * 1000;

class TestScheduler {
  constructor({ settingsStore, linkStore, testEngine, limits }) {
    this._settings = settingsStore;
    this._links = linkStore;
    this._engine = testEngine;
    this._limits = limits;
    this._timer = null;
    this._busy = false;
    this.lastRunAt = null;
    this.lastSkippedReason = null;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this._tick(), TICK_MS);
    if (this._timer.unref) this._timer.unref();
    logger.info('Agendador de testes activo (inactivo até ser autorizado nas definições).');
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  async _tick() {
    if (this._busy) return; // protecção contra tarefas duplicadas
    const s = this._settings.get().schedule;
    if (!s.enabled || !s.authorized) return;

    const intervalMs = Math.max(
      this._limits.scheduleMinIntervalMin,
      s.intervalMin
    ) * 60 * 1000;
    if (this.lastRunAt && Date.now() - Date.parse(this.lastRunAt) < intervalMs) return;

    this._busy = true;
    try {
      if (this._engine.isActive()) {
        this.lastSkippedReason = 'Teste manual em execução.';
        return;
      }
      const targets = this._links.targetLinks();
      if (targets.length < 2 || targets.length > 3) {
        this.lastSkippedReason = 'São necessários 2 a 3 links activos como alvo de teste.';
        return;
      }
      const test = this._settings.get().test;
      const result = await this._engine.start(
        {
          targetIds: targets.map((l) => l.id),
          totalRequests: test.totalRequests,
          durationSec: test.durationSec,
          concurrency: test.concurrency,
          intervalMs: test.intervalMs,
          timeoutMs: test.timeoutMs,
          authorized: true,
        },
        { trigger: 'schedule' }
      );
      if (result.ok) {
        this.lastRunAt = new Date().toISOString();
        this.lastSkippedReason = null;
        logger.info('Teste agendado iniciado.');
      } else {
        this.lastSkippedReason = result.error;
      }
    } catch (e) {
      this.lastSkippedReason = e.message;
      logger.error(`Agendador: ${e.message}`);
    } finally {
      this._busy = false;
    }
  }

  statusSnapshot() {
    const s = this._settings.get().schedule;
    return {
      enabled: s.enabled,
      authorized: s.authorized,
      intervalMin: s.intervalMin,
      lastRunAt: this.lastRunAt,
      lastSkippedReason: this.lastSkippedReason,
    };
  }
}

module.exports = { TestScheduler };
