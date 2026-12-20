'use strict';

/**
 * Estado dos servidores/links, actualizado pela monitorização programada
 * (por omissão a cada 3 minutos). Persistido em status.json.
 */

class StatusStore {
  constructor({ store }) {
    this._store = store;
  }

  get() {
    return structuredClone(this._store.get());
  }

  linkStatus(linkId) {
    return this._store.get().links?.[linkId] || null;
  }

  async recordCheck(linkId, result) {
    const data = this._store.get();
    const prev = data.links?.[linkId] || {
      checks: 0,
      failures: 0,
      avgLatencyMs: null,
    };
    const checks = prev.checks + 1;
    const failures = prev.failures + (result.ok ? 0 : 1);
    let avgLatencyMs = prev.avgLatencyMs;
    if (result.ok && typeof result.latencyMs === 'number') {
      avgLatencyMs =
        avgLatencyMs === null
          ? result.latencyMs
          : Math.round((avgLatencyMs * 0.7 + result.latencyMs * 0.3) * 10) / 10;
    }
    data.links = data.links || {};
    data.links[linkId] = {
      lastCheckedAt: new Date().toISOString(),
      ok: Boolean(result.ok),
      httpStatus: result.status || 0,
      latencyMs: typeof result.latencyMs === 'number' ? result.latencyMs : null,
      error: result.error || null,
      checks,
      failures,
      avgLatencyMs,
    };
    await this._store.save(data);
    return data.links[linkId];
  }

  async removeLink(linkId) {
    const data = this._store.get();
    if (data.links && data.links[linkId]) {
      delete data.links[linkId];
      await this._store.save(data);
    }
  }
}

module.exports = { StatusStore };
