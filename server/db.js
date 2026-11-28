'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_SETTINGS = {
  loan_days: '15',      // Varsayılan ödünç süresi (gün)
  request_limit: '3',   // Öğrencinin aynı anda bekleyen en fazla ödünç isteği
  hold_hours: '24',     // Fiziksel teslim alma için ayırma süresi (saat)
  loan_limit: '3',      // Bir kişinin aynı anda üzerinde (Çantam) tutabileceği en fazla kitap
};

// Her sürüm bir kez uygulanır; PRAGMA user_version hangi sürümde olduğumuzu tutar.
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('student','staff','admin')),
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    full_name TEXT NOT NULL,
    grade TEXT,
    section TEXT,
    email TEXT,
    phone TEXT,
    password_hash TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    search_text TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE books (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    genre TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    isbn TEXT,
    publisher TEXT,
    publish_year INTEGER,
    shelf TEXT,
    cover INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    search_text TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX books_active ON books(active);

  CREATE TABLE copies (
    id INTEGER PRIMARY KEY,
    book_id INTEGER NOT NULL REFERENCES books(id),
    barcode TEXT NOT NULL UNIQUE COLLATE NOCASE,
    status TEXT NOT NULL CHECK (status IN ('available','reserved','loaned','damaged','lost','archived')),
    note TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX copies_book ON copies(book_id, status);

  CREATE TABLE reservations (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    book_id INTEGER NOT NULL REFERENCES books(id),
    copy_id INTEGER NOT NULL REFERENCES copies(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('awaiting_pickup','fulfilled','cancelled','expired','staff_cancelled')),
    closed_at INTEGER,
    closed_by INTEGER REFERENCES users(id),
    cancel_reason TEXT
  );
  CREATE INDEX reservations_status ON reservations(status, expires_at);
  CREATE INDEX reservations_user ON reservations(user_id, status);
  CREATE UNIQUE INDEX reservations_one_active_per_copy ON reservations(copy_id) WHERE status = 'awaiting_pickup';

  CREATE TABLE loans (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    book_id INTEGER NOT NULL REFERENCES books(id),
    copy_id INTEGER NOT NULL REFERENCES copies(id),
    reservation_id INTEGER REFERENCES reservations(id),
    checked_out_at INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    checked_out_by INTEGER REFERENCES users(id),
    returned_at INTEGER,
    returned_by INTEGER REFERENCES users(id),
    return_condition TEXT CHECK (return_condition IN ('ok','damaged','lost')),
    note TEXT
  );
  CREATE INDEX loans_open ON loans(returned_at, due_at);
  CREATE INDEX loans_user ON loans(user_id, returned_at);
  CREATE UNIQUE INDEX loans_one_open_per_copy ON loans(copy_id) WHERE returned_at IS NULL;

  CREATE TABLE reading_list (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id INTEGER NOT NULL REFERENCES books(id),
    list TEXT NOT NULL CHECK (list IN ('want','read')),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, book_id, list)
  );

  CREATE TABLE reviews (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    book_id INTEGER NOT NULL REFERENCES books(id),
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    moderated_by INTEGER REFERENCES users(id),
    moderated_at INTEGER
  );
  CREATE INDEX reviews_book ON reviews(book_id, hidden);

  CREATE TABLE ratings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id INTEGER NOT NULL REFERENCES books(id),
    value INTEGER NOT NULL CHECK (value BETWEEN 1 AND 5),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, book_id)
  );

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    action TEXT NOT NULL,
    entity TEXT,
    entity_id INTEGER,
    details TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX audit_created ON audit_log(created_at);

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2: Okul kültürü — paneller, kültürel ve sanatsal etkinlikler ve "katılacağım" kayıtları.
  `
  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT,
    organizer TEXT,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cancelled')),
    created_by INTEGER REFERENCES users(id),
    created_at INTEGER NOT NULL,
    updated_at INTEGER
  );
  CREATE INDEX events_starts ON events(starts_at);

  CREATE TABLE event_attendance (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (event_id, user_id)
  );
  CREATE INDEX event_attendance_user ON event_attendance(user_id);
  `,
  // 3: "Okul personeli" (teacher) rolü — öğretmen ve diğer okul çalışanları; panele erişmez, yalnızca ödünç alır.
  // SQLite CHECK kısıtını değiştiremediği için tablo yeniden kurulur (yabancı anahtar denetimi bu sırada kapalıdır).
  `
  CREATE TABLE users_new (
    id INTEGER PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('student','teacher','staff','admin')),
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    full_name TEXT NOT NULL,
    grade TEXT,
    section TEXT,
    email TEXT,
    phone TEXT,
    password_hash TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    search_text TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );
  INSERT INTO users_new (id, role, username, full_name, grade, section, email, phone, password_hash, must_change_password, active, search_text, created_at, last_login_at)
    SELECT id, role, username, full_name, grade, section, email, phone, password_hash, must_change_password, active, search_text, created_at, last_login_at FROM users;
  DROP TABLE users;
  ALTER TABLE users_new RENAME TO users;
  `,
];

