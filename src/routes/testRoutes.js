'use strict';

/** Rotas do motor de testes: estado e controlo (iniciar/pausar/retomar/cancelar/repetir). */
const express = require('express');

function createTestRoutes({ testEngine, settingsStore }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    res.json({ test: testEngine.getState(), defaults: settingsStore.get().test });
  });

  router.post('/start', async (req, res) => {
    const result = await testEngine.start(req.body || {}, { trigger: 'manual' });
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.status(202).json({ state: result.state });
  });

  router.post('/pause', (req, res) => {
    const result = testEngine.pause();
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.json({ state: result.state });
  });

  router.post('/resume', (req, res) => {
    const result = testEngine.resume();
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.json({ state: result.state });
  });

  router.post('/cancel', (req, res) => {
    const result = testEngine.cancel();
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.json({ state: result.state });
  });

  router.post('/repeat', async (req, res) => {
    const result = await testEngine.repeat();
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.status(202).json({ state: result.state });
  });

  return router;
}

module.exports = { createTestRoutes };
