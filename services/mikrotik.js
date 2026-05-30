'use strict';

const { RouterOSAPI } = require('node-routeros');
const { getMikrotikConfig, getMikrotikById } = require('../database/db');

function getConfig() {
  return getMikrotikConfig();
}

function getRouterConfig(routerId) {
  if (!routerId) return getMikrotikConfig();
  return getMikrotikById(routerId) || getMikrotikConfig();
}

function createClient(override) {
  const cfg = override || getConfig();
  if (!cfg) {
    throw new Error('Konfigurasi MikroTik tidak ditemukan');
  }
  const useSsl = cfg.use_ssl === 1 || cfg.use_ssl === true;
  return new RouterOSAPI({
    host: cfg.host,
    user: cfg.username,
    password: cfg.password,
    port: cfg.port || (useSsl ? 8729 : 8728),
    timeout: 15,
    tls: useSsl ? { rejectUnauthorized: false } : undefined,
  });
}

/** Normalisasi format ranges MikroTik: 10.0.0.1-10.0.0.10 */
function normalizeRanges(ranges) {
  if (!ranges) return '';
  return String(ranges)
    .trim()
    .replace(/\s+/g, '')
    .replace(/–/g, '-')
    .replace(/—/g, '-');
}

/** node-routeros membutuhkan array "=key=value", bukan object */
function toRosParams(fields) {
  const lines = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    lines.push(`=${key}=${value}`);
  }
  return lines;
}

function rosWrite(api, command, fields) {
  if (!fields || Object.keys(fields).length === 0) {
    return api.write(command);
  }
  return api.write(command, toRosParams(fields));
}

async function withConnection(fn, configOverride) {
  const api = createClient(configOverride);
  try {
    await api.connect();
    const result = await fn(api);
    await api.close();
    return { ok: true, data: result };
  } catch (err) {
    try {
      await api.close();
    } catch (_) {
      /* ignore */
    }
    return { ok: false, error: err.message || String(err) };
  }
}

async function testConnection(configOverride) {
  const api = createClient(configOverride);
  try {
    await api.connect();
    const identity = await api.write('/system/identity/print');
    await api.close();
    return { ok: true, data: identity };
  } catch (err) {
    try {
      await api.close();
    } catch (_) {
      /* ignore */
    }
    return { ok: false, error: err.message || String(err) };
  }
}

async function getIdentity() {
  return withConnection(async (api) => {
    const rows = await api.write('/system/identity/print');
    return rows[0] || {};
  });
}

// --- IP Pool ---

async function listIpPools(routerConfig) {
  return withConnection(async (api) => {
    return api.write('/ip/pool/print');
  }, routerConfig);
}

async function addIpPool(name, ranges, comment, routerConfig) {
  const poolName = String(name || '').trim();
  const poolRanges = normalizeRanges(ranges);
  if (!poolName || !poolRanges) {
    return { ok: false, error: 'Nama dan ranges wajib diisi' };
  }
  if (!poolRanges.includes('-')) {
    return { ok: false, error: 'Format ranges salah. Gunakan: 10.10.10.2-10.10.10.254' };
  }

  return withConnection(async (api) => {
    const fields = { name: poolName, ranges: poolRanges };
    if (comment && String(comment).trim()) {
      fields.comment = String(comment).trim();
    }
    const result = await rosWrite(api, '/ip/pool/add', fields);
    return result;
  }, routerConfig);
}

async function removeIpPool(mikrotikPoolId, routerConfig) {
  return withConnection(async (api) => {
    return rosWrite(api, '/ip/pool/remove', { '.id': mikrotikPoolId });
  }, routerConfig);
}

async function listIpPoolUsed(routerConfig) {
  return withConnection(async (api) => {
    const rows = await api.write('/ip/pool/used/print');
    if (!rows) return [];
    return Array.isArray(rows) ? rows : [rows];
  }, routerConfig);
}

// --- PPP Profile ---

async function listProfiles(routerConfig) {
  return withConnection(async (api) => {
    return api.write('/ppp/profile/print');
  }, routerConfig);
}

async function addProfile({ name, localAddress, remoteAddress, rateLimit, comment }, routerConfig) {
  return withConnection(async (api) => {
    const fields = { name };
    if (localAddress) fields['local-address'] = localAddress;
    if (remoteAddress) fields['remote-address'] = remoteAddress;
    if (rateLimit) fields['rate-limit'] = rateLimit;
    if (comment) fields.comment = comment;
    return rosWrite(api, '/ppp/profile/add', fields);
  }, routerConfig);
}

async function updateProfile(mikrotikId, fields, routerConfig) {
  return withConnection(async (api) => {
    const params = { '.id': mikrotikId };
    if (fields.rateLimit !== undefined) params['rate-limit'] = fields.rateLimit;
    if (fields.localAddress !== undefined) params['local-address'] = fields.localAddress;
    if (fields.remoteAddress !== undefined) params['remote-address'] = fields.remoteAddress;
    if (fields.comment !== undefined) params.comment = fields.comment;
    return rosWrite(api, '/ppp/profile/set', params);
  }, routerConfig);
}

