'use strict';

const express = require('express');
const { listMikrotikDevices } = require('../database/db');
const { requireAuth } = require('../middleware/auth');
const { getPeriodMonth, getMonthlySummary, normalizeMonth } = require('../services/accounting');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const routers = listMikrotikDevices() || [];
  const defaultMonth = normalizeMonth(req.query.month || getPeriodMonth());

  res.render('accounting/index', {
    title: 'Accounting',
    username: req.session.username,
    routers,
    defaultMonth,
  });
});

router.get('/api/summary', requireAuth, (req, res) => {
  try {
    const month = normalizeMonth(req.query.month);
    const routerId = req.query.router_id || null;
    const summary = getMonthlySummary(month, routerId);
    res.json({ ok: true, data: summary });
  } catch (err) {
    console.error('[ACCOUNTING] API error:', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
