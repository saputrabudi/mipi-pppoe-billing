'use strict';

function ipToLong(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => parseInt(p, 10));
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
  return ((nums[0] << 24) + (nums[1] << 16) + (nums[2] << 8) + nums[3]) >>> 0;
}

function countIpsInRange(ranges) {
  if (!ranges) return 0;
  let total = 0;
  const segments = String(ranges).split(',');
  for (const segment of segments) {
    const part = segment.trim();
    if (!part) continue;
    if (part.includes('-')) {
      const [startIp, endIp] = part.split('-').map((s) => s.trim());
      const start = ipToLong(startIp);
      const end = ipToLong(endIp);
      if (start !== null && end !== null && end >= start) {
        total += end - start + 1;
      }
    } else {
      const single = ipToLong(part);
      if (single !== null) total += 1;
    }
  }
  return total;
}

function getUsageColorClass(percent) {
  const p = Number(percent) || 0;
  if (p >= 81) return 'text-danger';
  if (p >= 61) return 'text-warning';
  if (p >= 1) return 'text-success';
  return '';
}

function groupUsedByPool(usedRows) {
  const map = {};
  for (const row of usedRows || []) {
    const pool = row.pool || '';
    if (!pool) continue;
    map[pool] = (map[pool] || 0) + 1;
  }
  return map;
}

module.exports = {
  countIpsInRange,
  getUsageColorClass,
  groupUsedByPool,
};