async function removeProfile(mikrotikId, routerConfig) {
  return withConnection(async (api) => {
    return rosWrite(api, '/ppp/profile/remove', { '.id': mikrotikId });
  }, routerConfig);
}

// --- PPPoE Secret ---

async function listSecrets(routerConfig) {
  return withConnection(async (api) => {
    return api.write('/ppp/secret/print');
  }, routerConfig);
}

async function addSecret({ name, password, profile, service, comment }, routerConfig) {
  return withConnection(async (api) => {
    const fields = {
      name,
      password,
      profile,
      service: service || 'pppoe',
    };
    if (comment) fields.comment = comment;
    return rosWrite(api, '/ppp/secret/add', fields);
  }, routerConfig);
}

async function updateSecret(mikrotikId, { password, profile, comment }, routerConfig) {
  return withConnection(async (api) => {
    const fields = { '.id': mikrotikId };
    if (password) fields.password = password;
    if (profile) fields.profile = profile;
    if (comment !== undefined && comment !== null) fields.comment = comment;
    return rosWrite(api, '/ppp/secret/set', fields);
  }, routerConfig);
}

async function setSecretDisabled(mikrotikId, disabled, routerConfig) {
  return withConnection(async (api) => {
    return rosWrite(api, '/ppp/secret/set', {
      '.id': mikrotikId,
      disabled: disabled ? 'yes' : 'no',
    });
  }, routerConfig);
}

async function removeSecret(mikrotikId, routerConfig) {
  return withConnection(async (api) => {
    return rosWrite(api, '/ppp/secret/remove', { '.id': mikrotikId });
  }, routerConfig);
}

async function disconnectActive(name, routerConfig) {
  return withConnection(async (api) => {
    const active = await api.write('/ppp/active/print', [
      '?name=' + name,
    ]);
    for (const session of active) {
      await rosWrite(api, '/ppp/active/remove', { '.id': session['.id'] });
    }
    return active.length;
  }, routerConfig);
}

// --- Monitoring ---

function findIfaceForSession(name, ifaceRows) {
  if (!name) return null;
  const byName = new Map(ifaceRows.filter((r) => r.name).map((r) => [r.name, r]));
  const candidates = [
    name,
    '<' + name + '>',
    '<pppoe-' + name + '>',
    'pppoe-' + name,
  ];
  for (const c of candidates) {
    if (byName.has(c)) return byName.get(c);
  }
  return ifaceRows.find((i) => i.name && i.name.includes(name)) || null;
}

function mapPppActiveSession(row, ifaceRows) {
  const name = row.name || '';
  const iface = findIfaceForSession(name, ifaceRows);

  let uploadTotal = 0;
  let downloadTotal = 0;
  if (row['bytes-in'] !== undefined && row['bytes-in'] !== '') {
    uploadTotal = parseInt(String(row['bytes-in']), 10) || 0;
  } else if (iface && iface['rx-byte'] !== undefined && iface['rx-byte'] !== '') {
    uploadTotal = parseInt(String(iface['rx-byte']), 10) || 0;
  }
  if (row['bytes-out'] !== undefined && row['bytes-out'] !== '') {
    downloadTotal = parseInt(String(row['bytes-out']), 10) || 0;
  } else if (iface && iface['tx-byte'] !== undefined && iface['tx-byte'] !== '') {
    downloadTotal = parseInt(String(iface['tx-byte']), 10) || 0;
  }

  return {
    name,
    ip: row.address || '',
    address: row.address || '',
    upload_total: uploadTotal,
    download_total: downloadTotal,
    uptime: row.uptime || '',
    caller_id: row['caller-id'] || '',
    'caller-id': row['caller-id'] || '',
    service: row.service || 'pppoe',
    encoding: row.encoding || '',
  };
}

function normalizeRosRows(data) {
  if (!data) return [];
  return Array.isArray(data) ? data : [data];
}

async function listActiveConnections(routerConfig) {
  return withConnection(async (api) => {
    const activeRows = normalizeRosRows(await api.write('/ppp/active/print'));
    let ifaceRows = [];
    try {
      ifaceRows = normalizeRosRows(await api.write('/interface/print'));
    } catch (_) {
      ifaceRows = [];
    }
    return activeRows.map((row) => mapPppActiveSession(row, ifaceRows));
  }, routerConfig);
}

async function getResourceInfo() {
  return withConnection(async (api) => {
    const resource = await api.write('/system/resource/print');
    return resource[0] || {};
  });
}

function isRosTrue(val) {
  return val === true || val === 'true' || val === 'yes';
}

function formatIfaceType(type) {
  const map = {
    ether: 'Ethernet',
    vlan: 'VLAN',
    'pppoe-in': 'PPPoE In',
    'pppoe-out': 'PPPoE Out',
    'pppoe-server': 'PPPoE Server',
    bridge: 'Bridge',
    loopback: 'Loopback',
    wlan: 'WLAN',
    lte: 'LTE',
    'l2tp-in': 'L2TP In',
    'l2tp-out': 'L2TP Out',
    'l2tp-client': 'L2TP Client',
    ovpn: 'OVPN',
    gre: 'GRE',
    vrf: 'VRF',
    bond: 'Bond',
    veth: 'VETH',
    macvlan: 'MACVLAN',
  };
  return map[type] || type || '';
}

