'use strict';

/**
 * Definições operacionais persistidas em settings.json:
 * monitorização, motor de testes e agendamento autorizado.
 */
const { clamp } = require('./utils');

const DEFAULTS = {
  monitor: { enabled: true, intervalMin: 3, timeoutMs: 10000 },
  test: { totalRequests: 300, durationSec: 30, concurrency: 10, intervalMs: 100, timeoutMs: 5000 },
  schedule: { enabled: false, intervalMin: 60, authorized: false },
};

class SettingsStore {
  constructor({ store, limits }) {
    this._store = store;
    this._limits = limits;
  }

  get() {
    return structuredClone(this._store.get());
  }

  async update(patch) {
    const cur = this._store.get();
    const limits = this._limits;

    if (patch.monitor && typeof patch.monitor === 'object') {
      const m = patch.monitor;
      if (m.enabled !== undefined) cur.monitor.enabled = Boolean(m.enabled);
      if (m.intervalMin !== undefined) {
        cur.monitor.intervalMin = clamp(
          Math.round(Number(m.intervalMin) || DEFAULTS.monitor.intervalMin),
          limits.monitorMinIntervalMin,
          limits.monitorMaxIntervalMin
        );
      }
      if (m.timeoutMs !== undefined) {
        cur.monitor.timeoutMs = clamp(
          Math.round(Number(m.timeoutMs) || DEFAULTS.monitor.timeoutMs),
          limits.minTimeoutMs,
          limits.maxTimeoutMs
        );
      }
    }

    if (patch.test && typeof patch.test === 'object') {
      const t = patch.test;
      if (t.totalRequests !== undefined) {
        cur.test.totalRequests = clamp(
          Math.round(Number(t.totalRequests) || DEFAULTS.test.totalRequests),
          limits.minRequestsPerTest,
          limits.maxRequestsPerTest
        );
      }
      if (t.durationSec !== undefined) {
        cur.test.durationSec = clamp(
          Math.round(Number(t.durationSec) || 0),
          limits.minDurationSec,
          limits.maxDurationSec
        );
      }
      if (t.concurrency !== undefined) {
        cur.test.concurrency = clamp(
          Math.round(Number(t.concurrency) || DEFAULTS.test.concurrency),
          limits.minConcurrency,
          limits.maxConcurrency
        );
      }
      if (t.intervalMs !== undefined) {
        cur.test.intervalMs = clamp(
          Math.round(Number(t.intervalMs) || 0),
          limits.minIntervalMs,
          limits.maxIntervalMs
        );
      }
      if (t.timeoutMs !== undefined) {
        cur.test.timeoutMs = clamp(
          Math.round(Number(t.timeoutMs) || DEFAULTS.test.timeoutMs),
          limits.minTimeoutMs,
          limits.maxTimeoutMs
        );
      }
    }

    if (patch.schedule && typeof patch.schedule === 'object') {
      const s = patch.schedule;
      if (s.enabled !== undefined) cur.schedule.enabled = Boolean(s.enabled);
      if (s.authorized !== undefined) cur.schedule.authorized = Boolean(s.authorized);
      if (s.intervalMin !== undefined) {
        cur.schedule.intervalMin = clamp(
          Math.round(Number(s.intervalMin) || DEFAULTS.schedule.intervalMin),
          limits.scheduleMinIntervalMin,
          limits.scheduleMaxIntervalMin
        );
      }
    }

    await this._store.save(cur);
    return this.get();
  }
}

module.exports = { SettingsStore, DEFAULTS: DEFAULTS };
