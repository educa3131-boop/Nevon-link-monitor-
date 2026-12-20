'use strict';

/**
 * Motor de testes de carga autorizados.
 *
 * - Até 1000 pedidos por execução, distribuídos de forma equilibrada
 *   por 2–3 destinos seleccionados.
 * - Concorrência, duração, intervalo entre pedidos e timeout configuráveis.
 * - Ciclo por pedido: abrir ligação → recolher resposta → medir latência →
 *   registar resultado → encerrar/libertar ligação (ver httpClient.js).
 * - Máquina de estados: idle → running ⇄ paused → completed/cancelled.
 * - Protecção contra tarefas duplicadas (um único teste activo), cooldown
 *   entre testes e limite de testes por hora.
 * - Recuperação de estado após reinício (JSONL incremental + state.json).
 */
const { sleep, genId, round, computeLatencyStats } = require('./utils');
const { singleRequest, createAgents, destroyAgents } = require('./httpClient');
const { validateTargetUrl } = require('./security');
const { buildEntry } = require('./historyStore');
const logger = require('./logger');

const ACTIVE_PHASES = new Set(['running', 'paused', 'cancelling']);

class TestEngine {
  constructor({ historyStore, linkStore, stateStore, limits, allowPrivateTargets }) {
    this._history = historyStore;
    this._links = linkStore;
    this._state = stateStore;
    this._limits = limits;
    this._allowPrivate = allowPrivateTargets;

    this._phase = 'idle';
    this._id = null;
    this._config = null;
    this._targets = null;
    this._trigger = 'manual';
    this._startedAt = null;
    this._endedAt = null;
    this._error = null;

    this._records = [];
    this._failed = 0;
    this._latencies = [];
    this._seq = 0;
    this._planned = 0;
    this._rr = -1;
    this._startMs = 0;
    this._deadline = null;

    this._paused = false;
    this._cancelled = false;
    this._resumeWaiters = [];
    this._active = new Set();
    this._agents = null;
    this._snapshotTimer = null;
    this._last = null;
    this._finalizePromise = null;
  }

  async init() {
    const st = this._state.get();
    this._last = st.lastTest || null;
    // Se ficou um teste activo sem JSONL (estado inconsistente), limpa-o.
    if (st.activeTest) {
      await this._state.update({ activeTest: null });
    }
  }

  isActive() {
    return ACTIVE_PHASES.has(this._phase);
  }

  getState() {
    const executed = this._records.length;
    const okCount = executed - this._failed;
    return {
      phase: this._phase,
      id: this._id,
      trigger: this._trigger,
      startedAt: this._startedAt,
      endedAt: this._endedAt,
      error: this._error,
      config: this._config,
      targets: this._targets
        ? this._targets.map((t) => ({
            id: t.id,
            name: t.name,
            url: t.url,
            planned: t.planned,
            executed: t.executed,
            failed: t.failed,
          }))
        : [],
      progress: {
        planned: this._planned,
        executed,
        failed: this._failed,
        remaining: Math.max(0, this._planned - executed),
        successRate: executed > 0 ? round((okCount / executed) * 100, 1) : null,
        avgLatency: computeLatencyStats(this._latencies).avg,
        elapsedMs: this._startedAt ? (this._endedAt ? Date.parse(this._endedAt) - this._startMs : Date.now() - this._startMs) : 0,
      },
      live: {
        recent: this._records.slice(-8).map((r) => ({
          i: r.i,
          target: r.target,
          status: r.status,
          latency: r.latency,
          ok: r.ok,
          error: r.error || null,
        })),
      },
      last: this._last,
    };
  }

