'use strict';

/** Rotas do histórico de testes: consulta, relatórios, exportação CSV e remoção. */
const express = require('express');

function createHistoryRoutes({ historyStore }) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const entries = await historyStore.list();
    res.json({
      items: entries.map((e) => historyStore.summary(e)),
      stats: historyStore.aggregate(entries),
    });
  });

  router.get('/export.csv', async (req, res) => {
    const entries = await historyStore.list();
    const csv = historyStore.csvSummary(entries);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nevon-historico.csv"');
    res.send('\uFEFF' + csv);
  });

  router.get('/:id', async (req, res) => {
    const entry = await historyStore.get(req.params.id);
    if (!entry) return res.status(404).json({ error: 'Teste não encontrado.' });
    return res.json({ entry });
  });

  router.get('/:id/export.csv', async (req, res) => {
    const entry = await historyStore.get(req.params.id);
    if (!entry) return res.status(404).json({ error: 'Teste não encontrado.' });
    const csv = historyStore.csvDetail(entry);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nevon-${entry.id}.csv"`);
    res.send('\uFEFF' + csv);
  });

  router.delete('/:id', async (req, res) => {
    const entry = await historyStore.get(req.params.id);
    if (!entry) return res.status(404).json({ error: 'Teste não encontrado.' });
    await historyStore.remove(req.params.id);
    return res.json({ ok: true });
  });

  router.delete('/', async (req, res) => {
    const removed = await historyStore.clear();
    return res.json({ ok: true, removed });
  });

  return router;
}

module.exports = { createHistoryRoutes };
