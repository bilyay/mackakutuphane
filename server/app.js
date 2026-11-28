'use strict';
const express = require('express');
const { openDatabase, audit } = require('./db');
const { createAuth, hashPassword, generatePassword } = require('./auth');
const { authRoutes } = require('./routes/auth');
const { studentRoutes } = require('./routes/student');
const { staffRoutes } = require('./routes/staff');
const { createLiveHub } = require('./live');
const { searchKey, HttpError } = require('./util');

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

// İlk çalıştırmada hiç yönetici yoksa bir tane oluşturur. Şifre verilmemişse rastgele üretilir ve ilk girişte değiştirilmesi istenir.
function ensureAdmin(db, config, log) {
  if (db.get("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1")) return null;
  const password = config.adminPassword || generatePassword();
  const username = config.adminUsername || 'admin';
  db.run(
    `INSERT INTO users (role, username, full_name, password_hash, must_change_password, search_text, created_at)
     VALUES ('admin', ?, 'Kütüphane Yöneticisi', ?, ?, ?, ?)`,
    username, hashPassword(password), config.adminPassword ? 0 : 1, searchKey(username, 'Kütüphane Yöneticisi'), Date.now(),
  );
  audit(db, null, 'user.bootstrap_admin', 'user', null, { username });
  if (!config.adminPassword) {
    log('');
    log('  ┌──────────────────────────────────────────────────────────┐');
    log('  │  İlk yönetici hesabı oluşturuldu                         │');
    log(`  │  Kullanıcı adı: ${username.padEnd(41)}│`);
    log(`  │  Geçici şifre : ${password.padEnd(41)}│`);
    log('  │  İlk girişte yeni şifre belirlemeniz istenecek.          │');
    log('  └──────────────────────────────────────────────────────────┘');
    log('');
  }
  return { username, password };
}

function createApp(config, { log = console.log } = {}) {
  const db = openDatabase(config.dataDir);
  const auth = createAuth(db, config);
  // Canlı güncelleme merkezi; kütüphane modülü (ör. süresi dolan ayırmalar) de buradan duyuru yapar.
  const live = createLiveHub(db);
  db.live = live;
  const bootstrap = ensureAdmin(db, config, config.silent ? () => {} : log);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  const api = express.Router();
  api.use(express.json({ limit: '2mb' }));
  // CSRF koruması: değişiklik yapan istekler JSON olmalı ve (tarayıcı gönderiyorsa) aynı siteden gelmeli.
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    // Formlar yalnızca POST gönderebilir; DELETE tarayıcıda zaten ön kontrol (preflight) gerektirir, gövdesiz olabilir.
    if (req.method !== 'DELETE' && !req.is('application/json')) throw new HttpError(415, 'İstek JSON biçiminde olmalı.');
    const origin = req.get('origin');
    if (origin) {
      let host;
      try { host = new URL(origin).host; } catch { host = null; }
      if (host !== req.get('host')) throw new HttpError(403, 'Farklı bir siteden gelen istek reddedildi.');
    }
    next();
  });
  api.use(auth.loadUser);
  api.use(live.middleware);
  api.get('/live', auth.requireUser, live.handler);
  api.use('/auth', authRoutes(db, auth));
  api.use('/staff', staffRoutes(db, auth, config));
  api.use('/', studentRoutes(db, auth));
  api.use((req, res) => res.status(404).json({ error: 'Bulunamadı.' }));
  app.use('/api', api);

  app.use(express.static(config.publicDir, {
    extensions: ['html'],
    setHeaders(res, filePath) {
      // HTML her zaman güncel gelsin; CSS/JS dosyaları ?v= sürüm parametresiyle önbelleği aşar.
      if (filePath.endsWith('.html')) res.set('Cache-Control', 'no-cache');
    },
  }));
  app.use((req, res) => res.status(404).type('text/plain; charset=utf-8').send('Sayfa bulunamadı.'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Geçersiz JSON.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Gönderilen veri çok büyük.' });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code });
    log(`[hata] ${req.method} ${req.originalUrl}:`, err);
    res.status(500).json({ error: 'Sunucuda beklenmeyen bir hata oluştu.' });
  });

  return { app, db, live, bootstrap };
}

module.exports = { createApp };
