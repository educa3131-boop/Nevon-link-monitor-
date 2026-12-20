'use strict';

/** Rotas de gestão de links (máximo 3). */
const express = require('express');

function createLinkRoutes({ linkStore, statusStore }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const links = linkStore.list();
    res.json({ links, max: linkStore._maxLinks });
  });

  router.post('/', async (req, res) => {
    const result = await linkStore.create(req.body || {});
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.status(201).json({ link: result.data });
  });

  router.put('/:id', async (req, res) => {
    const result = await linkStore.update(req.params.id, req.body || {});
    if (!result.ok) {
      return res.status(result.error === 'Link não encontrado.' ? 404 : 400).json({ error: result.error });
    }
    return res.json({ link: result.data });
  });

  router.delete('/:id', async (req, res) => {
    const result = await linkStore.remove(req.params.id);
    if (!result.ok) return res.status(404).json({ error: result.error });
    await statusStore.removeLink(req.params.id);
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createLinkRoutes };
