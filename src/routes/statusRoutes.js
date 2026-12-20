'use strict';

/** Rotas do estado dos servidores (monitorização). */
const express = require('express');

function createStatusRoutes({ linkStore, statusStore, monitor }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const status = statusStore.get();
    const links = linkStore.list().map((l) => ({
      id: l.id,
      name: l.name,
      url: l.url,
      enabled: l.enabled,
      monitor: l.monitor,
      target: l.target,
      status: status.links?.[l.id] || null,
    }));
    res.json({
      links,
      monitor: monitor.statusSnapshot(),
      serverTime: new Date().toISOString(),
    });
  });

  router.post('/check', async (req, res) => {
    const result = await monitor.runOnce();
    if (!result.ok) return res.status(409).json({ error: result.error });
    return res.json({ ok: true, results: result.results });
  });

  return router;
}

module.exports = { createStatusRoutes };
