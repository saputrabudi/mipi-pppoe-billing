'use strict';

const express = require('express');
const { db, logActivity, listMikrotikDevices, getMikrotikById } = require('../database/db');
const mikrotik = require('../services/mikrotik');
const { requireAuth } = require('../middleware/auth');
const { recordSecretIncome } = require('../services/accounting');

const router = express.Router();

function addDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

router.get('/', requireAuth, async (req, res) => {
  let secrets = [];
  let profiles = [];
  let routers = [];
  let mtError = null;

  try {
    routers = listMikrotikDevices() || [];
    secrets = db.prepare(`
      SELECT s.*, p.name AS profile_name, p.price, p.active_days, p.rate_limit,
             m.name AS router_name, m.host AS router_host
      FROM pppoe_secrets s
      JOIN ppp_profiles p ON p.id = s.profile_id
      LEFT JOIN mikrotik_config m ON m.id = s.router_id
      ORDER BY m.name, s.username
    `).all();
    profiles = db.prepare(`
      SELECT id, name, price, active_days, router_id FROM ppp_profiles ORDER BY name
    `).all();

    const activeId = routers.find((r) => r.is_active)?.id || routers[0]?.id;
    const activeRouter = activeId ? getMikrotikById(activeId) : null;
    if (activeRouter) {
      const mt = await mikrotik.listSecrets(activeRouter);
      if (!mt.ok) mtError = mt.error;
    } else if (routers.length === 0) {
      mtError = 'Belum ada router. Tambahkan di menu Router.';
    }
  } catch (err) {
    console.error('[SECRETS] GET error:', err.message);
    mtError = err.message;
    secrets = db.prepare(`
      SELECT s.*, p.name AS profile_name, p.price, p.active_days, p.rate_limit
      FROM pppoe_secrets s JOIN ppp_profiles p ON p.id = s.profile_id ORDER BY s.username
    `).all();
    profiles = db.prepare('SELECT id, name, price, active_days, router_id FROM ppp_profiles ORDER BY name').all();
    routers = listMikrotikDevices() || [];
  }

  res.render('secrets/index', {
    title: 'PPPoE User',
    username: req.session.username,
    secrets,
    profiles,
    routers,
    mtError,
  });
});