function buildIfaceFlags({ running, disabled, dynamic }) {
  let flags = '';
  if (disabled) flags += 'X';
  if (dynamic) flags += 'D';
  if (running) flags += 'R';
  return flags || '-';
}

function buildInterfaceTree(rows, extraParents, pppoeServerBind) {
  const items = [];
  const byName = new Map();

  for (const r of rows) {
    if (!r.name) continue;
    const name = String(r.name);
    const type = r.type || '';
    const running = isRosTrue(r.running);
    const disabled = isRosTrue(r.disabled);
    const dynamic = isRosTrue(r.dynamic) || (name.startsWith('<') && name.endsWith('>'));

    let parent = extraParents[name] || r.interface || r.slave || null;
    if (parent) parent = String(parent);

    if (type === 'pppoe-in' && r.interface) {
      const serverName = String(r.interface);
      parent = pppoeServerBind[serverName] || serverName;
    }

    const item = {
      name,
      type,
      type_label: formatIfaceType(type),
      running,
      disabled,
      dynamic,
      flags: buildIfaceFlags({ running, disabled, dynamic }),
      parent: parent || null,
    };
    items.push(item);
    byName.set(name, item);
  }

  const childrenOf = new Map();
  const roots = [];

  for (const item of items) {
    const p = item.parent;
    if (p && byName.has(p)) {
      if (!childrenOf.has(p)) childrenOf.set(p, []);
      childrenOf.get(p).push(item);
    } else {
      roots.push(item);
    }
  }

  const sortFn = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  roots.sort(sortFn);
  for (const kids of childrenOf.values()) kids.sort(sortFn);

  const flat = [];
  const visited = new Set();

  function walk(node, depth) {
    if (visited.has(node.name)) return;
    visited.add(node.name);
    flat.push({ ...node, depth });
    const kids = childrenOf.get(node.name) || [];
    for (const child of kids) walk(child, depth + 1);
  }

  for (const root of roots) walk(root, 0);

  for (const item of items) {
    if (!visited.has(item.name)) {
      flat.push({ ...item, depth: 0 });
    }
  }

  return flat;
}

async function listInterfaces(routerConfig) {
  return withConnection(async (api) => {
    const rows = await api.write('/interface/print');

    const extraParents = {};
    const pppoeServerBind = {};

    const load = async (cmd) => {
      try {
        return await api.write(cmd);
      } catch (_) {
        return [];
      }
    };

    const [vlans, pppoeServers, bridgePorts] = await Promise.all([
      load('/interface/vlan/print'),
      load('/interface/pppoe-server/print'),
      load('/interface/bridge/port/print'),
    ]);

    for (const v of vlans) {
      if (v.name && v.interface) extraParents[v.name] = v.interface;
    }
    for (const p of pppoeServers) {
      if (p.name && p.interface) {
        extraParents[p.name] = p.interface;
        pppoeServerBind[p.name] = p.interface;
      }
    }
    for (const bp of bridgePorts) {
      if (bp.interface && bp.bridge) extraParents[bp.interface] = bp.bridge;
    }

    return buildInterfaceTree(rows, extraParents, pppoeServerBind);
  }, routerConfig);
}

async function monitorInterfaceTraffic(routerConfig, interfaceName) {
  const iface = String(interfaceName || '').trim();
  if (!iface) {
    return { ok: false, error: 'Interface wajib dipilih' };
  }
  return withConnection(async (api) => {
    const rows = await api.write('/interface/monitor-traffic', [
      '=interface=' + iface,
      '=once=',
    ]);
    const row = rows[0] || {};
    return {
      interface: iface,
      rx_bps: pickTrafficValue(row, ['rx-bits-per-second', 'rx-rate']),
      tx_bps: pickTrafficValue(row, ['tx-bits-per-second', 'tx-rate']),
      rx_pps: pickTrafficValue(row, ['rx-packets-per-second', 'rx-packet-rate']),
      tx_pps: pickTrafficValue(row, ['tx-packets-per-second', 'tx-packet-rate']),
      rx_drops: pickTrafficValue(row, ['rx-drops-per-second', 'rx-drop']),
      tx_drops: pickTrafficValue(row, ['tx-drops-per-second', 'tx-drop']),
      sampled_at: new Date().toISOString(),
    };
  }, routerConfig);
}

function pickTrafficValue(row, keys) {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null && row[key] !== '') {
      return String(row[key]);
    }
  }
  return '0';
}

module.exports = {
  getConfig,
  getRouterConfig,
  createClient,
  withConnection,
  testConnection,
  getIdentity,
  listIpPools,
  listIpPoolUsed,
  addIpPool,
  removeIpPool,
  listProfiles,
  addProfile,
  updateProfile,
  removeProfile,
  listSecrets,
  addSecret,
  updateSecret,
  setSecretDisabled,
  removeSecret,
  disconnectActive,
  listActiveConnections,
  getResourceInfo,
  listInterfaces,
  monitorInterfaceTraffic,
};
