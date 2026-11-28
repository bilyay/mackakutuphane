'use strict';
const express = require('express');
const lib = require('../library');
const events = require('../events');
const { readersReport } = require('../reports');
const { audit, getSettings, backupDatabase, MEMBER_ROLES } = require('../db');
const { hashPassword, generatePassword, validateNewPassword } = require('../auth');
const {
  fail, cleanText, optionalText, searchKey, endOfDayFromDateString, parseCsv,
  GRADES, GRADE_SQL_ORDER, normalizeGrade, splitGradeSection,
} = require('../util');

const COPY_STATUSES_EDITABLE = ['available', 'damaged', 'lost', 'archived'];
const likeEscape = s => s.replace(/[\\%_]/g, ch => `\\${ch}`);

function parseDue(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const due = endOfDayFromDateString(value);
  if (due === null) fail(400, 'Son teslim tarihi geçersiz.');
  return due;
}

function nextBarcode(db) {
  const row = db.get("SELECT MAX(CAST(SUBSTR(barcode, 4) AS INTEGER)) AS n FROM copies WHERE barcode GLOB 'MK-[0-9]*'");
  let n = (row.n || 0) + 1;
  while (db.get('SELECT 1 FROM copies WHERE barcode = ?', `MK-${String(n).padStart(6, '0')}`)) n++;
  return `MK-${String(n).padStart(6, '0')}`;
}

function addCopy(db, bookId, barcode) {
  const code = cleanText(barcode, 40) || nextBarcode(db);
  if (db.get('SELECT 1 FROM copies WHERE barcode = ?', code)) fail(409, `"${code}" barkodu zaten kullanılıyor.`);
  const id = Number(db.run("INSERT INTO copies (book_id, barcode, status, created_at) VALUES (?, ?, 'available', ?)", bookId, code, Date.now()).lastInsertRowid);
  return { id, barcode: code };
}

function readBookInput(body, { partial = false } = {}) {
  const book = {
    title: cleanText(body.title, 200),
    author: cleanText(body.author, 120),
    genre: cleanText(body.genre, 60),
    summary: cleanText(body.summary, 2000),
    isbn: optionalText(body.isbn, 20),
    publisher: optionalText(body.publisher, 120),
    publishYear: body.publishYear === '' || body.publishYear === null || body.publishYear === undefined ? null : Number(body.publishYear),
    shelf: optionalText(body.shelf, 40),
    cover: Number(body.cover) || null,
  };
  if (!partial || body.title !== undefined) if (!book.title) fail(400, 'Kitap adı gerekli.');
  if (!partial || body.author !== undefined) if (!book.author) fail(400, 'Yazar adı gerekli.');
  if (book.publishYear !== null && (!Number.isInteger(book.publishYear) || book.publishYear < 1000 || book.publishYear > 2100)) fail(400, 'Basım yılı geçersiz.');
  if (book.cover !== null && (book.cover < 1 || book.cover > 15)) book.cover = null;
  return book;
}

