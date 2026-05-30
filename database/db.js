'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'billing.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS mikrotik_config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      host TEXT NOT NULL DEFAULT '192.168.88.1',
      port INTEGER NOT NULL DEFAULT 8728,
      username TEXT NOT NULL DEFAULT 'admin',
      password TEXT NOT NULL DEFAULT '',
      use_ssl INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ip_pools (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      ranges TEXT NOT NULL,
      mikrotik_id TEXT,
      comment TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ppp_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      local_address TEXT,
      remote_address TEXT,
      rate_limit TEXT,
      price REAL NOT NULL DEFAULT 0,
      active_days INTEGER NOT NULL DEFAULT 30,
      mikrotik_id TEXT,
      comment TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pppoe_secrets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      profile_id INTEGER NOT NULL,
      mikrotik_id TEXT,
      service TEXT DEFAULT 'pppoe',
      comment TEXT,
      active_until TEXT,
      is_disabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (profile_id) REFERENCES ppp_profiles(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      detail TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY,
      sess TEXT NOT NULL,
      expire TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions(expire);

    CREATE TABLE IF NOT EXISTS income_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      router_id INTEGER REFERENCES mikrotik_config(id),
      secret_id INTEGER REFERENCES pppoe_secrets(id) ON DELETE SET NULL,
      profile_id INTEGER REFERENCES ppp_profiles(id),
      username TEXT NOT NULL,
      profile_name TEXT,
      amount REAL NOT NULL DEFAULT 0,
      trans_type TEXT NOT NULL DEFAULT 'extend',
      period_month TEXT NOT NULL,
      note TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_income_period ON income_records(period_month);
    CREATE INDEX IF NOT EXISTS idx_income_router ON income_records(router_id);
    CREATE INDEX IF NOT EXISTS idx_income_created ON income_records(created_at);
  `);

  migrateMikrotikConfig();
  migrateIpPoolsRouter();
  migrateIpPoolsUniqueName();
  migratePppProfilesRouter();
  migratePppSecretsRouter();

  const admin = db.prepare('SELECT id FROM admin_users LIMIT 1').get();
  if (!admin) {
    const hash = bcrypt.hashSync('admin123', 10);
    db.prepare('INSERT INTO admin_users (username, password_hash) VALUES (?, ?)').run('admin', hash);
  }
}

function logActivity(action, detail) {
  db.prepare('INSERT INTO activity_logs (action, detail) VALUES (?, ?)').run(action, detail || null);
}

function migrateMikrotikConfig() {
  const cols = db.prepare('PRAGMA table_info(mikrotik_config)').all();
  if (cols.length === 0) return;

  const hasName = cols.some((c) => c.name === 'name');
  if (hasName) return;

  const oldRows = db.prepare('SELECT * FROM mikrotik_config').all();
  db.exec(`
    CREATE TABLE mikrotik_config_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      host TEXT NOT NULL DEFAULT '192.168.88.1',
      port INTEGER NOT NULL DEFAULT 8728,
      username TEXT NOT NULL DEFAULT 'admin',
      password TEXT NOT NULL DEFAULT '',
      use_ssl INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);

  for (const row of oldRows) {
    db.prepare(`
      INSERT INTO mikrotik_config_new (name, host, port, username, password, use_ssl, is_active, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now'))
    `).run(
      row.host || 'MikroTik Default',
      row.host || '192.168.88.1',
      row.port || 8728,
      row.username || 'admin',
      row.password || '',
      row.use_ssl || 0
    );
  }

  db.exec('DROP TABLE mikrotik_config');
  db.exec('ALTER TABLE mikrotik_config_new RENAME TO mikrotik_config');
}

