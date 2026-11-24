'use strict';
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

// Express "trust proxy": boş → kapalı, "true" → her vekile güven, sayı → o kadar vekil atlama, diğer → IP/alt ağ listesi.
function parseTrustProxy(value) {
  if (!value) return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

function loadConfig(env = process.env) {
  return {
    port: toInt(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
    publicDir: path.join(ROOT, 'public'),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    sessionHours: Math.max(1, toInt(env.SESSION_HOURS, 12)),
    backupIntervalHours: Math.max(0, toInt(env.BACKUP_INTERVAL_HOURS, 24)),
    backupKeep: Math.max(1, toInt(env.BACKUP_KEEP, 14)),
    adminUsername: (env.ADMIN_USERNAME || 'admin').trim(),
    adminPassword: env.ADMIN_PASSWORD || '',
    timezone: env.TZ || 'Europe/Istanbul',
    silent: env.MACKA_SILENT === '1',
  };
}

module.exports = { loadConfig, ROOT };
