'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function normalizeHost(host) {
  if (!host || typeof host !== 'string') return null;
  let h = host.trim();
  h = h.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0];
  if (!/^[a-zA-Z0-9.\-]+$/.test(h) || h.length > 253) {
    return null;
  }
  return h;
}

async function pingHost(host) {
  const target = normalizeHost(host);
  if (!target) {
    return { online: false, latency_ms: null, error: 'Host tidak valid' };
  }

  try {
    const { stdout } = await execFileAsync('ping', ['-c', '1', '-W', '2', target], {
      timeout: 5000,
      encoding: 'utf8',
    });
    const match = stdout.match(/time[=<]([\d.]+)\s*ms/i);
    return {
      online: true,
      latency_ms: match ? parseFloat(match[1]) : null,
      host: target,
    };
  } catch (err) {
    return {
      online: false,
      latency_ms: null,
      host: target,
      error: err.killed ? 'Timeout' : 'Tidak merespons',
    };
  }
}

async function pingHosts(hosts) {
  const entries = await Promise.all(
    hosts.map(async (item) => {
      const result = await pingHost(item.host);
      return {
        id: item.id,
        host: item.host,
        ...result,
        checked_at: new Date().toISOString(),
      };
    })
  );
  return entries;
}

module.exports = { pingHost, pingHosts, normalizeHost };
