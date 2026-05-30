'use strict';

const express = require('express');
const { db, logActivity, listMikrotikDevices, getMikrotikById } = require('../database/db');
const mikrotik = require('../services/mikrotik');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  let profiles = [];
  let pools = [];
  let routers = [];
  let mtError = null;

  try {
    routers = listMikrotikDevices() || [];
    profiles = db.prepare(`
      SELECT p.*, m.name AS router_name, m.host AS router_host
      FROM ppp_profiles p
      LEFT JOIN mikrotik_config m ON m.id = p.router_id
      ORDER BY m.name, p.name
    `).all();
    pools = db.prepare(`
      SELECT id, name, router_id FROM ip_pools ORDER BY name
    `).all();

    const activeId = routers.find((r) => r.is_active)?.id || routers[0]?.id;
    const activeRouter = activeId ? getMikrotikById(activeId) : null;
    if (activeRouter) {
      const mt = await mikrotik.listProfiles(activeRouter);
      if (!mt.ok) mtError = mt.error;
    } else if (routers.length === 0) {
      mtError = 'Belum ada router. Tambahkan di menu Router.';
    }
  } catch (err) {
    console.error('[PROFILES] GET error:', err.message);
    mtError = err.message;
    profiles = db.prepare('SELECT * FROM ppp_profiles ORDER BY name').all();
    pools = db.prepare('SELECT id, name FROM ip_pools ORDER BY name').all();
    routers = listMikrotikDevices() || [];
  }

  res.render('profiles/index', {
    title: 'PPPoE Profile',
    username: req.session.username,
    profiles,
    pools,
    routers,
    mtError,
  });
});

