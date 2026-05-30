'use strict';

const express = require('express');
const { db } = require('../database/db');
const mikrotik = require('../services/mikrotik');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  const stats = {
    pools: db.prepare('SELECT COUNT(*) as c FROM ip_pools').get().c,
    profiles: db.prepare('SELECT COUNT(*) as c FROM ppp_profiles').get().c,
    secrets: db.prepare('SELECT COUNT(*) as c FROM pppoe_secrets').get().c,
    active: db.prepare('SELECT COUNT(*) as c FROM pppoe_secrets WHERE is_disabled = 0').get().c,
    expired: db.prepare(`
      SELECT COUNT(*) as c FROM pppoe_secrets
      WHERE active_until IS NOT NULL AND active_until < datetime('now')
    `).get().c,
  };

  const identity = await mikrotik.getIdentity();
  const resource = await mikrotik.getResourceInfo();
  const activeConn = await mikrotik.listActiveConnections();
  const recentLogs = db.prepare('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 10').all();

  res.render('dashboard', {
    title: 'Dashboard',
    username: req.session.username,
    stats,
    identity: identity.ok ? identity.data[0] : null,
    resource: resource.ok ? resource.data : null,
    activeCount: activeConn.ok ? activeConn.data.length : 0,
    mikrotikOk: identity.ok,
    mikrotikError: identity.ok ? null : identity.error,
    recentLogs,
  });
});

module.exports = router;
