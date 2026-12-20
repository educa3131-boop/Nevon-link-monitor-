'use strict';

/**
 * Histórico de testes de carga em ficheiros JSON locais.
 *
 * Durante a execução, cada pedido é acrescentado a um ficheiro JSONL
 * (inprogress-<id>.jsonl) para permitir recuperação em caso de queda do
 * processo. No fim, o relatório completo é gravado em test-<id>.json e o
 * JSONL removido. Não são guardados dados desnecessários (sem corpos de
 * resposta, sem cabeçalhos, sem endereços IP dos clientes).
 */
const path = require('node:path');
const fsp = require('node:fs').promises;
const { ensureDir, appendLine, readJsonl, removeFileSafe, serialize } = require('./storage');
const { computeLatencyStats, round, csvEscape, toCsvRow } = require('./utils');
const logger = require('./logger');

function isSafeId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);
}

/**
 * Constrói o relatório final a partir dos registos recolhidos.
 * @param {object} meta  {id, trigger, config, targets:[{id,name,url,planned}], startedAt}
 * @param {Array}  records [{i, off, target, status, latency, ok, error?}]
 * @param {string} status completed|cancelled|interrupted|failed
 */
function buildEntry(meta, records, status, errorMessage = null) {
  const failed = records.filter((r) => !r.ok).length;
  const okLatencies = records.filter((r) => r.ok).map((r) => r.latency);
  const statusCodes = {};
  const errors = {};
  for (const r of records) {
    const key = String(r.status || 0);
    statusCodes[key] = (statusCodes[key] || 0) + 1;
    if (!r.ok && r.error) errors[r.error] = (errors[r.error] || 0) + 1;
  }
  const targets = (meta.targets || []).map((t) => {
    const recs = records.filter((r) => r.target === t.id);
    return {
      id: t.id,
      name: t.name,
      url: t.url,
      planned: t.planned,
      executed: recs.length,
      failed: recs.filter((r) => !r.ok).length,
    };
  });
  const executed = records.length;
  return {
    id: meta.id,
    trigger: meta.trigger || 'manual',
    status,
    error: errorMessage,
    startedAt: meta.startedAt,
    endedAt: new Date().toISOString(),
    durationMs: meta.startedAt ? Date.now() - Date.parse(meta.startedAt) : null,
    config: meta.config,
    targets,
    summary: {
      planned: (meta.targets || []).reduce((a, t) => a + (t.planned || 0), 0),
      executed,
      failed,
      successRate: executed > 0 ? round(((executed - failed) / executed) * 100, 1) : null,
      latency: computeLatencyStats(okLatencies),
      statusCodes,
      errors,
    },
    requests: records.map((r) => ({
      i: r.i,
      off: r.off,
      target: r.target,
      status: r.status,
      latency: r.latency,
      ok: r.ok,
      ...(r.error ? { error: r.error } : {}),
    })),
  };
}

class HistoryStore {
  constructor({ dataDir, maxEntries }) {
    this.dir = path.join(dataDir, 'history');
    this.maxEntries = maxEntries;
  }

  async init() {
    await ensureDir(this.dir);
  }

  inprogressPath(id) {
    return path.join(this.dir, `inprogress-${id}.jsonl`);
  }

  entryPath(id) {
    return path.join(this.dir, `${id}.json`);
  }

  async beginRun(meta) {
    await removeFileSafe(this.inprogressPath(meta.id));
    await appendLine(this.inprogressPath(meta.id), JSON.stringify({ type: 'meta', ...meta }));
  }

  async appendRunRecord(id, rec) {
    await appendLine(this.inprogressPath(id), JSON.stringify({ type: 'rec', ...rec }));
  }

  async finalizeRun(id, entry) {
    await serialize(`history:${id}`, async () => {
      await fsp.writeFile(this.entryPath(id), JSON.stringify(entry, null, 2), 'utf8');
      await removeFileSafe(this.inprogressPath(id));
    });
    await this.prune();
    return entry;
  }

  async get(id) {
    if (!isSafeId(id)) return null;
    try {
      return JSON.parse(await fsp.readFile(this.entryPath(id), 'utf8'));
    } catch {
      return null;
    }
  }

  /** Lista de relatórios completos (com registos), ordenada por data desc. */
  async list() {
    let names = [];
    try {
      names = await fsp.readdir(this.dir);
    } catch {
      return [];
    }
    const entries = [];
    for (const n of names) {
      if (!/^test_[A-Za-z0-9_-]+\.json$/.test(n)) continue;
      const e = await this.get(n.slice(0, -'.json'.length));
      if (e) entries.push(e);
    }
    entries.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    return entries;
  }

  /** Resumos (sem registos por pedido) — para listagens e o painel. */
  async listSummaries() {
    return (await this.list()).map((e) => this.summary(e));
  }