router.post('/', requireAuth, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const local_address = String(req.body.local_address || '').trim();
    const remote_address = String(req.body.remote_address || '').trim();
    const rate_limit = String(req.body.rate_limit || '').trim();
    const comment = String(req.body.comment || '').trim();
    const router_id = req.body.router_id;
    const price = parseFloat(req.body.price) || 0;
    const active_days = parseInt(req.body.active_days, 10) || 30;

    if (!router_id) {
      return res.status(400).json({ ok: false, error: 'Pilih router tujuan' });
    }
    if (!name) {
      return res.status(400).json({ ok: false, error: 'Nama profile wajib diisi' });
    }

    const router = getMikrotikById(router_id);
    if (!router) {
      return res.status(400).json({ ok: false, error: 'Router tidak ditemukan' });
    }

    const existing = db.prepare(
      'SELECT id FROM ppp_profiles WHERE name = ? AND router_id = ?'
    ).get(name, router.id);
    if (existing) {
      return res.status(400).json({ ok: false, error: 'Profile sudah ada di router ini' });
    }

    const result = await mikrotik.addProfile({
      name,
      localAddress: local_address || undefined,
      remoteAddress: remote_address || undefined,
      rateLimit: rate_limit || undefined,
      comment: comment || undefined,
    }, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }

    let mikrotikId = null;
    const mtList = await mikrotik.listProfiles(router);
    if (mtList.ok) {
      const found = mtList.data.find((p) => p.name === name);
      if (found) mikrotikId = found['.id'];
    }

    db.prepare(`
      INSERT INTO ppp_profiles (name, local_address, remote_address, rate_limit, price, active_days, mikrotik_id, comment, router_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      local_address || null,
      remote_address || null,
      rate_limit || null,
      price,
      active_days,
      mikrotikId,
      comment || null,
      router.id
    );

    logActivity('CREATE_PROFILE', `Profile ${name} di ${router.name}`);
    res.json({ ok: true, message: `Profile "${name}" berhasil dibuat di ${router.name}` });
  } catch (err) {
    console.error('[PROFILES] POST error:', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.put('/:id', requireAuth, async (req, res) => {
  const profile = db.prepare('SELECT * FROM ppp_profiles WHERE id = ?').get(req.params.id);
  if (!profile) return res.status(404).json({ ok: false, error: 'Profile tidak ditemukan' });

  const router = profile.router_id ? getMikrotikById(profile.router_id) : mikrotik.getRouterConfig();
  const { rate_limit, local_address, remote_address, price, active_days, comment } = req.body;

  if (profile.mikrotik_id && router) {
    const result = await mikrotik.updateProfile(profile.mikrotik_id, {
      rateLimit: rate_limit,
      localAddress: local_address,
      remoteAddress: remote_address,
      comment,
    }, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }
  }

  db.prepare(`
    UPDATE ppp_profiles
    SET rate_limit = ?, local_address = ?, remote_address = ?,
        price = ?, active_days = ?, comment = ?
    WHERE id = ?
  `).run(
    rate_limit || null,
    local_address || null,
    remote_address || null,
    parseFloat(price) || 0,
    parseInt(active_days, 10) || 30,
    comment || null,
    profile.id
  );

  logActivity('UPDATE_PROFILE', `Profile ${profile.name} diperbarui`);
  res.json({ ok: true, message: 'Profile berhasil diperbarui' });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const profile = db.prepare('SELECT * FROM ppp_profiles WHERE id = ?').get(req.params.id);
  if (!profile) return res.status(404).json({ ok: false, error: 'Profile tidak ditemukan' });

  const used = db.prepare('SELECT COUNT(*) as c FROM pppoe_secrets WHERE profile_id = ?').get(profile.id);
  if (used.c > 0) {
    return res.status(400).json({ ok: false, error: 'Profile masih digunakan oleh secret' });
  }

  const router = profile.router_id ? getMikrotikById(profile.router_id) : mikrotik.getRouterConfig();
  if (profile.mikrotik_id && router) {
    const result = await mikrotik.removeProfile(profile.mikrotik_id, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }
  }

  db.prepare('DELETE FROM ppp_profiles WHERE id = ?').run(profile.id);
  logActivity('DELETE_PROFILE', `Profile ${profile.name} dihapus`);
  res.json({ ok: true, message: 'Profile berhasil dihapus' });
});

router.post('/sync', requireAuth, async (req, res) => {
  const routerId = req.body.router_id;
  const router = routerId ? getMikrotikById(routerId) : mikrotik.getRouterConfig();
  if (!router) {
    return res.status(400).json({ ok: false, error: 'Router tidak ditemukan' });
  }

  const mtList = await mikrotik.listProfiles(router);
  if (!mtList.ok) {
    return res.status(500).json({ ok: false, error: mtList.error });
  }

  let synced = 0;
  for (const p of mtList.data) {
    if (p.name === 'default') continue;
    const exists = db.prepare(
      'SELECT id FROM ppp_profiles WHERE name = ? AND router_id = ?'
    ).get(p.name, router.id);
    if (!exists) {
      db.prepare(`
        INSERT INTO ppp_profiles (name, local_address, remote_address, rate_limit, price, active_days, mikrotik_id, comment, router_id)
        VALUES (?, ?, ?, ?, 0, 30, ?, ?, ?)
      `).run(
        p.name,
        p['local-address'] || null,
        p['remote-address'] || null,
        p['rate-limit'] || null,
        p['.id'],
        p.comment || null,
        router.id
      );
      synced++;
    } else {
      db.prepare(`
        UPDATE ppp_profiles SET mikrotik_id = ?, rate_limit = ?, local_address = ?, remote_address = ?, comment = ?
        WHERE name = ? AND router_id = ?
      `).run(
        p['.id'],
        p['rate-limit'] || null,
        p['local-address'] || null,
        p['remote-address'] || null,
        p.comment || null,
        p.name,
        router.id
      );
    }
  }

  logActivity('SYNC_PROFILE', `${synced} profile baru dari ${router.name}`);
  res.json({ ok: true, message: `Sinkronisasi dari ${router.name} selesai (${synced} baru)` });
});

module.exports = router;