  /** Inicia um teste manualmente. `body` contém a configuração validada. */
  async start(body, { trigger = 'manual' } = {}) {
    if (this.isActive()) {
      return { ok: false, error: 'Já existe um teste em execução. Cancele-o ou aguarde que termine.' };
    }
    if (this._finalizePromise) {
      await this._finalizePromise.catch(() => {});
    }

    // Limite de testes por hora
    if (this._state.testsStartedInLastHour() >= this._limits.maxTestsPerHour) {
      return {
        ok: false,
        error: `Limite de ${this._limits.maxTestsPerHour} testes por hora atingido. Aguarde antes de repetir.`,
      };
    }

    // Cooldown entre testes (protecção contra tarefas duplicadas)
    if (this._last && this._last.endedAt) {
      const since = Date.now() - Date.parse(this._last.endedAt);
      if (since < this._limits.cooldownBetweenTestsMs) {
        const wait = Math.ceil((this._limits.cooldownBetweenTestsMs - since) / 1000);
        return { ok: false, error: `Aguarde ${wait}s antes de iniciar outro teste (intervalo de segurança).` };
      }
    }

    // Autorização explícita obrigatória
    if (body.authorized !== true) {
      return {
        ok: false,
        error: 'É obrigatório confirmar que possui autorização dos proprietários dos destinos.',
      };
    }

    // Destinos: 2 a 3 links activos e seleccionados
    const targetIds = Array.isArray(body.targetIds) ? [...new Set(body.targetIds.map(String))] : [];
    if (targetIds.length < 2 || targetIds.length > 3) {
      return { ok: false, error: 'Seleccione entre 2 e 3 destinos para o teste de carga.' };
    }
    const targets = [];
    for (const id of targetIds) {
      const link = this._links.get(id);
      if (!link) return { ok: false, error: 'Um dos destinos seleccionados já não existe.' };
      if (!link.enabled) return { ok: false, error: `O link "${link.name}" está desactivado.` };
      const check = validateTargetUrl(link.url, { allowPrivate: this._allowPrivate });
      if (!check.ok) return { ok: false, error: `Link "${link.name}": ${check.error}` };
      targets.push({ id: link.id, name: link.name, url: link.url });
    }

    const L = this._limits;
    const cfg = {
      totalRequests: this._int(body.totalRequests, 300, L.minRequestsPerTest, L.maxRequestsPerTest),
      durationSec: this._int(body.durationSec, 30, L.minDurationSec, L.maxDurationSec),
      concurrency: this._int(body.concurrency, 10, L.minConcurrency, L.maxConcurrency),
      intervalMs: this._int(body.intervalMs, 100, L.minIntervalMs, L.maxIntervalMs),
      timeoutMs: this._int(body.timeoutMs, 5000, L.minTimeoutMs, L.maxTimeoutMs),
      authorized: true,
    };

    // Distribuição equilibrada dos pedidos pelos destinos
    const n = targets.length;
    const base = Math.floor(cfg.totalRequests / n);
    const rem = cfg.totalRequests % n;
    targets.forEach((t, i) => {
      t.planned = base + (i < rem ? 1 : 0);
      t.remaining = t.planned;
      t.executed = 0;
      t.failed = 0;
    });

    // Estado inicial
    this._phase = 'running';
    this._id = genId('test');
    this._config = cfg;
    this._targets = targets;
    this._trigger = trigger;
    this._startedAt = new Date().toISOString();
    this._endedAt = null;
    this._error = null;
    this._records = [];
    this._failed = 0;
    this._latencies = [];
    this._seq = 0;
    this._planned = cfg.totalRequests;
    this._rr = -1;
    this._startMs = Date.now();
    this._deadline = cfg.durationSec > 0 ? this._startMs + cfg.durationSec * 1000 : null;
    this._paused = false;
    this._cancelled = false;
    this._agents = createAgents(Math.min(cfg.concurrency, L.maxConcurrency));

    await this._history.beginRun({
      id: this._id,
      trigger,
      config: cfg,
      targets: targets.map((t) => ({ id: t.id, name: t.name, url: t.url, planned: t.planned })),
      startedAt: this._startedAt,
    });
    await this._state.recordTestStart();
    await this._state.update({
      activeTest: {
        id: this._id,
        startedAt: this._startedAt,
        config: cfg,
        targetIds: targets.map((t) => t.id),
      },
    });

    this._snapshotTimer = setInterval(() => {
      this._state
        .update({
          activeTest: {
            id: this._id,
            startedAt: this._startedAt,
            config: cfg,
            targetIds: targets.map((t) => t.id),
            counts: { executed: this._records.length, failed: this._failed },
          },
        })
        .catch(() => {});
    }, 5000);
    if (this._snapshotTimer.unref) this._snapshotTimer.unref();

    logger.info(
      `Teste ${this._id} iniciado (${trigger}): ${cfg.totalRequests} pedidos, ${n} destinos, concorrência ${cfg.concurrency}.`
    );

    this._runWorkers().catch((e) => {
      logger.error(`Erro no motor de testes: ${e.message}`);
    });

    return { ok: true, state: this.getState() };
  }

  pause() {
    if (this._phase !== 'running') {
      return { ok: false, error: 'Só é possível pausar um teste em execução.' };
    }
    this._paused = true;
    this._phase = 'paused';
    logger.info(`Teste ${this._id} pausado.`);
    return { ok: true, state: this.getState() };
  }

  resume() {
    if (this._phase !== 'paused') {
      return { ok: false, error: 'Não há teste pausado para retomar.' };
    }
    this._paused = false;
    this._phase = 'running';
    const waiters = this._resumeWaiters.splice(0);
    for (const w of waiters) w();
    logger.info(`Teste ${this._id} retomado.`);
    return { ok: true, state: this.getState() };
  }

