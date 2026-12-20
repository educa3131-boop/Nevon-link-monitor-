'use strict';

/**
 * Persistência em ficheiros JSON com escrita atómica (tmp + rename)
 * e serialização de escritas por ficheiro para evitar corrupção.
 */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const logger = require('./logger');

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

const queues = new Map();
function serialize(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  queues.set(key, next.catch(() => {}));
  return next;
}

function deepMerge(base, extra) {
  if (Array.isArray(extra)) return extra;
  if (extra && typeof extra === 'object' && base && typeof base === 'object' && !Array.isArray(base)) {
    const out = { ...base };
    for (const k of Object.keys(extra)) {
      out[k] = k in base ? deepMerge(base[k], extra[k]) : extra[k];
    }
    return out;
  }
  return extra === undefined ? base : extra;
}

class JsonStore {
  constructor(filePath, defaults = {}) {
    this.filePath = filePath;
    this.defaults = defaults;
    this.data = null;
  }

  async init() {
    await ensureDir(path.dirname(this.filePath));
    this.data = await this._read();
    return this.data;
  }

  async _read() {
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8');
      return deepMerge(structuredClone(this.defaults), JSON.parse(raw));
    } catch (e) {
      if (e.code === 'ENOENT') return structuredClone(this.defaults);
      logger.error(`Ficheiro JSON inválido (${this.filePath}): ${e.message} — a usar valores por omissão.`);
      try {
        await fsp.copyFile(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch {
        /* ignora */
      }
      return structuredClone(this.defaults);
    }
  }

  get() {
    return this.data;
  }

  async save(data) {
    this.data = data;
    const tmp = `${this.filePath}.tmp`;
    return serialize(this.filePath, async () => {
      await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
      await fsp.rename(tmp, this.filePath);
    });
  }

  async update(patch) {
    const next = deepMerge(this.data || structuredClone(this.defaults), patch);
    await this.save(next);
    return this.data;
  }
}

async function appendLine(filePath, line) {
  await ensureDir(path.dirname(filePath));
  await fsp.appendFile(filePath, `${line}\n`, 'utf8');
}

async function readJsonl(filePath) {
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    return raw
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

async function removeFileSafe(filePath) {
  try {
    await fsp.unlink(filePath);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

module.exports = { JsonStore, ensureDir, appendLine, readJsonl, removeFileSafe, serialize, deepMerge };
