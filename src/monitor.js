'use strict';

/**
 * Monitorização programada de links (por omissão a cada 3 minutos).
 * Corre no servidor, mesmo com o navegador fechado.
 * Protecção contra sobreposição: se uma verificação ainda decorre,
 * a seguinte é ignorada (sem tarefas duplicadas).
 */
const { singleRequest } = require('./httpClient');
const logger = require('./logger');

const TICK_MS = 30 * 1000; // frequência de avaliação do agendamento

class Monitor {
  constructor({ linkStore, statusStore, settingsStore, allowPrivateTargets }) {
    this._links = linkStore;
    this._status = statusStore;
    this._settings = settingsStore;
    this._allowPrivate = allowPrivateTargets;
    this._busy = false;
    this._timer = null;
    this.lastTickAt = null;
    this.lastRunAt = null;
    this.nextRunAt = null;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this._tick(), TICK_MS);
    if (this._timer.unref) this._timer.unref();
    // Primeira verificação passado um curto intervalo do arranque.
    setTimeout(() => this._tick(), 3000).unref?.();
    logger.info('Monitorização de links activa.');
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  async _tick() {
    this.lastTickAt = new Date().toISOString();
    const settings = this._settings.get();
    if (!settings.monitor.enabled) {
      this.nextRunAt = null;
      return;
    }
    const intervalMs = settings.monitor.intervalMin * 60 * 1000;
    const due = !this.lastRunAt || Date.now() - Date.parse(this.lastRunAt) >= intervalMs;
    this.nextRunAt = this.lastRunAt
      ? new Date(Date.parse(this.lastRunAt) + intervalMs).toISOString()
      : new Date().toISOString();
    if (!due) return;
    await this.runOnce();
  }

  /** Executa uma verificação imediata a todos os links activos e monitorizados. */
  async runOnce() {
    if (this._busy) {
      return { ok: false, error: 'Já existe uma verificação de monitorização em curso.' };
    }
    this._busy = true;
    this.lastRunAt = new Date().toISOString();
    try {
      const settings = this._settings.get();
      const links = this._links.list().filter((l) => l.enabled && l.monitor);
      const results = [];
      for (const link of links) {
        const res = await singleRequest(link.url, {
          timeoutMs: settings.monitor.timeoutMs,
          allowPrivate: this._allowPrivate,
        });
        const saved = await this._status.recordCheck(link.id, res);
        results.push({ linkId: link.id, name: link.name, url: link.url, ...saved });
      }
      return { ok: true, results };
    } finally {
      this._busy = false;
    }
  }

  statusSnapshot() {
    const settings = this._settings.get();
    return {
      enabled: settings.monitor.enabled,
      intervalMin: settings.monitor.intervalMin,
      timeoutMs: settings.monitor.timeoutMs,
      lastRunAt: this.lastRunAt,
      nextRunAt: this.nextRunAt,
    };
  }
}

module.exports = { Monitor };