// BORROWER_ROLES: kitap ödünç alabilen tüm roller (öğrenci, okul personeli, kütüphane görevlisi, yönetici).
// MEMBER_ROLES: panele girmeyen, yalnızca ödünç alan üye rolleri; bunları kütüphane görevlisi de yönetebilir.
const BORROWER_ROLES = ['student', 'teacher', 'staff', 'admin'];
const MEMBER_ROLES = ['student', 'teacher'];

function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'macka.db');
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

  const cache = new Map();
  const stmt = sql => {
    let s = cache.get(sql);
    if (!s) { s = raw.prepare(sql); cache.set(sql, s); }
    return s;
  };
  let depth = 0;

  const db = {
    file,
    raw,
    all: (sql, ...params) => stmt(sql).all(...params),
    get: (sql, ...params) => stmt(sql).get(...params),
    run: (sql, ...params) => stmt(sql).run(...params),
    exec: sql => raw.exec(sql),
    // İç içe çağrılabilen işlem: en dıştaki çağrı BEGIN/COMMIT yapar, hata olursa her şey geri alınır.
    tx(fn) {
      if (depth > 0) { depth++; try { return fn(); } finally { depth--; } }
      raw.exec('BEGIN IMMEDIATE');
      depth = 1;
      try {
        const result = fn();
        raw.exec('COMMIT');
        return result;
      } catch (err) {
        try { raw.exec('ROLLBACK'); } catch { /* işlem zaten kapanmış olabilir */ }
        throw err;
      } finally {
        depth = 0;
      }
    },
    close: () => raw.close(),
  };

  migrate(db);
  return db;
}

function migrate(db) {
  const current = db.get('PRAGMA user_version').user_version;
  if (current < MIGRATIONS.length) {
    // Tablo yeniden kurulan sürümler için yabancı anahtarlar geçici olarak kapatılır (işlem dışında yapılmalı).
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      for (let version = current; version < MIGRATIONS.length; version++) {
        db.tx(() => {
          db.exec(MIGRATIONS[version]);
          const broken = db.all('PRAGMA foreign_key_check');
          if (broken.length) throw new Error(`Veritabanı güncellemesi ${version + 1} yabancı anahtar hatası üretti.`);
          db.exec(`PRAGMA user_version = ${version + 1}`);
        });
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    db.run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', key, value);
  }
}

function getSettings(db) {
  const rows = db.all('SELECT key, value FROM settings');
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return {
    loanDays: Number(map.loan_days || DEFAULT_SETTINGS.loan_days),
    requestLimit: Number(map.request_limit || DEFAULT_SETTINGS.request_limit),
    holdHours: Number(map.hold_hours || DEFAULT_SETTINGS.hold_hours),
    loanLimit: Number(map.loan_limit || DEFAULT_SETTINGS.loan_limit),
  };
}

function audit(db, userId, action, entity, entityId, details) {
  db.run(
    'INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId ?? null, action, entity ?? null, entityId ?? null,
    details === undefined ? null : (typeof details === 'string' ? details : JSON.stringify(details)),
    Date.now(),
  );
}

// Yedek: çalışan veritabanının tutarlı bir kopyası (VACUUM INTO), en yeni `keep` adet tutulur.
function backupDatabase(db, dataDir, keep = 14) {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+/, '');
  const target = path.join(dir, `macka-${stamp}.db`);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  const old = fs.readdirSync(dir).filter(f => /^macka-.*\.db$/.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return target;
}

module.exports = { openDatabase, getSettings, audit, backupDatabase, DEFAULT_SETTINGS, BORROWER_ROLES, MEMBER_ROLES, MIGRATIONS };