router.post('/', requireAuth, async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '').trim();
    const profile_id = req.body.profile_id;
    const router_id = req.body.router_id;
    const comment = String(req.body.comment || '').trim();
    const active_days_override = req.body.active_days_override;

    if (!router_id) {
      return res.status(400).json({ ok: false, error: 'Pilih router tujuan' });
    }
    if (!username || !password || !profile_id) {
      return res.status(400).json({ ok: false, error: 'Username, password, dan profile wajib diisi' });
    }

    const router = getMikrotikById(router_id);
    if (!router) {
      return res.status(400).json({ ok: false, error: 'Router tidak ditemukan' });
    }

    const profile = db.prepare('SELECT * FROM ppp_profiles WHERE id = ? AND router_id = ?').get(profile_id, router.id);
    if (!profile) {
      return res.status(400).json({ ok: false, error: 'Profile tidak ditemukan di router ini' });
    }

    const existing = db.prepare('SELECT id FROM pppoe_secrets WHERE username = ?').get(username);
    if (existing) {
      return res.status(400).json({ ok: false, error: 'Username sudah ada' });
    }

    const days = parseInt(active_days_override, 10) || profile.active_days || 30;
    const activeUntil = addDays(days);

    const result = await mikrotik.addSecret({
      name: username,
      password,
      profile: profile.name,
      comment: comment || `Billing until ${activeUntil.slice(0, 10)}`,
    }, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }

    let mikrotikId = null;
    const mtList = await mikrotik.listSecrets(router);
    if (mtList.ok) {
      const found = mtList.data.find((s) => s.name === username);
      if (found) mikrotikId = found['.id'];
    }

    const insertResult = db.prepare(`
      INSERT INTO pppoe_secrets (username, password, profile_id, mikrotik_id, comment, active_until, is_disabled, router_id)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `).run(username, password, profile.id, mikrotikId, comment || null, activeUntil, router.id);

    const newSecret = { id: insertResult.lastInsertRowid, username, router_id: router.id };
    recordSecretIncome(newSecret, profile, 'new', `User baru — aktif ${days} hari`);

    logActivity('CREATE_SECRET', `Secret ${username} di ${router.name}, aktif ${days} hari`);
    res.json({ ok: true, message: `Secret berhasil dibuat di ${router.name}, aktif sampai ${activeUntil.slice(0, 10)}` });
  } catch (err) {
    console.error('[SECRETS] POST error:', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.post('/sync', requireAuth, async (req, res) => {
  const routerId = req.body.router_id;
  const router = routerId ? getMikrotikById(routerId) : mikrotik.getRouterConfig();
  if (!router) {
    return res.status(400).json({ ok: false, error: 'Router tidak ditemukan' });
  }

  const mtList = await mikrotik.listSecrets(router);
  if (!mtList.ok) {
    return res.status(500).json({ ok: false, error: mtList.error });
  }

  let synced = 0;
  for (const s of mtList.data) {
    const exists = db.prepare('SELECT id FROM pppoe_secrets WHERE username = ?').get(s.name);
    if (exists) continue;

    const profile = db.prepare(
      'SELECT id FROM ppp_profiles WHERE name = ? AND router_id = ?'
    ).get(s.profile, router.id);
    if (!profile) continue;

    db.prepare(`
      INSERT INTO pppoe_secrets (username, password, profile_id, mikrotik_id, comment, is_disabled, router_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      s.name,
      s.password || '',
      profile.id,
      s['.id'],
      s.comment || null,
      s.disabled === 'true' ? 1 : 0,
      router.id
    );
    synced++;
  }

  logActivity('SYNC_SECRET', `${synced} secret baru dari ${router.name}`);
  res.json({ ok: true, message: `Sinkronisasi dari ${router.name} selesai (${synced} baru)` });
});

router.post('/bulk', requireAuth, async (req, res) => {
  try {
    const { action, days } = req.body;
    const rawIds = req.body.ids;
    const ids = (Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [])
      .map((id) => parseInt(id, 10)).filter(Boolean);

    if (!['enable', 'disable', 'extend', 'delete'].includes(action)) {
      return res.status(400).json({ ok: false, error: 'Aksi tidak valid' });
    }
    if (ids.length === 0) {
      return res.status(400).json({ ok: false, error: 'Tidak ada secret dipilih' });
    }
    if (action === 'extend') {
      const extendDays = parseInt(days, 10);
      if (!extendDays || extendDays < 1) {
        return res.status(400).json({ ok: false, error: 'Jumlah hari perpanjangan minimal 1' });
      }
    }

    let ok = 0;
    let fail = 0;
    const errors = [];

    for (const id of ids) {
      const secret = db.prepare('SELECT * FROM pppoe_secrets WHERE id = ?').get(id);
      if (!secret) {
        fail++;
        continue;
      }
      const router = secret.router_id ? getMikrotikById(secret.router_id) : mikrotik.getRouterConfig();

      try {
        if (action === 'enable') {
          if (secret.mikrotik_id && router && secret.is_disabled) {
            const r = await mikrotik.setSecretDisabled(secret.mikrotik_id, false, router);
            if (!r.ok) throw new Error(r.error);
          }
          db.prepare('UPDATE pppoe_secrets SET is_disabled = 0, updated_at = datetime(\'now\') WHERE id = ?').run(secret.id);
          ok++;
        } else if (action === 'disable') {
          if (secret.mikrotik_id && router && !secret.is_disabled) {
            const r = await mikrotik.setSecretDisabled(secret.mikrotik_id, true, router);
            if (!r.ok) throw new Error(r.error);
            await mikrotik.disconnectActive(secret.username, router);
          }
          db.prepare('UPDATE pppoe_secrets SET is_disabled = 1, updated_at = datetime(\'now\') WHERE id = ?').run(secret.id);
          ok++;
        } else if (action === 'extend') {
          const profile = db.prepare('SELECT * FROM ppp_profiles WHERE id = ?').get(secret.profile_id);
          const extendDays = parseInt(days, 10) || profile?.active_days || 30;
          const base = secret.active_until && new Date(secret.active_until) > new Date()
            ? new Date(secret.active_until) : new Date();
          base.setDate(base.getDate() + extendDays);
          const activeUntil = base.toISOString();
          if (secret.mikrotik_id && secret.is_disabled && router) {
            const r = await mikrotik.setSecretDisabled(secret.mikrotik_id, false, router);
            if (!r.ok) throw new Error(r.error);
          }
          db.prepare(`
            UPDATE pppoe_secrets SET active_until = ?, is_disabled = 0, updated_at = datetime('now') WHERE id = ?
          `).run(activeUntil, secret.id);
          recordSecretIncome(secret, profile, 'extend', `Perpanjang ${extendDays} hari (bulk)`);
          ok++;
        } else if (action === 'delete') {
          if (secret.mikrotik_id && router) {
            await mikrotik.disconnectActive(secret.username, router);
            const r = await mikrotik.removeSecret(secret.mikrotik_id, router);
            if (!r.ok) throw new Error(r.error);
          }
          db.prepare('DELETE FROM pppoe_secrets WHERE id = ?').run(secret.id);
          ok++;
        }
      } catch (err) {
        fail++;
        errors.push(`${secret.username}: ${err.message}`);
      }
    }

    logActivity('BULK_SECRET', `${action} — ${ok} ok, ${fail} gagal`);
    if (fail > 0 && ok === 0) {
      return res.status(500).json({ ok: false, error: errors.slice(0, 3).join('; ') });
    }
    res.json({
      ok: true,
      message: `Bulk ${action}: ${ok} berhasil${fail ? `, ${fail} gagal` : ''}`,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.put('/:id', requireAuth, async (req, res) => {
  try {
    const secret = db.prepare('SELECT * FROM pppoe_secrets WHERE id = ?').get(req.params.id);
    if (!secret) {
      return res.status(404).json({ ok: false, error: 'Secret tidak ditemukan' });
    }

    const profile_id = req.body.profile_id || secret.profile_id;
    const password = String(req.body.password || '').trim();
    const comment = req.body.comment !== undefined ? String(req.body.comment || '').trim() : secret.comment;
    const active_days_override = req.body.active_days_override;

    const router = secret.router_id ? getMikrotikById(secret.router_id) : mikrotik.getRouterConfig();
    if (!router) {
      return res.status(400).json({ ok: false, error: 'Router tidak ditemukan' });
    }

    const profile = db.prepare(
      'SELECT * FROM ppp_profiles WHERE id = ? AND router_id = ?'
    ).get(profile_id, secret.router_id);
    if (!profile) {
      return res.status(400).json({ ok: false, error: 'Profile tidak ditemukan di router ini' });
    }

    let activeUntil = secret.active_until;
    if (active_days_override !== undefined && active_days_override !== '') {
      const days = parseInt(active_days_override, 10);
      if (!days || days < 1) {
        return res.status(400).json({ ok: false, error: 'Masa aktif minimal 1 hari' });
      }
      activeUntil = addDays(days);
    }

    const mtComment = comment || `Billing until ${activeUntil ? activeUntil.slice(0, 10) : '-'}`;

    if (secret.mikrotik_id) {
      const result = await mikrotik.updateSecret(
        secret.mikrotik_id,
        {
          password: password || undefined,
          profile: profile.name,
          comment: mtComment,
        },
        router
      );
      if (!result.ok) {
        return res.status(500).json({ ok: false, error: result.error });
      }
    }

    const newPassword = password || secret.password;
    db.prepare(`
      UPDATE pppoe_secrets
      SET profile_id = ?, password = ?, comment = ?, active_until = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(profile.id, newPassword, comment || null, activeUntil, secret.id);

    if (active_days_override !== undefined && active_days_override !== '') {
      recordSecretIncome(secret, profile, 'extend', `Perpanjang ${parseInt(active_days_override, 10)} hari (edit)`);
    }

    logActivity('UPDATE_SECRET', `Secret ${secret.username} di ${router.name}`);
    res.json({
      ok: true,
      message: `Secret "${secret.username}" berhasil diperbarui`,
    });
  } catch (err) {
    console.error('[SECRETS] PUT error:', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.post('/:id/extend', requireAuth, async (req, res) => {
  const secret = db.prepare('SELECT * FROM pppoe_secrets WHERE id = ?').get(req.params.id);
  if (!secret) return res.status(404).json({ ok: false, error: 'Secret tidak ditemukan' });

  const router = secret.router_id ? getMikrotikById(secret.router_id) : mikrotik.getRouterConfig();
  const profile = db.prepare('SELECT * FROM ppp_profiles WHERE id = ?').get(secret.profile_id);
  const days = parseInt(req.body.days, 10) || profile.active_days || 30;

  const base = secret.active_until && new Date(secret.active_until) > new Date()
    ? new Date(secret.active_until)
    : new Date();
  base.setDate(base.getDate() + days);
  const activeUntil = base.toISOString();

  if (secret.mikrotik_id && secret.is_disabled && router) {
    const result = await mikrotik.setSecretDisabled(secret.mikrotik_id, false, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }
  }

  db.prepare(`
    UPDATE pppoe_secrets
    SET active_until = ?, is_disabled = 0, updated_at = datetime('now')
    WHERE id = ?
  `).run(activeUntil, secret.id);

  recordSecretIncome(secret, profile, 'extend', `Perpanjang ${days} hari`);

  logActivity('EXTEND_SECRET', `Secret ${secret.username} diperpanjang ${days} hari`);
  res.json({ ok: true, message: `Masa aktif diperpanjang sampai ${activeUntil.slice(0, 10)}` });
});

router.post('/:id/toggle', requireAuth, async (req, res) => {
  const secret = db.prepare('SELECT * FROM pppoe_secrets WHERE id = ?').get(req.params.id);
  if (!secret) return res.status(404).json({ ok: false, error: 'Secret tidak ditemukan' });

  const router = secret.router_id ? getMikrotikById(secret.router_id) : mikrotik.getRouterConfig();
  const newDisabled = secret.is_disabled ? 0 : 1;

  if (secret.mikrotik_id && router) {
    const result = await mikrotik.setSecretDisabled(secret.mikrotik_id, newDisabled === 1, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }
    if (newDisabled === 1) {
      await mikrotik.disconnectActive(secret.username, router);
    }
  }

  db.prepare(`
    UPDATE pppoe_secrets SET is_disabled = ?, updated_at = datetime('now') WHERE id = ?
  `).run(newDisabled, secret.id);

  const action = newDisabled ? 'DISABLE_SECRET' : 'ENABLE_SECRET';
  logActivity(action, `Secret ${secret.username}`);
  res.json({ ok: true, message: newDisabled ? 'Secret dinonaktifkan' : 'Secret diaktifkan' });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const secret = db.prepare('SELECT * FROM pppoe_secrets WHERE id = ?').get(req.params.id);
  if (!secret) return res.status(404).json({ ok: false, error: 'Secret tidak ditemukan' });

  const router = secret.router_id ? getMikrotikById(secret.router_id) : mikrotik.getRouterConfig();

  if (secret.mikrotik_id && router) {
    await mikrotik.disconnectActive(secret.username, router);
    const result = await mikrotik.removeSecret(secret.mikrotik_id, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }
  }

  db.prepare('DELETE FROM pppoe_secrets WHERE id = ?').run(secret.id);
  logActivity('DELETE_SECRET', `Secret ${secret.username} dihapus`);
  res.json({ ok: true, message: 'Secret berhasil dihapus' });
});

module.exports = router;
