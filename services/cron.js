'use strict';

const cron = require('node-cron');
const { db, logActivity, getMikrotikById, getMikrotikConfig } = require('../database/db');
const mikrotik = require('./mikrotik');

async function checkExpiredSecrets() {
  const now = new Date().toISOString();
  const expired = db.prepare(`
    SELECT * FROM pppoe_secrets
    WHERE active_until IS NOT NULL
      AND active_until < ?
      AND is_disabled = 0
  `).all(now);

  if (expired.length === 0) return { checked: 0, disabled: 0 };

  let disabled = 0;
  for (const secret of expired) {
    if (secret.mikrotik_id) {
      const router = secret.router_id ? getMikrotikById(secret.router_id) : getMikrotikConfig();
      const result = await mikrotik.setSecretDisabled(secret.mikrotik_id, true, router);
      if (result.ok) {
        await mikrotik.disconnectActive(secret.username, router);
      }
    }
    db.prepare(`
      UPDATE pppoe_secrets
      SET is_disabled = 1, updated_at = datetime('now')
      WHERE id = ?
    `).run(secret.id);
    logActivity('AUTO_DISABLE', `Secret ${secret.username} dinonaktifkan (masa aktif habis)`);
    disabled++;
  }

  return { checked: expired.length, disabled };
}

function startCronJobs() {
  // Setiap menit cek masa aktif
  cron.schedule('* * * * *', async () => {
    try {
      const result = await checkExpiredSecrets();
      if (result.disabled > 0) {
        console.log(`[CRON] ${result.disabled} secret dinonaktifkan karena masa aktif habis`);
      }
    } catch (err) {
      console.error('[CRON] Error:', err.message);
    }
  });

  console.log('[CRON] Job pengecekan masa aktif PPPoE berjalan (setiap menit)');
}

module.exports = { startCronJobs, checkExpiredSecrets };
