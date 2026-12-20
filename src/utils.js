'use strict';

/** Funções utilitárias partilhadas. */
const crypto = require('node:crypto');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function round(n, d = 1) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return sortedAsc[idx];
}

/**
 * Estatísticas de latência sobre pedidos bem-sucedidos.
 */
function computeLatencyStats(values) {
  if (!values || !values.length) {
    return { avg: null, min: null, max: null, p50: null, p95: null, p99: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    avg: round(sum / sorted.length, 1),
    min: round(sorted[0], 1),
    max: round(sorted[sorted.length - 1], 1),
    p50: round(percentile(sorted, 50), 1),
    p95: round(percentile(sorted, 95), 1),
    p99: round(percentile(sorted, 99), 1),
  };
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsvRow(arr) {
  return arr.map(csvEscape).join(',');
}

module.exports = { sleep, genId, clamp, round, percentile, computeLatencyStats, csvEscape, toCsvRow };
