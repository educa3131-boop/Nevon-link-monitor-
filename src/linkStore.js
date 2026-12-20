'use strict';

/**
 * Gestão de links (máximo 3) persistidos em links.json.
 * Cada link pode ser: activo, monitorizado e/ou alvo de testes de carga.
 */
const { genId } = require('./utils');
const { validateTargetUrl } = require('./security');

class LinkStore {
  constructor({ store, maxLinks, allowPrivateTargets }) {
    this._store = store;
    this._maxLinks = maxLinks;
    this._allowPrivate = allowPrivateTargets;
  }

  list() {
    return (this._store.get().links || []).map((l) => ({ ...l }));
  }

  get(id) {
    return this.list().find((l) => l.id === id) || null;
  }

  count() {
    return this.list().length;
  }

  /** Links activos e marcados como alvo de testes. */
  targetLinks() {
    return this.list().filter((l) => l.enabled && l.target);
  }

  _validateBody(body, { partial = false } = {}) {
    const out = {};
    if (!partial || body.name !== undefined) {
      const name = String(body.name ?? '').trim();
      if (name.length < 1 || name.length > 60) {
        return { ok: false, error: 'O nome do link deve ter entre 1 e 60 caracteres.' };
      }
      out.name = name;
    }
    if (!partial || body.url !== undefined) {
      const check = validateTargetUrl(body.url, { allowPrivate: this._allowPrivate });
      if (!check.ok) return { ok: false, error: check.error };
      out.url = check.url.toString();
    }
    for (const field of ['enabled', 'monitor', 'target']) {
      if (!partial || body[field] !== undefined) {
        out[field] = body[field] === undefined ? true : Boolean(body[field]);
      }
    }
    return { ok: true, data: out };
  }

  async create(body) {
    const current = this.list();
    if (current.length >= this._maxLinks) {
      return { ok: false, error: `Só é possível configurar até ${this._maxLinks} links.` };
    }
    const v = this._validateBody(body);
    if (!v.ok) return v;
    const link = {
      id: genId('lnk'),
      ...v.data,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    current.push(link);
    await this._store.save({ ...this._store.get(), links: current });
    return { ok: true, data: link };
  }

  async update(id, body) {
    const current = this.list();
    const idx = current.findIndex((l) => l.id === id);
    if (idx === -1) return { ok: false, error: 'Link não encontrado.' };
    const v = this._validateBody(body, { partial: true });
    if (!v.ok) return v;
    current[idx] = { ...current[idx], ...v.data, updatedAt: new Date().toISOString() };
    await this._store.save({ ...this._store.get(), links: current });
    return { ok: true, data: current[idx] };
  }

  async remove(id) {
    const current = this.list();
    const next = current.filter((l) => l.id !== id);
    if (next.length === current.length) return { ok: false, error: 'Link não encontrado.' };
    await this._store.save({ ...this._store.get(), links: next });
    return { ok: true };
  }
}

module.exports = { LinkStore };