  summary(entry) {
    const { requests, ...rest } = entry;
    return rest;
  }

  async remove(id) {
    if (!isSafeId(id)) return false;
    await removeFileSafe(this.entryPath(id));
    await removeFileSafe(this.inprogressPath(id));
    return true;
  }

  async clear() {
    const entries = await this.list();
    for (const e of entries) await this.remove(e.id);
    return entries.length;
  }

  async prune() {
    const entries = await this.list();
    if (entries.length > this.maxEntries) {
      for (const e of entries.slice(this.maxEntries)) {
        await this.remove(e.id);
      }
    }
  }

  /**
   * Recupera execuções interrompidas por queda/reinício do processo:
   * transforma cada inprogress-*.jsonl num relatório "interrupted".
   */
  async recoverInterrupted() {
    let names = [];
    try {
      names = await fsp.readdir(this.dir);
    } catch {
      return 0;
    }
    let count = 0;
    for (const n of names) {
      if (!n.startsWith('inprogress-') || !n.endsWith('.jsonl')) continue;
      const id = n.slice('inprogress-'.length, -'.jsonl'.length);
      const file = path.join(this.dir, n);
      try {
        const lines = await readJsonl(file);
        const meta = lines.find((l) => l.type === 'meta');
        const records = lines.filter((l) => l.type === 'rec');
        if (!meta) {
          await removeFileSafe(file);
          continue;
        }
        const entry = buildEntry(meta, records, 'interrupted', 'O servidor foi reiniciado durante a execução.');
        await this.finalizeRun(id, entry);
        count += 1;
        logger.warn(`Teste ${id} recuperado como interrompido (${records.length} pedidos registados).`);
      } catch (e) {
        logger.error(`Falha ao recuperar ${n}: ${e.message}`);
      }
    }
    return count;
  }

  /** Estatísticas agregadas para o painel principal. */
  aggregate(entries) {
    const tests = entries.length;
    let requests = 0;
    let failed = 0;
    let latWeight = 0;
    let latSum = 0;
    let lastRunAt = null;
    for (const e of entries) {
      const s = e.summary || {};
      requests += s.executed || 0;
      failed += s.failed || 0;
      if (s.latency && typeof s.latency.avg === 'number') {
        const w = (s.executed || 0) - (s.failed || 0);
        latWeight += w;
        latSum += s.latency.avg * w;
      }
      if (e.endedAt && (!lastRunAt || e.endedAt > lastRunAt)) lastRunAt = e.endedAt;
    }
    return {
      tests,
      requests,
      failed,
      completed: requests - failed,
      avgLatency: latWeight > 0 ? round(latSum / latWeight, 1) : null,
      successRate: requests > 0 ? round(((requests - failed) / requests) * 100, 1) : null,
      lastRunAt,
    };
  }

  /** CSV de resumo de todos os testes. */
  csvSummary(entries) {
    const rows = [
      toCsvRow([
        'id', 'inicio', 'fim', 'estado', 'origem', 'destinos', 'pedidos_planeados',
        'pedidos_executados', 'pedidos_falhados', 'sucesso_pct', 'latencia_media_ms',
        'latencia_min_ms', 'latencia_max_ms', 'latencia_p50_ms', 'latencia_p95_ms', 'latencia_p99_ms',
      ]),
    ];
    for (const e of entries) {
      const s = e.summary || {};
      const lat = s.latency || {};
      rows.push(
        toCsvRow([
          e.id, e.startedAt, e.endedAt, e.status, e.trigger,
          (e.targets || []).map((t) => t.url).join(' | '),
          s.planned, s.executed, s.failed, s.successRate,
          lat.avg, lat.min, lat.max, lat.p50, lat.p95, lat.p99,
        ])
      );
    }
    return rows.join('\n');
  }

  /** CSV detalhado (um registo por pedido) de um teste. */
  csvDetail(entry) {
    const byId = {};
    for (const t of entry.targets || []) byId[t.id] = t;
    const rows = [
      toCsvRow(['id_teste', 'inicio_teste', 'indice', 'deslocamento_ms', 'destino_id', 'destino_nome', 'destino_url', 'http_status', 'latencia_ms', 'sucesso', 'erro']),
    ];
    for (const r of entry.requests || []) {
      const t = byId[r.target] || {};
      rows.push(
        toCsvRow([
          entry.id, entry.startedAt, r.i, r.off, r.target, t.name || '', t.url || '',
          r.status, r.latency, r.ok ? 'sim' : 'nao', r.error || '',
        ])
      );
    }
    return rows.join('\n');
  }
}

HistoryStore.buildEntry = buildEntry;

module.exports = { HistoryStore, buildEntry };
