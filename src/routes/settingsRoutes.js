'use strict';

/** Rotas das definições operacionais. */
const express = require('express');

function createSettingsRoutes({ settingsStore, monitor, limits }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    res.json({ settings: settingsStore.get(), limits });
  });

  router.put('/', async (req, res) => {
    const settings = await settingsStore.update(req.body || {});
    // O monitor lê o intervalo a cada ciclo — apenas regista a alteração.
    return res.json({ settings, monitor: monitor.statusSnapshot() });
  });

  return router;
}

module.exports = { createSettingsRoutes };