function migrateIpPoolsRouter() {
  const cols = db.prepare('PRAGMA table_info(ip_pools)').all();
  if (cols.length === 0) return;
  if (cols.some((c) => c.name === 'router_id')) return;

  db.exec('ALTER TABLE ip_pools ADD COLUMN router_id INTEGER REFERENCES mikrotik_config(id)');
  const active = getMikrotikConfig();
  if (active) {
    db.prepare('UPDATE ip_pools SET router_id = ? WHERE router_id IS NULL').run(active.id);
  }
}

function migrateIpPoolsUniqueName() {
  const indexes = db.prepare("PRAGMA index_list(ip_pools)").all();
  const hasComposite = indexes.some((idx) => {
    if (!idx.unique) return false;
    const cols = db.prepare(`PRAGMA index_info(${idx.name})`).all();
    return cols.length >= 2;
  });
  if (hasComposite) return;

  const hasNameOnlyUnique = indexes.some((idx) => {
    if (!idx.unique) return false;
    const cols = db.prepare(`PRAGMA index_info(${idx.name})`).all();
    return cols.length === 1 && cols[0].name === 'name';
  });

  if (!hasNameOnlyUnique) {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_ip_pools_name_router ON ip_pools(name, router_id)');
    return;
  }

  db.exec(`
    CREATE TABLE ip_pools_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      ranges TEXT NOT NULL,
      mikrotik_id TEXT,
      comment TEXT,
      router_id INTEGER REFERENCES mikrotik_config(id),
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(name, router_id)
    );
    INSERT INTO ip_pools_new (id, name, ranges, mikrotik_id, comment, router_id, created_at)
    SELECT id, name, ranges, mikrotik_id, comment, router_id, created_at FROM ip_pools;
    DROP TABLE ip_pools;
    ALTER TABLE ip_pools_new RENAME TO ip_pools;
  `);
}

