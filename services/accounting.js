'use strict';

const { db } = require('../database/db');

function getPeriodMonth(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return getPeriodMonth(new Date());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function normalizeMonth(value) {
  const now = getPeriodMonth();
  if (!value || typeof value !== 'string') return now;
  const m = value.trim().slice(0, 7);
  return /^\d{4}-\d{2}$/.test(m) ? m : now;
}

function recordIncome({ router_id, secret_id, profile_id, username, profile_name, amount, trans_type, note, created_at }) {
  const amt = parseFloat(amount) || 0;
  if (amt <= 0) return null;

  const when = created_at ? new Date(created_at) : new Date();
  const period_month = getPeriodMonth(when);
  const createdAtIso = when.toISOString();

  const result = db.prepare(`
    INSERT INTO income_records (
      router_id, secret_id, profile_id, username, profile_name,
      amount, trans_type, period_month, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    router_id || null,
    secret_id || null,
    profile_id || null,
    username,
    profile_name || null,
    amt,
    trans_type || 'extend',
    period_month,
    note || null,
    createdAtIso
  );

  return result.lastInsertRowid;
}

function recordSecretIncome(secret, profile, trans_type, note) {
  if (!profile || !secret) return null;
  return recordIncome({
    router_id: secret.router_id,
    secret_id: secret.id,
    profile_id: profile.id,
    username: secret.username,
    profile_name: profile.name,
    amount: profile.price,
    trans_type,
    note,
  });
}

function buildRouterFilter(rid, alias) {
  if (!rid) return { sql: '', params: [] };
  return { sql: ` AND ${alias}.router_id = ?`, params: [rid] };
}

function getSecretNewTransactions(period, rid) {
  const rf = buildRouterFilter(rid, 's');
  return db.prepare(`
    SELECT
      s.id AS secret_id,
      s.username,
      s.router_id,
      s.profile_id,
      s.created_at,
      s.active_until,
      s.is_disabled,
      p.name AS profile_name,
      COALESCE(p.price, 0) AS amount,
      m.name AS router_name,
      'new' AS trans_type,
      'Pendaftaran user baru' AS note
    FROM pppoe_secrets s
    JOIN ppp_profiles p ON p.id = s.profile_id
    LEFT JOIN mikrotik_config m ON m.id = s.router_id
    WHERE strftime('%Y-%m', s.created_at) = ?
    ${rf.sql}
    ORDER BY s.created_at ASC
  `).all(period, ...rf.params);
}

function getSecretExtendTransactions(period, rid) {
  const rf = buildRouterFilter(rid, 's');
  return db.prepare(`
    SELECT
      s.id AS secret_id,
      s.username,
      s.router_id,
      s.profile_id,
      s.updated_at AS created_at,
      s.active_until,
      s.is_disabled,
      p.name AS profile_name,
      COALESCE(p.price, 0) AS amount,
      m.name AS router_name,
      'extend' AS trans_type,
      'Perpanjang masa aktif' AS note
    FROM pppoe_secrets s
    JOIN ppp_profiles p ON p.id = s.profile_id
    LEFT JOIN mikrotik_config m ON m.id = s.router_id
    WHERE strftime('%Y-%m', s.updated_at) = ?
      AND strftime('%Y-%m', s.updated_at) != strftime('%Y-%m', s.created_at)
    ${rf.sql}
    ORDER BY s.updated_at ASC
  `).all(period, ...rf.params);
}

function getIncomeRecordTransactions(period, rid) {
  const rf = buildRouterFilter(rid, 'i');
  return db.prepare(`
    SELECT
      i.id,
      i.secret_id,
      i.username,
      i.router_id,
      i.profile_id,
      i.created_at,
      i.profile_name,
      i.amount,
      i.trans_type,
      i.note,
      m.name AS router_name
    FROM income_records i
    LEFT JOIN mikrotik_config m ON m.id = i.router_id
    WHERE i.period_month = ?
    ${rf.sql}
    ORDER BY i.created_at ASC
  `).all(period, ...rf.params);
}

function txKey(t) {
  const day = String(t.created_at || '').slice(0, 10);
  return `${t.secret_id || t.username}|${t.trans_type}|${day}`;
}

function mergeTransactions(secretNew, secretExtend, incomeRows) {
  const map = new Map();

  for (const t of [...secretNew, ...secretExtend]) {
    map.set(txKey(t), {
      id: `sec-${t.secret_id}-${t.trans_type}-${String(t.created_at).slice(0, 10)}`,
      secret_id: t.secret_id,
      username: t.username,
      router_id: t.router_id,
      router_name: t.router_name,
      profile_name: t.profile_name,
      amount: t.amount,
      trans_type: t.trans_type,
      note: t.note,
      created_at: t.created_at,
      active_until: t.active_until,
      is_disabled: t.is_disabled,
      source: 'secret',
    });
  }

  for (const t of incomeRows) {
    const key = txKey(t);
    map.set(key, {
      id: `inc-${t.id}`,
      secret_id: t.secret_id,
      username: t.username,
      router_id: t.router_id,
      router_name: t.router_name,
      profile_name: t.profile_name,
      amount: t.amount,
      trans_type: t.trans_type,
      note: t.note || '-',
      created_at: t.created_at,
      source: 'income',
    });
  }

  return Array.from(map.values()).sort((a, b) => {
    const da = new Date(a.created_at).getTime() || 0;
    const db_ = new Date(b.created_at).getTime() || 0;
    return db_ - da;
  });
}

function aggregateByDay(transactions) {
  const map = new Map();
  for (const t of transactions) {
    const day = String(t.created_at || '').slice(0, 10);
    if (!day) continue;
    const cur = map.get(day) || { day, amount: 0, count: 0 };
    cur.amount += parseFloat(t.amount) || 0;
    cur.count += 1;
    map.set(day, cur);
  }
  return Array.from(map.values()).sort((a, b) => a.day.localeCompare(b.day));
}

function aggregateByProfile(transactions) {
  const map = new Map();
  for (const t of transactions) {
    const name = t.profile_name || 'Lainnya';
    const cur = map.get(name) || { profile_name: name, amount: 0, count: 0 };
    cur.amount += parseFloat(t.amount) || 0;
    cur.count += 1;
    map.set(name, cur);
  }
  return Array.from(map.values()).sort((a, b) => b.amount - a.amount);
}

function aggregateByType(transactions) {
  const map = new Map();
  for (const t of transactions) {
    const type = t.trans_type || 'other';
    const cur = map.get(type) || { trans_type: type, amount: 0, count: 0 };
    cur.amount += parseFloat(t.amount) || 0;
    cur.count += 1;
    map.set(type, cur);
  }
  return Array.from(map.values()).sort((a, b) => b.amount - a.amount);
}

function getMonthlySummary(month, routerId) {
  const period = normalizeMonth(month);
  const rid = routerId ? parseInt(routerId, 10) : null;

  const secretNew = getSecretNewTransactions(period, rid);
  const secretExtend = getSecretExtendTransactions(period, rid);
  const incomeRows = getIncomeRecordTransactions(period, rid);
  const transactions = mergeTransactions(secretNew, secretExtend, incomeRows);

  const total = transactions.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);
  const count = transactions.length;
  const average = count > 0 ? total / count : 0;

  return {
    period,
    total,
    count,
    average,
    byDay: aggregateByDay(transactions),
    byProfile: aggregateByProfile(transactions),
    byType: aggregateByType(transactions),
    transactions,
  };
}

module.exports = {
  getPeriodMonth,
  recordIncome,
  recordSecretIncome,
  normalizeMonth,
  getMonthlySummary,
};
