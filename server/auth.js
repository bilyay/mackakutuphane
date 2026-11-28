'use strict';
const crypto = require('node:crypto');
const { fail } = require('./util');

const COOKIE_NAME = 'macka_sid';
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [scheme, n, saltHex, hashHex] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length, { N: Number(n), r: SCRYPT.r, p: SCRYPT.p });
  return crypto.timingSafeEqual(expected, actual);
}

// Okunması kolay geçici şifre (karışan 0/O, 1/l/I harfleri yok): örn. "kitap-7h3k9m".
function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (const b of bytes) suffix += alphabet[b % alphabet.length];
  return `kitap-${suffix}`;
}

function validateNewPassword(password) {
  const value = String(password || '');
  if (value.length < 8) fail(400, 'Şifre en az 8 karakter olmalı.');
  if (value.length > 200) fail(400, 'Şifre çok uzun.');
  return value;
}

const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* bozuk çerez yok sayılır */ }
  }
  return out;
}

function createAuth(db, config) {
  const ttl = config.sessionHours * 3600 * 1000;

  function setCookie(req, res, value, maxAgeMs) {
    res.cookie(COOKIE_NAME, value, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: '/',
      maxAge: maxAgeMs,
    });
  }

  function startSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', tokenHash(token), userId, now, now + ttl);
    db.run('DELETE FROM sessions WHERE expires_at < ?', now);
    setCookie(req, res, token, ttl);
  }

  function endSession(req, res) {
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash(token));
    res.clearCookie(COOKIE_NAME, { path: '/' });
  }

  // Her istekte çerezden kullanıcıyı bulur; oturum yarı ömrünü geçtiyse süresini uzatır (hareketsizlik süresi).
  function loadUser(req, res, next) {
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
    req.user = null;
    if (token) {
      const now = Date.now();
      const row = db.get(
        `SELECT s.token_hash, s.expires_at, u.id, u.role, u.username, u.full_name, u.grade, u.section, u.email, u.phone, u.must_change_password
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
        tokenHash(token), now,
      );
      if (row) {
        if (row.expires_at - now < ttl / 2) {
          db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', now + ttl, row.token_hash);
          setCookie(req, res, token, ttl);
        }
        req.sessionHash = row.token_hash;
        req.user = {
          id: row.id, role: row.role, username: row.username, fullName: row.full_name,
          grade: row.grade, section: row.section, email: row.email, phone: row.phone,
          mustChangePassword: Boolean(row.must_change_password),
        };
      }
    }
    next();
  }

  function requireUser(req, res, next) {
    if (!req.user) fail(401, 'Oturum açmanız gerekiyor.', 'AUTH_REQUIRED');
    if (req.user.mustChangePassword) fail(403, 'Devam etmeden önce şifrenizi değiştirmeniz gerekiyor.', 'PASSWORD_CHANGE_REQUIRED');
    next();
  }

  const requireRole = (...roles) => (req, res, next) => {
    requireUser(req, res, () => {
      if (!roles.includes(req.user.role)) fail(403, 'Bu işlem için yetkiniz yok.', 'FORBIDDEN');
      next();
    });
  };

  return { startSession, endSession, loadUser, requireUser, requireRole };
}

// Bellek içi giriş denemesi sınırlayıcı: 15 dakikada IP+kullanıcı başına 10 hatalı deneme.
function createLoginLimiter({ windowMs = 15 * 60 * 1000, max = 10 } = {}) {
  const attempts = new Map();
  const key = (ip, username) => `${ip}|${String(username || '').toLowerCase()}`;
  const prune = now => { for (const [k, v] of attempts) if (v.resetAt <= now) attempts.delete(k); };
  return {
    check(ip, username) {
      const now = Date.now();
      prune(now);
      const entry = attempts.get(key(ip, username));
      if (entry && entry.count >= max) {
        const minutes = Math.ceil((entry.resetAt - now) / 60000);
        fail(429, `Çok fazla hatalı deneme. ${minutes} dakika sonra tekrar deneyin.`);
      }
    },
    failure(ip, username) {
      const now = Date.now();
      const k = key(ip, username);
      const entry = attempts.get(k);
      if (!entry || entry.resetAt <= now) attempts.set(k, { count: 1, resetAt: now + windowMs });
      else entry.count++;
    },
    success(ip, username) { attempts.delete(key(ip, username)); },
  };
}

module.exports = { hashPassword, verifyPassword, generatePassword, validateNewPassword, createAuth, createLoginLimiter, COOKIE_NAME };
