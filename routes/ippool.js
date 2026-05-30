'use strict';

const express = require('express');
const { db, logActivity, listMikrotikDevices, getMikrotikById } = require('../database/db');
const mikrotik = require('../services/mikrotik');
const { countIpsInRange, getUsageColorClass, groupUsedByPool } = require('../services/ippool-stats');
const { requireAuth } = require('../middleware/auth');

async function fetchRouterUsageCache(router) {
  const cache = { fromUsed: {}, fromPrint: {}, error: null };
  const usedRes = await mikrotik.listIpPoolUsed(router);
  if (usedRes.ok) {
    cache.fromUsed = groupUsedByPool(usedRes.data);
  } else {
    cache.error = usedRes.error;
  }
  const poolsRes = await mikrotik.listIpPools(router);
  if (poolsRes.ok) {
    for (const p of poolsRes.data) {
      if (p.name && p.used !== undefined && p.used !== '') {
        cache.fromPrint[p.name] = parseInt(String(p.used), 10) || 0;
      }
    }
  } else if (!cache.error) {
    cache.error = poolsRes.error;
  }
  return cache;
}

function resolvePoolUsedCount(poolName, cache) {
  if (!cache) return 0;
  if (cache.fromUsed[poolName] != null) return cache.fromUsed[poolName];
  if (cache.fromPrint[poolName] != null) return cache.fromPrint[poolName];
  return 0;
}

async function enrichPoolsWithUsage(pools) {
  const usedCache = new Map();
  const routerErrors = {};

  const enriched = [];
  for (const pool of pools) {
    const total = countIpsInRange(pool.ranges);
    let used = 0;

    if (pool.router_id) {
      if (!usedCache.has(pool.router_id)) {
        const router = getMikrotikById(pool.router_id);
        if (router) {
          const cache = await fetchRouterUsageCache(router);
          usedCache.set(pool.router_id, cache);
          if (cache.error) routerErrors[pool.router_id] = cache.error;
        } else {
          usedCache.set(pool.router_id, null);
        }
      }
      const cache = usedCache.get(pool.router_id);
      used = resolvePoolUsedCount(pool.name, cache);
    }

    const percent = total > 0 ? Math.round((used / total) * 100) : 0;
    enriched.push({
      id: pool.id,
      ip_total: total,
      ip_used: used,
      ip_percent: percent,
      usage_class: getUsageColorClass(percent),
    });
  }
  return { items: enriched, routerErrors };
}

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  let pools = [];
  let routers = [];
  let mtError = null;

  try {
    routers = listMikrotikDevices() || [];
    pools = db.prepare(`
      SELECT p.*, m.name AS router_name, m.host AS router_host
      FROM ip_pools p
      LEFT JOIN mikrotik_config m ON m.id = p.router_id
      ORDER BY m.name, p.name
    `).all();

    const activeId = routers.find((r) => r.is_active)?.id || routers[0]?.id;
    const activeRouter = activeId ? getMikrotikById(activeId) : null;

    if (activeRouter) {
      const mtPools = await mikrotik.listIpPools(activeRouter);
      if (!mtPools.ok) mtError = mtPools.error;
    } else if (routers.length === 0) {
      mtError = 'Belum ada router. Tambahkan di menu Router.';
    }
  } catch (err) {
    console.error('[IPPOOL] GET error:', err.message);
    mtError = err.message;
    try {
      pools = db.prepare('SELECT * FROM ip_pools ORDER BY name').all();
    } catch (_) {
      pools = [];
    }
    routers = listMikrotikDevices() || [];
  }

  res.render('ippool/index', {
    title: 'IP Pool',
    username: req.session.username,
    pools,
    routers,
    mtError,
  });
});

