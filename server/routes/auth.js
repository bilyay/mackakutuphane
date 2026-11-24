'use strict';
const express = require('express');
const { verifyPassword, hashPassword, validateNewPassword, createLoginLimiter } = require('../auth');
const { audit } = require('../db');
const { fail, cleanText } = require('../util');

// Zamanlama farkıyla "bu kullanıcı var mı" bilgisinin sızmaması için olmayan kullanıcıda da hash doğrulanır.
const DUMMY_HASH = hashPassword('macka-dummy-password');

function publicUser(user) {
  return {
    id: user.id, role: user.role, username: user.username, fullName: user.fullName,
    grade: user.grade, section: user.section, email: user.email, phone: user.phone,
    mustChangePassword: user.mustChangePassword,
  };
}

function authRoutes(db, auth) {
  const router = express.Router();
  const limiter = createLoginLimiter();

  router.post('/login', (req, res) => {
    const username = cleanText(req.body?.username, 60);
    const password = String(req.body?.password || '');
    if (!username || !password) fail(400, 'Kullanıcı adı ve şifre gerekli.');
    limiter.check(req.ip, username);
    const row = db.get('SELECT id, password_hash, active, role FROM users WHERE username = ?', username);
    const ok = verifyPassword(password, row ? row.password_hash : DUMMY_HASH) && row;
    if (!ok || !row.active) {
      limiter.failure(req.ip, username);
      fail(401, row && ok && !row.active ? 'Hesabınız kapalı. Kütüphane görevlisine başvurun.' : 'Kullanıcı adı veya şifre hatalı.');
    }
    limiter.success(req.ip, username);
    db.run('UPDATE users SET last_login_at = ? WHERE id = ?', Date.now(), row.id);
    auth.startSession(req, res, row.id);
    audit(db, row.id, 'auth.login', 'user', row.id);
    const u = db.get('SELECT id, role, username, full_name, grade, section, email, phone, must_change_password FROM users WHERE id = ?', row.id);
    res.json({ user: publicUser({ ...u, fullName: u.full_name, mustChangePassword: Boolean(u.must_change_password) }) });
  });

  router.post('/logout', (req, res) => {
    auth.endSession(req, res);
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    if (!req.user) fail(401, 'Oturum açmanız gerekiyor.', 'AUTH_REQUIRED');
    res.json({ user: publicUser(req.user) });
  });

  // Şifre değiştirme: zorunlu ilk değişiklik dahil, oturum açmış her kullanıcı için.
  router.post('/password', (req, res) => {
    if (!req.user) fail(401, 'Oturum açmanız gerekiyor.', 'AUTH_REQUIRED');
    const row = db.get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
    if (!verifyPassword(String(req.body?.currentPassword || ''), row.password_hash)) fail(400, 'Mevcut şifre doğru değil.');
    const next = validateNewPassword(req.body?.newPassword);
    if (next === String(req.body?.currentPassword)) fail(400, 'Yeni şifre mevcut şifreden farklı olmalı.');
    db.tx(() => {
      db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(next), req.user.id);
      // Diğer cihazlardaki oturumlar kapatılır, bu oturum yenilenir.
      db.run('DELETE FROM sessions WHERE user_id = ?', req.user.id);
      audit(db, req.user.id, 'auth.password_changed', 'user', req.user.id);
    });
    auth.startSession(req, res, req.user.id);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { authRoutes, publicUser };
