'use strict';

const express = require('express');
const mikrotik = require('../services/mikrotik');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  const active = await mikrotik.listActiveConnections();
  res.render('monitoring/index', {
    title: 'Monitoring',
    username: req.session.username,
    connections: active.ok ? active.data : [],
    error: active.ok ? null : active.error,
  });
});

router.get('/api/active', requireAuth, async (req, res) => {
  const active = await mikrotik.listActiveConnections();
  if (!active.ok) {
    return res.status(500).json({ ok: false, error: active.error });
  }
  res.json({ ok: true, data: active.data });
});

module.exports = router;