function insertBook(db, input) {
  const id = Number(db.run(
    `INSERT INTO books (title, author, genre, summary, isbn, publisher, publish_year, shelf, cover, search_text, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.title, input.author, input.genre, input.summary, input.isbn, input.publisher, input.publishYear, input.shelf,
    1, lib.bookSearchText(input), Date.now(),
  ).lastInsertRowid);
  db.run('UPDATE books SET cover = ? WHERE id = ?', input.cover || ((id - 1) % 15) + 1, id);
  return id;
}

function userSearchText(username, fullName) {
  return searchKey(username, fullName);
}

function staffRoutes(db, auth, config) {
  const router = express.Router();
  const staffOnly = auth.requireRole('staff', 'admin');
  const adminOnly = auth.requireRole('admin');
  router.use(staffOnly);

  // ---- Özet ----
  router.get('/summary', (req, res) => {
    lib.expireReservations(db);
    const now = Date.now();
    const one = (sql, ...p) => db.get(sql, ...p).n;
    res.json({
      books: one('SELECT COUNT(*) AS n FROM books WHERE active = 1'),
      copies: one("SELECT COUNT(*) AS n FROM copies WHERE status IN ('available','reserved','loaned')"),
      available: one("SELECT COUNT(*) AS n FROM copies WHERE status = 'available'"),
      awaiting: one("SELECT COUNT(*) AS n FROM reservations WHERE status = 'awaiting_pickup'"),
      openLoans: one('SELECT COUNT(*) AS n FROM loans WHERE returned_at IS NULL'),
      overdue: one('SELECT COUNT(*) AS n FROM loans WHERE returned_at IS NULL AND due_at < ?', now),
      students: one("SELECT COUNT(*) AS n FROM users WHERE role = 'student' AND active = 1"),
      teachers: one("SELECT COUNT(*) AS n FROM users WHERE role = 'teacher' AND active = 1"),
      returnedToday: one('SELECT COUNT(*) AS n FROM loans WHERE returned_at >= ?', new Date().setHours(0, 0, 0, 0)),
      settings: getSettings(db),
    });
  });

  // ---- Bekleyen istekler (24 saatlik ayırmalar) ----
  router.get('/requests', (req, res) => {
    lib.expireReservations(db);
    res.json({
      items: db.all(
        `SELECT r.id, r.created_at AS createdAt, r.expires_at AS expiresAt, b.id AS bookId, b.title, b.author, c.barcode, b.shelf,
                u.id AS userId, u.username, u.full_name AS fullName, u.grade, u.section
           FROM reservations r JOIN books b ON b.id = r.book_id JOIN copies c ON c.id = r.copy_id JOIN users u ON u.id = r.user_id
          WHERE r.status = 'awaiting_pickup' ORDER BY r.expires_at`,
      ),
    });
  });

  router.post('/requests/:id/checkout', (req, res) => {
    res.json(lib.checkoutReservation(db, req.user.id, req.params.id, { dueAt: parseDue(req.body?.dueDate), barcode: cleanText(req.body?.barcode, 40) || undefined }));
  });

  router.post('/requests/:id/cancel', (req, res) => {
    res.json(lib.cancelReservation(db, req.user, req.params.id, { reason: optionalText(req.body?.reason, 200) }));
  });

  // ---- Ödünç ve iade ----
  router.get('/loans', (req, res) => {
    const filter = String(req.query.filter || 'open');
    const q = searchKey(cleanText(req.query.q, 100));
    const where = [];
    const params = [];
    if (filter === 'overdue') { where.push('l.returned_at IS NULL AND l.due_at < ?'); params.push(Date.now()); }
    else if (filter === 'returned') where.push('l.returned_at IS NOT NULL');
    else where.push('l.returned_at IS NULL');
    for (const word of q.split(' ').filter(Boolean).slice(0, 6)) {
      where.push("(u.search_text LIKE ? ESCAPE '\\' OR b.search_text LIKE ? ESCAPE '\\' OR c.barcode LIKE ? ESCAPE '\\')");
      const like = `%${likeEscape(word)}%`;
      params.push(like, like, like);
    }
    const order = filter === 'returned' ? 'l.returned_at DESC' : 'l.due_at';
    res.json({
      items: db.all(
        `SELECT l.id, l.checked_out_at AS checkedOutAt, l.due_at AS dueAt, l.returned_at AS returnedAt, l.return_condition AS returnCondition,
                b.id AS bookId, b.title, b.author, c.barcode, u.id AS userId, u.username, u.full_name AS fullName, u.grade, u.section
           FROM loans l JOIN books b ON b.id = l.book_id JOIN copies c ON c.id = l.copy_id JOIN users u ON u.id = l.user_id
          WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 300`,
        ...params,
      ),
    });
  });

  router.post('/loans', (req, res) => {
    res.status(201).json(lib.directCheckout(db, req.user.id, {
      username: cleanText(req.body?.username, 60), barcode: cleanText(req.body?.barcode, 40), dueAt: parseDue(req.body?.dueDate),
    }));
  });

  router.post('/loans/:id/return', (req, res) => {
    res.json(lib.returnLoan(db, req.user.id, { loanId: req.params.id, condition: req.body?.condition || 'ok', note: optionalText(req.body?.note, 300) }));
  });

  router.post('/returns', (req, res) => {
    const barcode = cleanText(req.body?.barcode, 40);
    if (!barcode) fail(400, 'Barkod gerekli.');
    res.json(lib.returnLoan(db, req.user.id, { barcode, condition: req.body?.condition || 'ok', note: optionalText(req.body?.note, 300) }));
  });

  router.put('/loans/:id/due', (req, res) => {
    const due = parseDue(req.body?.dueDate);
    if (due === undefined) fail(400, 'Son teslim tarihi gerekli.');
    res.json(lib.changeLoanDue(db, req.user.id, req.params.id, due));
  });

  // ---- Barkod / okul no ile hızlı sorgu (ödünç masası) ----
  router.get('/lookup/copy/:barcode', (req, res) => {
    lib.expireReservations(db);
    const copy = db.get(
      `SELECT c.id, c.barcode, c.status, b.id AS bookId, b.title, b.author FROM copies c JOIN books b ON b.id = c.book_id WHERE c.barcode = ?`,
      cleanText(req.params.barcode, 40),
    );
    if (!copy) fail(404, 'Bu barkoda ait kopya bulunamadı.');
    const loan = db.get(
      `SELECT l.id, l.due_at AS dueAt, u.username, u.full_name AS fullName FROM loans l JOIN users u ON u.id = l.user_id
        WHERE l.copy_id = ? AND l.returned_at IS NULL`, copy.id,
    );
    const reservation = db.get(
      `SELECT r.id, r.expires_at AS expiresAt, u.username, u.full_name AS fullName FROM reservations r JOIN users u ON u.id = r.user_id
        WHERE r.copy_id = ? AND r.status = 'awaiting_pickup'`, copy.id,
    );
    res.json({ copy, loan: loan || null, reservation: reservation || null });
  });

  // Ödünç alacak kişiyi bulur: öğrenci, okul personeli, kütüphane görevlisi veya yönetici.
  router.get('/lookup/student/:username', (req, res) => {
    lib.expireReservations(db);
    const u = db.get('SELECT id, role, username, full_name AS fullName, grade, section, active FROM users WHERE username = ?', cleanText(req.params.username, 60));
    if (!u) fail(404, 'Bu okul numarası / kullanıcı adına ait hesap bulunamadı.');
    const loans = db.all(
      `SELECT l.id, l.due_at AS dueAt, b.title, c.barcode FROM loans l JOIN books b ON b.id = l.book_id JOIN copies c ON c.id = l.copy_id
        WHERE l.user_id = ? AND l.returned_at IS NULL ORDER BY l.due_at`, u.id,
    );
    const requests = db.all(
      `SELECT r.id, r.expires_at AS expiresAt, b.title, c.barcode FROM reservations r JOIN books b ON b.id = r.book_id JOIN copies c ON c.id = r.copy_id
        WHERE r.user_id = ? AND r.status = 'awaiting_pickup' ORDER BY r.expires_at`, u.id,
    );
    res.json({ student: u, loans, requests });
  });

  // ---- Katalog ----
  router.get('/books', (req, res) => {
    lib.expireReservations(db);
    res.json(lib.listBooks(db, {
      q: cleanText(req.query.q, 100), genre: cleanText(req.query.genre, 60),
      offset: req.query.offset, limit: req.query.limit || 50, includeInactive: req.query.archived === '1',
    }));
  });

  router.get('/books/:id', (req, res) => {
    lib.expireReservations(db);
    const book = lib.getBook(db, req.params.id, { includeInactive: true });
    if (!book) fail(404, 'Kitap bulunamadı.');
    const copies = db.all(
      `SELECT c.id, c.barcode, c.status, c.note,
              (SELECT u.full_name FROM loans l JOIN users u ON u.id = l.user_id WHERE l.copy_id = c.id AND l.returned_at IS NULL) AS loanedTo,
              (SELECT l.due_at FROM loans l WHERE l.copy_id = c.id AND l.returned_at IS NULL) AS dueAt,
              (SELECT u.full_name FROM reservations r JOIN users u ON u.id = r.user_id WHERE r.copy_id = c.id AND r.status = 'awaiting_pickup') AS reservedFor
         FROM copies c WHERE c.book_id = ? ORDER BY c.id`,
      book.id,
    );
    res.json({ book, copies });
  });

  router.post('/books', (req, res) => {
    const input = readBookInput(req.body || {});
    const copyCount = Math.min(50, Math.max(0, Number(req.body?.copyCount ?? 1) || 0));
    const barcodes = Array.isArray(req.body?.barcodes) ? req.body.barcodes.map(b => cleanText(b, 40)).filter(Boolean) : [];
    const result = db.tx(() => {
      const id = insertBook(db, input);
      const copies = barcodes.length ? barcodes.map(code => addCopy(db, id, code)) : Array.from({ length: copyCount }, () => addCopy(db, id));
      audit(db, req.user.id, 'book.created', 'book', id, { title: input.title, copies: copies.length });
      return { id, copies };
    });
    res.status(201).json(result);
  });

  // CSV ile toplu kitap ekleme. Zorunlu sütunlar: kitap_adi, yazar. İsteğe bağlı: tur, ozet, isbn, yayinevi,
  // basim_yili, raf, kopya_sayisi, barkod (birden çok barkod "|" ile ayrılır).
  // Katalogda aynı ISBN'li ya da aynı ad+yazarlı kitap varsa yeni kayıt açılmaz, o kitaba kopya eklenir.
  router.post('/books/import', (req, res) => {
    const rows = parseCsv(req.body?.csv);
    if (!rows.length) fail(400, 'CSV dosyası boş.');
    const header = rows[0].map(h => searchKey(h).replace(/[\s.]+/g, '_'));
    const col = (...names) => header.findIndex(h => names.includes(h));
    const idx = {
      title: col('kitap_adi', 'kitap', 'ad', 'adi', 'baslik', 'eser_adi', 'title'),
      author: col('yazar', 'yazari', 'yazar_adi', 'author'),
      genre: col('tur', 'turu', 'kategori', 'genre'),
      summary: col('ozet', 'aciklama', 'summary'),
      isbn: col('isbn'),
      publisher: col('yayinevi', 'yayin_evi', 'publisher'),
      publishYear: col('basim_yili', 'yil', 'yayin_yili', 'publish_year'),
      shelf: col('raf', 'raf_no', 'konum', 'shelf'),
      copyCount: col('kopya_sayisi', 'kopya', 'adet', 'copies'),
      barcodes: col('barkod', 'barkodlar', 'barcode'),
    };
    if (idx.title < 0 || idx.author < 0) fail(400, 'CSV başlık satırında en az "kitap_adi" ve "yazar" sütunları olmalı.');
    if (rows.length > 3001) fail(400, 'Tek seferde en fazla 3000 satır yüklenebilir.');
    const created = [];
    const merged = [];
    const errors = [];
    let copyTotal = 0;
    db.tx(() => {
      rows.slice(1).forEach((r, i) => {
        const line = i + 2;
        const get = k => (idx[k] >= 0 ? r[idx[k]] || '' : '');
        // Her satır kendi kayıt noktasında çalışır; hatalı satır yarım kitap/kopya bırakmaz.
        db.exec('SAVEPOINT book_row');
        try {
          const input = readBookInput({
            title: get('title'), author: get('author'), genre: get('genre'), summary: get('summary'), isbn: get('isbn'),
            publisher: get('publisher'), publishYear: get('publishYear'), shelf: get('shelf'),
          });
          const barcodes = get('barcodes').split(/[|,\s]+/).map(b => cleanText(b, 40)).filter(Boolean);
          const rawCount = get('copyCount');
          const count = rawCount === '' ? 1 : Number(rawCount);
          if (!barcodes.length && (!Number.isInteger(count) || count < 0 || count > 50)) throw new Error(`Geçersiz kopya sayısı: "${rawCount}" (0-50 arası olmalı).`);
          const existing = (input.isbn && db.get('SELECT id FROM books WHERE isbn = ? AND active = 1', input.isbn))
            || db.get('SELECT id FROM books WHERE active = 1 AND title = ? COLLATE NOCASE AND author = ? COLLATE NOCASE', input.title, input.author);
          const id = existing ? existing.id : insertBook(db, input);
          const copies = barcodes.length ? barcodes.map(code => addCopy(db, id, code)) : Array.from({ length: count }, () => addCopy(db, id));
          db.exec('RELEASE book_row');
          const item = { line, id, title: input.title, author: input.author, barcodes: copies.map(c => c.barcode) };
          (existing ? merged : created).push(item);
          copyTotal += copies.length;
        } catch (err) {
          db.exec('ROLLBACK TO book_row; RELEASE book_row');
          errors.push({ line, message: err.message });
        }
      });
      audit(db, req.user.id, 'book.imported', 'book', null, { created: created.length, merged: merged.length, copies: copyTotal, errors: errors.length });
    });
    res.json({ created, merged, copies: copyTotal, errors });
  });

  router.put('/books/:id', (req, res) => {
    const existing = db.get('SELECT * FROM books WHERE id = ?', Number(req.params.id));
    if (!existing) fail(404, 'Kitap bulunamadı.');
    const input = readBookInput(req.body || {});
    db.run(
      `UPDATE books SET title = ?, author = ?, genre = ?, summary = ?, isbn = ?, publisher = ?, publish_year = ?, shelf = ?, cover = ?, search_text = ? WHERE id = ?`,
      input.title, input.author, input.genre, input.summary, input.isbn, input.publisher, input.publishYear, input.shelf,
      input.cover || existing.cover, lib.bookSearchText(input), existing.id,
    );
    audit(db, req.user.id, 'book.updated', 'book', existing.id, { title: input.title });
    res.json({ book: lib.getBook(db, existing.id, { includeInactive: true }) });
  });

  // Silme yerine arşivleme: geçmiş ödünç kayıtları korunur, kitap öğrenci kataloğundan kalkar.
  router.post('/books/:id/archive', (req, res) => {
    const archived = req.body?.archived !== false;
    const book = db.get('SELECT id, title FROM books WHERE id = ?', Number(req.params.id));
    if (!book) fail(404, 'Kitap bulunamadı.');
    if (archived) {
      const busy = db.get("SELECT COUNT(*) AS n FROM copies WHERE book_id = ? AND status IN ('reserved','loaned')", book.id).n;
      if (busy) fail(409, 'Ödünçte veya ayrılmış kopyası olan kitap arşivlenemez. Önce iade/iptal işlemlerini tamamlayın.');
    }
    db.run('UPDATE books SET active = ? WHERE id = ?', archived ? 0 : 1, book.id);
    audit(db, req.user.id, archived ? 'book.archived' : 'book.restored', 'book', book.id, { title: book.title });
    res.json({ ok: true });
  });

  router.post('/books/:id/copies', (req, res) => {
    const book = db.get('SELECT id FROM books WHERE id = ?', Number(req.params.id));
    if (!book) fail(404, 'Kitap bulunamadı.');
    const count = Math.min(50, Math.max(1, Number(req.body?.count) || 1));
    const barcode = cleanText(req.body?.barcode, 40);
    const copies = db.tx(() => {
      const added = barcode ? [addCopy(db, book.id, barcode)] : Array.from({ length: count }, () => addCopy(db, book.id));
      audit(db, req.user.id, 'copy.added', 'book', book.id, { barcodes: added.map(c => c.barcode) });
      return added;
    });
    res.status(201).json({ copies });
  });

  router.put('/copies/:id', (req, res) => {
    const copy = db.get('SELECT id, status, barcode FROM copies WHERE id = ?', Number(req.params.id));
    if (!copy) fail(404, 'Kopya bulunamadı.');
    const status = String(req.body?.status || copy.status);
    if (['reserved', 'loaned'].includes(copy.status) && status !== copy.status) fail(409, 'Ayrılmış veya ödünçteki kopyanın durumu buradan değiştirilemez; önce iptal/iade yapın.');
    if (status !== copy.status && !COPY_STATUSES_EDITABLE.includes(status)) fail(400, 'Geçersiz kopya durumu.');
    const note = req.body?.note === undefined ? undefined : optionalText(req.body.note, 200);
    db.run('UPDATE copies SET status = ?, note = COALESCE(?, note) WHERE id = ?', status, note ?? null, copy.id);
    audit(db, req.user.id, 'copy.updated', 'copy', copy.id, { barcode: copy.barcode, from: copy.status, to: status });
    res.json({ ok: true });
  });

  // ---- Kullanıcılar ----
  router.get('/users', (req, res) => {
    const role = req.query.role === 'staff' ? ['staff', 'admin'] : req.query.role === 'teacher' ? ['teacher'] : ['student'];
    const where = [`role IN (${role.map(() => '?').join(',')})`];
    const params = [...role];
    if (req.query.inactive !== '1') where.push('active = 1');
    for (const word of searchKey(cleanText(req.query.q, 100)).split(' ').filter(Boolean).slice(0, 6)) {
      where.push("search_text LIKE ? ESCAPE '\\'");
      params.push(`%${likeEscape(word)}%`);
    }
    res.json({
      items: db.all(
        `SELECT u.id, u.role, u.username, u.full_name AS fullName, u.grade, u.section, u.email, u.phone, u.active,
                u.must_change_password AS mustChangePassword, u.last_login_at AS lastLoginAt,
                (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id AND l.returned_at IS NULL) AS openLoans,
                (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id AND l.returned_at IS NULL AND l.due_at < ?) AS overdueLoans
           FROM users u WHERE ${where.join(' AND ')} ORDER BY ${GRADE_SQL_ORDER}, u.section, u.username LIMIT 500`,
        Date.now(), ...params,
      ),
    });
  });

  function createUser(actor, input) {
    const role = input.role || 'student';
    if (!['student', 'teacher', 'staff', 'admin'].includes(role)) fail(400, 'Geçersiz rol.');
    // Öğrenci ve okul personeli hesaplarını görevli de açabilir; panel yetkisi olan hesapları yalnızca yönetici açar.
    if (!MEMBER_ROLES.includes(role) && actor.role !== 'admin') fail(403, 'Kütüphane personeli hesaplarını yalnızca yönetici oluşturabilir.');
    const username = cleanText(input.username, 60);
    const fullName = cleanText(input.fullName, 120);
    if (!username || !/^[\p{L}\p{N}._-]+$/u.test(username)) fail(400, `Geçersiz kullanıcı adı/okul no: "${username}". Boşluk kullanmayın.`);
    if (!fullName) fail(400, 'Ad soyad gerekli.');
    const grade = role === 'student' ? normalizeGrade(input.grade) : null;
    if (role === 'student' && grade && !GRADES.includes(grade)) fail(400, `Geçersiz sınıf: "${input.grade}". Hazırlık, 9, 10, 11 veya 12 olmalı.`);
    if (db.get('SELECT 1 FROM users WHERE username = ?', username)) fail(409, `"${username}" zaten kayıtlı.`);
    const password = input.password ? validateNewPassword(input.password) : generatePassword();
    const id = Number(db.run(
      `INSERT INTO users (role, username, full_name, grade, section, email, phone, password_hash, must_change_password, search_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      role, username, fullName, grade || null, optionalText(input.section, 4)?.toLocaleUpperCase('tr') ?? null,
      optionalText(input.email, 120), optionalText(input.phone, 24), hashPassword(password), userSearchText(username, fullName), Date.now(),
    ).lastInsertRowid);
    audit(db, actor.id, 'user.created', 'user', id, { username, role });
    return { id, username, fullName, password };
  }

  router.post('/users', (req, res) => {
    res.status(201).json(db.tx(() => createUser(req.user, req.body || {})));
  });

  router.put('/users/:id', (req, res) => {
    const u = db.get('SELECT * FROM users WHERE id = ?', Number(req.params.id));
    if (!u) fail(404, 'Kullanıcı bulunamadı.');
    if (!MEMBER_ROLES.includes(u.role) && req.user.role !== 'admin') fail(403, 'Kütüphane personeli hesaplarını yalnızca yönetici düzenleyebilir.');
    const body = req.body || {};
    const fullName = body.fullName === undefined ? u.full_name : cleanText(body.fullName, 120);
    if (!fullName) fail(400, 'Ad soyad gerekli.');
    const grade = body.grade === undefined ? u.grade : (normalizeGrade(body.grade) || null);
    if (u.role === 'student' && grade && !GRADES.includes(grade)) fail(400, 'Geçersiz sınıf düzeyi.');
    const active = body.active === undefined ? u.active : (body.active ? 1 : 0);
    if (!active && u.id === req.user.id) fail(400, 'Kendi hesabınızı kapatamazsınız.');
    if (!active && u.role === 'admin' && db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").n <= 1) fail(400, 'Son yönetici hesabı kapatılamaz.');
    let role = u.role;
    if (body.role !== undefined && body.role !== u.role) {
      if (req.user.role !== 'admin' || MEMBER_ROLES.includes(u.role) || !['staff', 'admin'].includes(body.role)) fail(403, 'Rol değiştirilemez.');
      if (u.role === 'admin' && db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").n <= 1) fail(400, 'Son yönetici hesabının rolü değiştirilemez.');
      role = body.role;
    }
    db.tx(() => {
      db.run(
        'UPDATE users SET full_name = ?, grade = ?, section = ?, email = ?, phone = ?, active = ?, role = ?, search_text = ? WHERE id = ?',
        fullName, grade,
        body.section === undefined ? u.section : (optionalText(body.section, 4)?.toLocaleUpperCase('tr') ?? null),
        body.email === undefined ? u.email : optionalText(body.email, 120),
        body.phone === undefined ? u.phone : optionalText(body.phone, 24),
        active, role, userSearchText(u.username, fullName), u.id,
      );
      if (!active) db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
      audit(db, req.user.id, 'user.updated', 'user', u.id, { username: u.username, active: Boolean(active), role });
    });
    res.json({ ok: true });
  });

  router.post('/users/:id/reset-password', (req, res) => {
    const u = db.get('SELECT id, role, username FROM users WHERE id = ?', Number(req.params.id));
    if (!u) fail(404, 'Kullanıcı bulunamadı.');
    if (!MEMBER_ROLES.includes(u.role) && req.user.role !== 'admin') fail(403, 'Kütüphane personeli şifrelerini yalnızca yönetici sıfırlayabilir.');
    const password = generatePassword();
    db.tx(() => {
      db.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', hashPassword(password), u.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
      audit(db, req.user.id, 'user.password_reset', 'user', u.id, { username: u.username });
    });
    res.json({ username: u.username, password });
  });

  // CSV ile toplu öğrenci ekleme. Sütunlar: okul_no, ad_soyad, sinif, sube (isteğe bağlı: eposta, telefon).
  // Kayıtlı okul numaralarında ad/sınıf/şube güncellenir; şifreye dokunulmaz (yeni öğretim yılı geçişi için).
  router.post('/users/import', (req, res) => {
    const rows = parseCsv(req.body?.csv);
    if (!rows.length) fail(400, 'CSV dosyası boş.');
    const header = rows[0].map(h => searchKey(h).replace(/[\s.]+/g, '_'));
    const col = (...names) => header.findIndex(h => names.includes(h));
    const idx = {
      username: col('okul_no', 'okul_numarasi', 'numara', 'no', 'ogrenci_no', 'username'),
      fullName: col('ad_soyad', 'adi_soyadi', 'ad_soyadi', 'isim', 'full_name', 'ad'),
      grade: col('sinif', 'sinif_duzeyi', 'grade'),
      section: col('sube', 'section'),
      email: col('eposta', 'e_posta', 'email'),
      phone: col('telefon', 'tel', 'phone'),
    };
    if (idx.username < 0 || idx.fullName < 0) fail(400, 'CSV başlık satırında en az "okul_no" ve "ad_soyad" sütunları olmalı.');
    if (rows.length > 3001) fail(400, 'Tek seferde en fazla 3000 öğrenci yüklenebilir.');
    const created = [];
    const updated = [];
    const errors = [];
    db.tx(() => {
      rows.slice(1).forEach((r, i) => {
        const line = i + 2;
        const get = k => (idx[k] >= 0 ? r[idx[k]] || '' : '');
        // "11-A", "11/A", "Hazırlık-A" gibi birleşik sınıf yazımı da kabul edilir.
        let grade = get('grade');
        let section = get('section');
        const combined = splitGradeSection(grade);
        if (combined && !section) ({ grade, section } = combined);
        const username = cleanText(get('username'), 60);
        try {
          const existing = db.get('SELECT id, role FROM users WHERE username = ?', username);
          if (existing) {
            if (existing.role !== 'student') throw new Error(`"${username}" bir personel hesabı, değiştirilmedi.`);
            const fullName = cleanText(get('fullName'), 120);
            const g = normalizeGrade(grade);
            if (g && !GRADES.includes(g)) throw new Error(`Geçersiz sınıf: "${grade}". Hazırlık, 9, 10, 11 veya 12 olmalı.`);
            db.run(
              'UPDATE users SET full_name = COALESCE(NULLIF(?, \'\'), full_name), grade = COALESCE(NULLIF(?, \'\'), grade), section = COALESCE(NULLIF(?, \'\'), section), active = 1, search_text = ? WHERE id = ?',
              fullName, g, cleanText(section, 4).toLocaleUpperCase('tr'), userSearchText(username, fullName), existing.id,
            );
            updated.push(username);
          } else {
            created.push(createUser(req.user, { username, fullName: get('fullName'), grade, section, email: get('email'), phone: get('phone') }));
          }
        } catch (err) {
          errors.push({ line, message: err.message });
        }
      });
      audit(db, req.user.id, 'user.imported', 'user', null, { created: created.length, updated: updated.length, errors: errors.length });
    });
    res.json({ created, updated, errors });
  });

  // ---- Okul kültürü: etkinlikler ----
  router.get('/events', (req, res) => {
    const scope = ['upcoming', 'past', 'all'].includes(req.query.scope) ? req.query.scope : 'upcoming';
    res.json({ categories: events.EVENT_CATEGORIES, items: events.listEvents(db, { scope, limit: 300 }) });
  });

  router.post('/events', (req, res) => {
    const e = events.readEventInput(req.body || {});
    const id = Number(db.run(
      `INSERT INTO events (title, category, description, location, organizer, starts_at, ends_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      e.title, e.category, e.description, e.location, e.organizer, e.startsAt, e.endsAt, req.user.id, Date.now(),
    ).lastInsertRowid);
    audit(db, req.user.id, 'event.created', 'event', id, { title: e.title });
    res.status(201).json({ event: events.getEvent(db, id) });
  });

  router.put('/events/:id', (req, res) => {
    const existing = events.getEvent(db, req.params.id);
    if (!existing) fail(404, 'Etkinlik bulunamadı.');
    const e = events.readEventInput(req.body || {});
    db.run(
      `UPDATE events SET title = ?, category = ?, description = ?, location = ?, organizer = ?, starts_at = ?, ends_at = ?, updated_at = ? WHERE id = ?`,
      e.title, e.category, e.description, e.location, e.organizer, e.startsAt, e.endsAt, Date.now(), existing.id,
    );
    audit(db, req.user.id, 'event.updated', 'event', existing.id, { title: e.title });
    res.json({ event: events.getEvent(db, existing.id) });
  });

  // İptal edilen etkinlik silinmez; öğrenciler listede "İptal edildi" olarak görür.
  router.post('/events/:id/cancel', (req, res) => {
    const existing = events.getEvent(db, req.params.id);
    if (!existing) fail(404, 'Etkinlik bulunamadı.');
    const cancelled = req.body?.cancelled !== false;
    db.run('UPDATE events SET status = ?, updated_at = ? WHERE id = ?', cancelled ? 'cancelled' : 'scheduled', Date.now(), existing.id);
    audit(db, req.user.id, cancelled ? 'event.cancelled' : 'event.restored', 'event', existing.id, { title: existing.title });
    res.json({ event: events.getEvent(db, existing.id) });
  });

  router.delete('/events/:id', (req, res) => {
    const existing = events.getEvent(db, req.params.id);
    if (!existing) fail(404, 'Etkinlik bulunamadı.');
    db.run('DELETE FROM events WHERE id = ?', existing.id);
    audit(db, req.user.id, 'event.deleted', 'event', existing.id, { title: existing.title });
    res.json({ ok: true });
  });

  router.get('/events/:id/attendees', (req, res) => {
    const event = events.getEvent(db, req.params.id);
    if (!event) fail(404, 'Etkinlik bulunamadı.');
    const items = db.all(
      `SELECT u.username, u.full_name AS fullName, u.grade, u.section, u.role, a.created_at AS createdAt
         FROM event_attendance a JOIN users u ON u.id = a.user_id
        WHERE a.event_id = ? ORDER BY ${GRADE_SQL_ORDER}, u.section, u.full_name`,
      event.id,
    );
    res.json({ event, items });
  });

  // ---- Yorum denetimi ----
  router.get('/reviews', (req, res) => {
    res.json({
      items: db.all(
        `SELECT v.id, v.text, v.created_at AS createdAt, v.hidden, b.id AS bookId, b.title, u.username, u.full_name AS fullName
           FROM reviews v JOIN books b ON b.id = v.book_id JOIN users u ON u.id = v.user_id
          ${req.query.hidden === '1' ? 'WHERE v.hidden = 1' : ''} ORDER BY v.created_at DESC LIMIT 200`,
      ),
    });
  });

  router.post('/reviews/:id/visibility', (req, res) => {
    const review = db.get('SELECT id FROM reviews WHERE id = ?', Number(req.params.id));
    if (!review) fail(404, 'Yorum bulunamadı.');
    const hidden = req.body?.hidden ? 1 : 0;
    db.run('UPDATE reviews SET hidden = ?, moderated_by = ?, moderated_at = ? WHERE id = ?', hidden, req.user.id, Date.now(), review.id);
    audit(db, req.user.id, hidden ? 'review.hidden' : 'review.shown', 'review', review.id);
    res.json({ ok: true });
  });

  // ---- İşlem geçmişi ----
  router.get('/audit', (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    res.json({
      items: db.all(
        `SELECT a.id, a.action, a.entity, a.entity_id AS entityId, a.details, a.created_at AS createdAt, u.username, u.full_name AS fullName
           FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ? OFFSET ?`,
        limit, offset,
      ).map(r => ({ ...r, details: r.details ? safeJson(r.details) : null })),
    });
  });

  // ---- Raporlar: aktif okurlar ----
  // ?from=YYYY-MM-DD&to=YYYY-MM-DD&role=all|student|teacher|staff&grade=H|9..12 (varsayılan: son 30 gün, herkes)
  router.get('/reports/readers', (req, res) => {
    res.json(readersReport(db, {
      from: cleanText(req.query.from, 10), to: cleanText(req.query.to, 10),
      role: cleanText(req.query.role, 10), grade: cleanText(req.query.grade, 2),
    }));
  });

  // ---- Ayarlar ve yedek (yönetici) ----
  router.get('/settings', (req, res) => res.json(getSettings(db)));

  router.put('/settings', adminOnly, (req, res) => {
    const body = req.body || {};
    const limits = { loanDays: ['loan_days', 1, 120], requestLimit: ['request_limit', 1, 10], holdHours: ['hold_hours', 1, 168], loanLimit: ['loan_limit', 1, 20] };
    db.tx(() => {
      for (const [field, [key, min, max]] of Object.entries(limits)) {
        if (body[field] === undefined) continue;
        const value = Number(body[field]);
        if (!Number.isInteger(value) || value < min || value > max) fail(400, `${field} ${min}–${max} arasında bir tam sayı olmalı.`);
        db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value));
      }
      audit(db, req.user.id, 'settings.updated', 'settings', null, body);
    });
    res.json(getSettings(db));
  });

  router.post('/backup', adminOnly, (req, res) => {
    const file = backupDatabase(db, config.dataDir, config.backupKeep);
    audit(db, req.user.id, 'backup.created', 'backup', null, { file: require('node:path').basename(file) });
    res.json({ file: require('node:path').basename(file) });
  });

  return router;
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return text; }
}

module.exports = { staffRoutes, nextBarcode, addCopy };