function migratePppProfilesRouter() {
  const cols = db.prepare('PRAGMA table_info(ppp_profiles)').all();
  if (cols.length === 0) return;
  if (!cols.some((c) => c.name === 'router_id')) {
    db.exec('ALTER TABLE ppp_profiles ADD COLUMN router_id INTEGER REFERENCES mikrotik_config(id)');
    const active = getMikrotikConfig();
    if (active) {
      db.prepare('UPDATE ppp_profiles SET router_id = ? WHERE router_id IS NULL').run(active.id);
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_ppp_profiles_name_router ON ppp_profiles(name, router_id)');
}

function migratePppSecretsRouter() {
  const cols = db.prepare('PRAGMA table_info(pppoe_secrets)').all();
  if (cols.length === 0) return;
  if (cols.some((c) => c.name === 'router_id')) return;

  db.exec('ALTER TABLE pppoe_secrets ADD COLUMN router_id INTEGER REFERENCES mikrotik_config(id)');
  db.prepare(`
    UPDATE pppoe_secrets
    SET router_id = (SELECT router_id FROM ppp_profiles WHERE id = pppoe_secrets.profile_id)
    WHERE router_id IS NULL
  `).run();
  const active = getMikrotikConfig();
  if (active) {
    db.prepare('UPDATE pppoe_secrets SET router_id = ? WHERE router_id IS NULL').run(active.id);
  }
}

function listMikrotikDevices() {
  return db.prepare('SELECT id, name, host, port, username, use_ssl, is_active, created_at, updated_at FROM mikrotik_config ORDER BY name ASC').all();
}

function getMikrotikById(id) {
  return db.prepare('SELECT * FROM mikrotik_config WHERE id = ?').get(id);
}

function getMikrotikConfig() {
  const active = db.prepare('SELECT * FROM mikrotik_config WHERE is_active = 1 LIMIT 1').get();
  if (active) return active;
  return db.prepare('SELECT * FROM mikrotik_config ORDER BY id LIMIT 1').get();
}

function createMikrotikDevice({ name, host, port, username, password, use_ssl, set_active }) {
  const count = db.prepare('SELECT COUNT(*) as c FROM mikrotik_config').get().c;
  const isActive = set_active || count === 0 ? 1 : 0;
  if (isActive) {
    db.prepare('UPDATE mikrotik_config SET is_active = 0').run();
  }
  const result = db.prepare(`
    INSERT INTO mikrotik_config (name, host, port, username, password, use_ssl, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    name,
    host || '192.168.88.1',
    parseInt(port, 10) || 8728,
    username || 'admin',
    password || '',
    parseUseSsl(use_ssl) ? 1 : 0,
    isActive
  );
  return getMikrotikById(result.lastInsertRowid);
}

function updateMikrotikDevice(id, { name, host, port, username, password, use_ssl }) {
  const current = getMikrotikById(id);
  if (!current) return null;
  db.prepare(`
    UPDATE mikrotik_config
    SET name = ?, host = ?, port = ?, username = ?, password = ?, use_ssl = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    name || current.name,
    host || current.host,
    parseInt(port, 10) || current.port,
    username || current.username,
    password !== undefined && password !== '' ? password : current.password,
    parseUseSsl(use_ssl) ? 1 : 0,
    id
  );
  return getMikrotikById(id);
}

function deleteMikrotikDevice(id) {
  const row = getMikrotikById(id);
  if (!row) return false;
  db.prepare('DELETE FROM mikrotik_config WHERE id = ?').run(id);
  if (row.is_active) {
    const next = db.prepare('SELECT id FROM mikrotik_config ORDER BY id LIMIT 1').get();
    if (next) {
      db.prepare('UPDATE mikrotik_config SET is_active = 1 WHERE id = ?').run(next.id);
    }
  }
  return true;
}

function setActiveMikrotik(id) {
  db.prepare('UPDATE mikrotik_config SET is_active = 0').run();
  db.prepare("UPDATE mikrotik_config SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(id);
  return getMikrotikById(id);
}

function saveMikrotikConfig(data) {
  const existing = getMikrotikConfig();
  if (existing) {
    return updateMikrotikDevice(existing.id, { ...data, name: data.name || existing.name });
  }
  return createMikrotikDevice({ name: data.name || 'MikroTik Default', ...data, set_active: true });
}

function parseUseSsl(value) {
  if (Array.isArray(value)) {
    return value.includes('1') || value.includes('on') || value.includes(true);
  }
  return value === '1' || value === 'on' || value === true || value === 1;
}

function createSessionStore(sessionModule) {
  class SqliteSessionStore extends sessionModule.Store {
    constructor() {
      super();
      this._cleanup();
    }

    _cleanup() {
      db.prepare("DELETE FROM sessions WHERE expire <= datetime('now')").run();
    }

    get(sid, cb) {
      try {
        this._cleanup();
        const row = db.prepare(
          "SELECT sess FROM sessions WHERE sid = ? AND expire > datetime('now')"
        ).get(sid);
        cb(null, row ? JSON.parse(row.sess) : null);
      } catch (err) {
        cb(err);
      }
    }

    set(sid, sess, cb) {
      try {
        const maxAge = sess.cookie?.maxAge || 24 * 60 * 60 * 1000;
        const expire = new Date(Date.now() + maxAge).toISOString();
        db.prepare(`
          INSERT INTO sessions (sid, sess, expire) VALUES (?, ?, ?)
          ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire
        `).run(sid, JSON.stringify(sess), expire);
        cb(null);
      } catch (err) {
        cb(err);
      }
    }

    destroy(sid, cb) {
      try {
        db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
        cb(null);
      } catch (err) {
        cb(err);
      }
    }

    touch(sid, sess, cb) {
      this.set(sid, sess, cb);
    }
  }

  return new SqliteSessionStore();
}

initSchema();

module.exports = {
  db,
  logActivity,
  DB_PATH,
  getMikrotikConfig,
  getMikrotikById,
  listMikrotikDevices,
  createMikrotikDevice,
  updateMikrotikDevice,
  deleteMikrotikDevice,
  setActiveMikrotik,
  saveMikrotikConfig,
  parseUseSsl,
  createSessionStore,
};