router.get('/api/usage', requireAuth, async (req, res) => {
  try {
    const pools = db.prepare(`
      SELECT p.id, p.name, p.ranges, p.router_id
      FROM ip_pools p
      ORDER BY p.name
    `).all();
    const { items, routerErrors } = await enrichPoolsWithUsage(pools);
    res.json({ ok: true, data: items, router_errors: routerErrors });
  } catch (err) {
    console.error('[IPPOOL] Usage API error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.post('/', requireAuth, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const ranges = String(req.body.ranges || '').trim();
    const comment = String(req.body.comment || '').trim();
    const router_id = req.body.router_id;

    if (!router_id) {
      return res.status(400).json({ ok: false, error: 'Pilih router tujuan' });
    }
    if (!name || !ranges) {
      return res.status(400).json({ ok: false, error: 'Nama dan ranges wajib diisi' });
    }

    const router = getMikrotikById(router_id);
    if (!router) {
      return res.status(400).json({ ok: false, error: 'Router tidak ditemukan' });
    }
    if (!router.password && router.password !== '') {
      console.warn('[IPPOOL] Password router kosong untuk', router.name);
    }

    const existing = db.prepare(
      'SELECT id FROM ip_pools WHERE name = ? AND router_id = ?'
    ).get(name, router.id);
    if (existing) {
      return res.status(400).json({ ok: false, error: 'Pool sudah ada di router ini' });
    }

    console.log('[IPPOOL] Buat pool:', name, ranges, '-> router:', router.host);
    const result = await mikrotik.addIpPool(name, ranges, comment || null, router);
    if (!result.ok) {
      console.error('[IPPOOL] MikroTik gagal:', result.error);
      return res.status(500).json({ ok: false, error: result.error });
    }

    let mikrotikPoolId = null;
    const mtList = await mikrotik.listIpPools(router);
    if (mtList.ok) {
      const found = mtList.data.find((p) => p.name === name);
      if (found) mikrotikPoolId = found['.id'];
    }

    if (!mikrotikPoolId) {
      return res.status(500).json({
        ok: false,
        error: 'Pool dibuat di MikroTik tetapi tidak ditemukan saat verifikasi. Cek manual di router.',
      });
    }

    try {
      db.prepare(`
        INSERT INTO ip_pools (name, ranges, mikrotik_id, comment, router_id)
        VALUES (?, ?, ?, ?, ?)
      `).run(name, ranges.replace(/\s+/g, ''), mikrotikPoolId, comment || null, router.id);
    } catch (dbErr) {
      if (dbErr.message.includes('UNIQUE')) {
        return res.status(400).json({
          ok: false,
          error: `Pool "${name}" sudah ada di database. Pool mungkin sudah terbuat di MikroTik (${mikrotikPoolId}).`,
        });
      }
      throw dbErr;
    }

    logActivity('CREATE_POOL', `Pool ${name} di ${router.name} (${ranges})`);
    res.json({
      ok: true,
      message: `IP Pool "${name}" berhasil dibuat di ${router.name}`,
      mikrotik_id: mikrotikPoolId,
    });
  } catch (err) {
    console.error('[IPPOOL] POST error:', err);
    res.status(500).json({ ok: false, error: err.message || 'Gagal menyimpan IP Pool' });
  }
});

router.delete('/:id', requireAuth, async (req, res) => {
  const pool = db.prepare('SELECT * FROM ip_pools WHERE id = ?').get(req.params.id);
  if (!pool) return res.status(404).json({ ok: false, error: 'Pool tidak ditemukan' });

  const router = pool.router_id ? getMikrotikById(pool.router_id) : mikrotik.getRouterConfig();

  if (pool.mikrotik_id && router) {
    const result = await mikrotik.removeIpPool(pool.mikrotik_id, router);
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }
  }

  db.prepare('DELETE FROM ip_pools WHERE id = ?').run(pool.id);
  logActivity('DELETE_POOL', `Pool ${pool.name} dihapus`);
  res.json({ ok: true, message: 'IP Pool berhasil dihapus' });
});

router.post('/sync', requireAuth, async (req, res) => {
  const routerId = req.body.router_id;
  const router = routerId ? getMikrotikById(routerId) : mikrotik.getRouterConfig();
  if (!router) {
    return res.status(400).json({ ok: false, error: 'Router tidak ditemukan' });
  }

  const mtList = await mikrotik.listIpPools(router);
  if (!mtList.ok) {
    return res.status(500).json({ ok: false, error: mtList.error });
  }

  let synced = 0;
  for (const p of mtList.data) {
    const exists = db.prepare(
      'SELECT id FROM ip_pools WHERE name = ? AND router_id = ?'
    ).get(p.name, router.id);
    if (!exists) {
      db.prepare(`
        INSERT INTO ip_pools (name, ranges, mikrotik_id, comment, router_id)
        VALUES (?, ?, ?, ?, ?)
      `).run(p.name, p.ranges || '', p['.id'], p.comment || null, router.id);
      synced++;
    } else {
      db.prepare(`
        UPDATE ip_pools SET mikrotik_id = ?, ranges = ?, comment = ? WHERE name = ? AND router_id = ?
      `).run(p['.id'], p.ranges || '', p.comment || null, p.name, router.id);
    }
  }

  logActivity('SYNC_POOL', `${synced} pool baru dari ${router.name}`);
  res.json({ ok: true, message: `Sinkronisasi dari ${router.name} selesai (${synced} baru)` });
});

module.exports = router;