  cancel() {
    if (!this.isActive()) {
      return { ok: false, error: 'Não há teste activo para cancelar.' };
    }
    this._cancelled = true;
    this._paused = false;
    this._phase = 'cancelling';
    const waiters = this._resumeWaiters.splice(0);
    for (const w of waiters) w();
    for (const req of this._active) {
      try {
        req.destroy(Object.assign(new Error('cancelado'), { code: 'ECANCELLED' }));
      } catch {
        /* ignora */
      }
    }
    logger.info(`Teste ${this._id} a ser cancelado...`);
    return { ok: true, state: this.getState() };
  }

  /** Repete o último teste com a mesma configuração. */
  async repeat() {
    if (this.isActive()) {
      return { ok: false, error: 'Já existe um teste em execução.' };
    }
    if (!this._last || !this._last.config || !this._last.targetIds) {
      return { ok: false, error: 'Ainda não há teste anterior para repetir.' };
    }
    return this.start(
      { ...this._last.config, targetIds: this._last.targetIds, authorized: true },
      { trigger: 'repeat' }
    );
  }

  // ------------------------------------------------------------------
  // Internos
  // ------------------------------------------------------------------

  _int(value, def, min, max) {
    let n = Number(value);
    if (!Number.isFinite(n)) n = def;
    n = Math.round(n);
    return Math.min(max, Math.max(min, n));
  }

  _nextTarget() {
    const n = this._targets.length;
    for (let k = 0; k < n; k += 1) {
      this._rr = (this._rr + 1) % n;
      const t = this._targets[this._rr];
      if (t.remaining > 0) {
        t.remaining -= 1;
        return t;
      }
    }
    return null;
  }

  _waitIfPaused() {
    if (!this._paused) return Promise.resolve();
    return new Promise((resolve) => this._resumeWaiters.push(resolve));
  }

  async _runWorkers() {
    const workerCount = Math.max(1, Math.min(this._config.concurrency, this._planned));
    const workers = [];
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(this._worker(i));
    }
    await Promise.all(workers);

    let status = 'completed';
    if (this._cancelled) status = 'cancelled';
    await this._finalize(status);
  }

  async _worker() {
    while (!this._cancelled) {
      await this._waitIfPaused();
      if (this._cancelled) break;

      if (this._deadline && Date.now() >= this._deadline) {
        // Duração máxima atingida — não emite novos pedidos.
        break;
      }

      const target = this._nextTarget();
      if (!target) break;

      const rec = await this._executeOne(target);
      this._record(rec, target);

      if (this._config.intervalMs > 0 && !this._cancelled) {
        await sleep(this._config.intervalMs);
      }
    }
  }

  async _executeOne(target) {
    const res = await singleRequest(target.url, {
      timeoutMs: this._config.timeoutMs,
      agents: this._agents,
      allowPrivate: this._allowPrivate,
      register: (req) => this._active.add(req),
      unregister: (req) => this._active.delete(req),
    });
    return {
      i: (this._seq += 1),
      off: Date.now() - this._startMs,
      target: target.id,
      status: res.status,
      latency: res.latencyMs,
      ok: res.ok,
      ...(res.error ? { error: res.error } : {}),
    };
  }

  _record(rec, target) {
    this._records.push(rec);
    if (rec.ok) {
      this._latencies.push(rec.latency);
    } else {
      this._failed += 1;
      target.failed += 1;
    }
    target.executed += 1;
    // Registo incremental para recuperação em caso de queda do processo.
    this._history.appendRunRecord(this._id, rec).catch((e) => {
      logger.error(`Falha ao registar pedido ${rec.i}: ${e.message}`);
    });
  }

  async _finalize(status, errorMessage = null) {
    if (this._finalizePromise) return this._finalizePromise;
    this._finalizePromise = (async () => {
      this._endedAt = new Date().toISOString();
      const meta = {
        id: this._id,
        trigger: this._trigger,
        config: this._config,
        targets: this._targets.map((t) => ({ id: t.id, name: t.name, url: t.url, planned: t.planned })),
        startedAt: this._startedAt,
      };
      const entry = buildEntry(meta, this._records, status, errorMessage);
      await this._history.finalizeRun(this._id, entry);

      this._last = {
        id: this._id,
        config: { ...this._config },
        targetIds: this._targets.map((t) => t.id),
        status,
        startedAt: this._startedAt,
        endedAt: this._endedAt,
      };
      await this._state.update({ activeTest: null, lastTest: this._last });

      if (this._snapshotTimer) {
        clearInterval(this._snapshotTimer);
        this._snapshotTimer = null;
      }
      destroyAgents(this._agents);
      this._agents = null;

      this._phase = status;
      logger.info(
        `Teste ${this._id} terminado (${status}): ${entry.summary.executed} pedidos, ${entry.summary.failed} falhados.`
      );
      this._finalizePromise = null;
    })();
    return this._finalizePromise;
  }
}

module.exports = { TestEngine };
