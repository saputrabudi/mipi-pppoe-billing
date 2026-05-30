'use strict';

const express = require('express');
const {
  db,
  logActivity,
  listMikrotikDevices,
  getMikrotikById,
  createMikrotikDevice,
  updateMikrotikDevice,
  deleteMikrotikDevice,
  setActiveMikrotik,
  parseUseSsl,
} = require('../database/db');
const mikrotik = require('../services/mikrotik');
const { pingHosts } = require('../services/ping');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const devices = listMikrotikDevices();
  res.render('settings/mikrotik', {
    title: 'Router',
    username: req.session.username,
    devices,
  });
});

router.get('/status', requireAuth, async (req, res) => {
  const devices = listMikrotikDevices();
  if (devices.length === 0) {
    return res.json({ ok: true, data: [], checked_at: new Date().toISOString() });
  }

  const results = await pingHosts(devices.map((d) => ({ id: d.id, host: d.host })));
  res.json({
    ok: true,
    data: results,
    checked_at: new Date().toISOString(),
  });
});

router.post('/', requireAuth, (req, res) => {
  try {
    const { name, host, port, username, password, use_ssl, set_active } = req.body;
    if (!name || !host) {
      return res.status(400).json({ ok: false, error: 'Nama dan host wajib diisi' });
    }
    const exists = db.prepare('SELECT id FROM mikrotik_config WHERE name = ?').get(name);
    if (exists) {
      return res.status(400).json({ ok: false, error: 'Nama router sudah digunakan' });
    }
    const device = createMikrotikDevice({ name, host, port, username, password, use_ssl, set_active });
    logActivity('CREATE_MIKROTIK', `${device.name} (${device.host})`);
    res.json({ ok: true, message: 'Router berhasil ditambahkan', device: sanitizeDevice(device) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.put('/:id', requireAuth, (req, res) => {
  try {
    const { name, host, port, username, password, use_ssl } = req.body;
    const current = getMikrotikById(req.params.id);
    if (!current) {
      return res.status(404).json({ ok: false, error: 'Router tidak ditemukan' });
    }
    if (name && name !== current.name) {
      const exists = db.prepare('SELECT id FROM mikrotik_config WHERE name = ? AND id != ?').get(name, current.id);
      if (exists) {
        return res.status(400).json({ ok: false, error: 'Nama router sudah digunakan' });
      }
    }
    const device = updateMikrotikDevice(current.id, { name, host, port, username, password, use_ssl });
    logActivity('UPDATE_MIKROTIK', `${device.name} (${device.host})`);
    res.json({ ok: true, message: 'Router berhasil diperbarui', device: sanitizeDevice(device) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.delete('/:id', requireAuth, (req, res) => {
  const current = getMikrotikById(req.params.id);
  if (!current) {
    return res.status(404).json({ ok: false, error: 'Router tidak ditemukan' });
  }
  deleteMikrotikDevice(current.id);
  logActivity('DELETE_MIKROTIK', `${current.name}`);
  res.json({ ok: true, message: 'Router berhasil dihapus' });
});

router.get('/:id/interfaces', requireAuth, async (req, res) => {
  const current = getMikrotikById(req.params.id);
  if (!current) {
    return res.status(404).json({ ok: false, error: 'Router tidak ditemukan' });
  }
  const result = await mikrotik.listInterfaces(current);
  if (!result.ok) {
    return res.status(500).json({ ok: false, error: result.error });
  }
  res.json({ ok: true, data: result.data });
});

router.get('/:id/pppoe-active', requireAuth, async (req, res) => {
  const current = getMikrotikById(req.params.id);
  if (!current) {
    return res.status(404).json({ ok: false, error: 'Router tidak ditemukan' });
  }
  const result = await mikrotik.listActiveConnections(current);
  if (!result.ok) {
    return res.status(500).json({ ok: false, error: result.error });
  }
  res.json({ ok: true, data: result.data, checked_at: new Date().toISOString() });
});

router.get('/:id/traffic', requireAuth, async (req, res) => {
  const iface = req.query.interface;
  if (!iface) {
    return res.status(400).json({ ok: false, error: 'Pilih interface' });
  }
  const current = getMikrotikById(req.params.id);
  if (!current) {
    return res.status(404).json({ ok: false, error: 'Router tidak ditemukan' });
  }
  const result = await mikrotik.monitorInterfaceTraffic(current, iface);
  if (!result.ok) {
    return res.status(500).json({ ok: false, error: result.error });
  }
  res.json({ ok: true, data: result.data });
});

router.post('/:id/active', requireAuth, (req, res) => {
  const current = getMikrotikById(req.params.id);
  if (!current) {
    return res.status(404).json({ ok: false, error: 'Router tidak ditemukan' });
  }
  const device = setActiveMikrotik(current.id);
  logActivity('SET_ACTIVE_MIKROTIK', device.name);
  res.json({ ok: true, message: `${device.name} dijadikan router aktif` });
});

router.post('/test', requireAuth, async (req, res) => {
  const cfg = buildTestConfig(req.body);
  if (!cfg) {
    return res.status(400).json({ ok: false, error: 'Data koneksi tidak lengkap' });
  }
  const result = await mikrotik.testConnection(cfg);
  if (!result.ok) {
    return res.status(500).json({ ok: false, error: result.error });
  }
  res.json({ ok: true, message: 'Koneksi berhasil', identity: result.data[0] });
});

router.post('/:id/test', requireAuth, async (req, res) => {
  const current = getMikrotikById(req.params.id);
  if (!current) {
    return res.status(404).json({ ok: false, error: 'Router tidak ditemukan' });
  }
  const result = await mikrotik.testConnection(current);
  if (!result.ok) {
    return res.status(500).json({ ok: false, error: result.error });
  }
  res.json({ ok: true, message: 'Koneksi berhasil', identity: result.data[0] });
});

function buildTestConfig(body) {
  if (!body.host) return null;
  let password = body.password;
  if (body.id && !password) {
    const row = getMikrotikById(body.id);
    password = row?.password || '';
  }
  return {
    host: body.host,
    port: parseInt(body.port, 10) || 8728,
    username: body.username,
    password: password || '',
    use_ssl: parseUseSsl(body.use_ssl) ? 1 : 0,
  };
}

function sanitizeDevice(d) {
  return {
    id: d.id,
    name: d.name,
    host: d.host,
    port: d.port,
    username: d.username,
    use_ssl: d.use_ssl,
    is_active: d.is_active,
    updated_at: d.updated_at,
  };
}

module.exports = router;
