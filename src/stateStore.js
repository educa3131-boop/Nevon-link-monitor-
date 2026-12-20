'use strict';

/**
 * Estado operacional do motor (state.json):
 * teste activo (para recuperação após reinício), último teste (para repetição)
 * e histórico de arranques de teste (limite por hora).
 */

const HOUR_MS = 60 * 60 * 1000;

class StateStore {
  constructor({ store }) {
    this._store = store;
  }

  get() {
    return this._store.get();
  }

  async update(patch) {
    const next = { ...this._store.get(), ...patch };
    if (Array.isArray(next.testStarts)) {
      const cutoff = Date.now() - HOUR_MS;
      next.testStarts = next.testStarts.filter((t) => t >= cutoff).slice(-100);
    }
    await this._store.save(next);
    return next;
  }

  testsStartedInLastHour() {
    const cutoff = Date.now() - HOUR_MS;
    return (this._store.get().testStarts || []).filter((t) => t >= cutoff).length;
  }

  async recordTestStart() {
    const starts = (this._store.get().testStarts || []).filter((t) => t >= Date.now() - HOUR_MS);
    starts.push(Date.now());
    await this.update({ testStarts: starts });
  }
}

module.exports = { StateStore };
