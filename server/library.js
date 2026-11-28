'use strict';
const { getSettings, audit } = require('./db');
const { fail, searchKey, endOfDayAfterDays, startOfToday } = require('./util');

const HOUR = 3600 * 1000;

const BOOK_COLUMNS = `
  b.id, b.title, b.author, b.genre, b.summary, b.isbn, b.publisher, b.publish_year AS publishYear,
  b.shelf, b.cover, b.active,
  (SELECT COUNT(*) FROM copies c WHERE c.book_id = b.id AND c.status = 'available') AS available,
  (SELECT COUNT(*) FROM copies c WHERE c.book_id = b.id AND c.status IN ('available','reserved','loaned')) AS total,
  (SELECT ROUND(AVG(value), 1) FROM ratings r WHERE r.book_id = b.id) AS rating,
  (SELECT COUNT(*) FROM ratings r WHERE r.book_id = b.id) AS ratingCount,
  (SELECT COUNT(*) FROM reviews v WHERE v.book_id = b.id AND v.hidden = 0) AS reviewCount`;

const likeEscape = s => s.replace(/[\\%_]/g, ch => `\\${ch}`);

// Süresi dolan 24 saatlik ayırmaları kapatır ve kopyaları yeniden rafa (uygun) alır.
function expireReservations(db, now = Date.now()) {
  const due = db.all("SELECT id, copy_id, user_id, book_id FROM reservations WHERE status = 'awaiting_pickup' AND expires_at <= ?", now);
  if (!due.length) return 0;
  db.tx(() => {
    for (const r of due) {
      const changed = db.run("UPDATE reservations SET status = 'expired', closed_at = ? WHERE id = ? AND status = 'awaiting_pickup'", now, r.id).changes;
      if (!changed) continue;
      db.run("UPDATE copies SET status = 'available' WHERE id = ? AND status = 'reserved'", r.copy_id);
      audit(db, null, 'reservation.expired', 'reservation', r.id, describe(db, r.user_id, r.book_id, r.copy_id));
    }
  });
  db.live?.publish(['circulation']);
  return due.length;
}

function buildBookFilter({ q, genre, author, includeInactive = false } = {}) {
  const where = [];
  const params = [];
  if (!includeInactive) where.push('b.active = 1');
  for (const word of searchKey(q || '').split(' ').filter(Boolean).slice(0, 8)) {
    where.push("b.search_text LIKE ? ESCAPE '\\'");
    params.push(`%${likeEscape(word)}%`);
  }
  if (genre) { where.push('b.genre = ?'); params.push(String(genre)); }
  if (author) { where.push('b.author = ?'); params.push(String(author)); }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

function listBooks(db, { q, genre, author, offset = 0, limit = 12, includeInactive = false } = {}) {
  const filter = buildBookFilter({ q, genre, author, includeInactive });
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 12));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const total = db.get(`SELECT COUNT(*) AS n FROM books b ${filter.sql}`, ...filter.params).n;
  const items = db.all(
    `SELECT ${BOOK_COLUMNS} FROM books b ${filter.sql} ORDER BY b.search_text LIMIT ? OFFSET ?`,
    ...filter.params, safeLimit, safeOffset,
  );
  return { items, total, offset: safeOffset, limit: safeLimit };
}

function getBook(db, id, { includeInactive = false } = {}) {
  return db.get(`SELECT ${BOOK_COLUMNS} FROM books b WHERE b.id = ? ${includeInactive ? '' : 'AND b.active = 1'}`, Number(id)) || null;
}

function getBooksByIds(db, ids) {
  const unique = [...new Set(ids.map(Number).filter(Number.isInteger))];
  if (!unique.length) return [];
  return db.all(`SELECT ${BOOK_COLUMNS} FROM books b WHERE b.id IN (${unique.map(() => '?').join(',')})`, ...unique);
}

function listGenres(db) {
  return db.all("SELECT DISTINCT genre FROM books WHERE active = 1 AND genre <> ''")
    .map(r => r.genre)
    .sort((a, b) => a.localeCompare(b, 'tr'));
}

function bookSearchText(book) {
  return searchKey(book.title, book.author, book.genre, book.summary, book.isbn, book.publisher);
}

// Öğrencinin ekranı için tek seferde tüm kişisel durum.
function studentState(db, userId) {
  expireReservations(db);
  const since = Date.now() - 48 * HOUR;
  const requests = db.all(
    `SELECT r.id, r.book_id AS bookId, r.created_at AS createdAt, r.expires_at AS expiresAt, r.status,
            r.cancel_reason AS cancelReason, c.barcode
       FROM reservations r JOIN copies c ON c.id = r.copy_id
      WHERE r.user_id = ? AND (r.status = 'awaiting_pickup' OR (r.status IN ('expired','staff_cancelled') AND r.closed_at >= ?))
      ORDER BY r.created_at DESC`,
    userId, since,
  );
  const loans = db.all(
    `SELECT l.id, l.book_id AS bookId, l.checked_out_at AS checkedOutAt, l.due_at AS dueAt, c.barcode
       FROM loans l JOIN copies c ON c.id = l.copy_id
      WHERE l.user_id = ? AND l.returned_at IS NULL ORDER BY l.due_at`,
    userId,
  );
  const lists = db.all('SELECT book_id AS bookId, list FROM reading_list WHERE user_id = ? ORDER BY added_at DESC', userId);
  const ratings = Object.fromEntries(db.all('SELECT book_id, value FROM ratings WHERE user_id = ?', userId).map(r => [r.book_id, r.value]));
  const want = lists.filter(l => l.list === 'want').map(l => l.bookId);
  const read = lists.filter(l => l.list === 'read').map(l => l.bookId);
  const books = getBooksByIds(db, [...requests.map(r => r.bookId), ...loans.map(l => l.bookId), ...want, ...read]);
  const settings = getSettings(db);
  return { requests, loans, want, read, ratings, books, settings: { requestLimit: settings.requestLimit, holdHours: settings.holdHours, loanLimit: settings.loanLimit } };
}

const openLoanCount = (db, userId) => db.get('SELECT COUNT(*) AS n FROM loans WHERE user_id = ? AND returned_at IS NULL', userId).n;

// Masada teslim: kişinin üzerindeki (Çantam) kitap sayısı ödünç sınırına ulaştıysa yeni kitap verilmez.
function assertLoanLimit(db, userId) {
  const { loanLimit } = getSettings(db);
  const open = openLoanCount(db, userId);
  if (open >= loanLimit) fail(409, `Bu kişinin üzerinde zaten ${open} kitap var (en fazla ${loanLimit}). Yeni kitap vermeden önce bir kitabı iade almalısınız.`);
}

function createReservation(db, userId, bookId) {
  return db.tx(() => {
    const now = Date.now();
    expireReservations(db, now);
    const settings = getSettings(db);
    const book = db.get('SELECT id, title FROM books WHERE id = ? AND active = 1', Number(bookId));
    if (!book) fail(404, 'Kitap bulunamadı.');
    const activeCount = db.get("SELECT COUNT(*) AS n FROM reservations WHERE user_id = ? AND status = 'awaiting_pickup'", userId).n;
    if (activeCount >= settings.requestLimit) fail(409, `Ödünç listen dolu (${settings.requestLimit}/${settings.requestLimit}). Önce bir isteği iptal et.`);
    // Çantamdaki kitaplar ile bekleyen istekler birlikte ödünç sınırını aşamaz.
    const loanCount = openLoanCount(db, userId);
    if (loanCount + activeCount >= settings.loanLimit) {
      fail(409, `Aynı anda en fazla ${settings.loanLimit} kitap ödünç alabilirsin (Çantamda ${loanCount}, bekleyen isteklerin ${activeCount}). Yeni istek için önce bir kitabı iade et ya da bir isteği iptal et.`);
    }
    if (db.get("SELECT 1 FROM reservations WHERE user_id = ? AND book_id = ? AND status = 'awaiting_pickup'", userId, book.id)) fail(409, 'Bu kitap zaten ödünç listende.');
    if (db.get('SELECT 1 FROM loans WHERE user_id = ? AND book_id = ? AND returned_at IS NULL', userId, book.id)) fail(409, 'Bu kitap şu anda sende.');
    const copy = db.get("SELECT id, barcode FROM copies WHERE book_id = ? AND status = 'available' ORDER BY id LIMIT 1", book.id);
    if (!copy) fail(409, 'Bu kitaptan şu an uygun kopya yok.');
    db.run("UPDATE copies SET status = 'reserved' WHERE id = ? AND status = 'available'", copy.id);
    const expiresAt = now + settings.holdHours * HOUR;
    const id = Number(db.run(
      "INSERT INTO reservations (user_id, book_id, copy_id, created_at, expires_at, status) VALUES (?, ?, ?, ?, ?, 'awaiting_pickup')",
      userId, book.id, copy.id, now, expiresAt,
    ).lastInsertRowid);
    audit(db, userId, 'reservation.created', 'reservation', id, { title: book.title, barcode: copy.barcode });
    return { id, bookId: book.id, barcode: copy.barcode, createdAt: now, expiresAt, status: 'awaiting_pickup', title: book.title };
  });
}

// Öğrenci kendi isteğini veya personel herhangi bir isteği iptal eder; kopya yeniden uygun olur.
function cancelReservation(db, actor, reservationId, { reason } = {}) {
  return db.tx(() => {
    expireReservations(db);
    const r = db.get('SELECT id, user_id, book_id, copy_id, status FROM reservations WHERE id = ?', Number(reservationId));
    const isStaff = actor.role === 'staff' || actor.role === 'admin';
    if (!r || (!isStaff && r.user_id !== actor.id)) fail(404, 'İstek bulunamadı.');
    if (r.status !== 'awaiting_pickup') fail(409, 'Bu istek artık etkin değil.');
    const status = isStaff && r.user_id !== actor.id ? 'staff_cancelled' : 'cancelled';
    db.run('UPDATE reservations SET status = ?, closed_at = ?, closed_by = ?, cancel_reason = ? WHERE id = ?', status, Date.now(), actor.id, reason || null, r.id);
    db.run("UPDATE copies SET status = 'available' WHERE id = ? AND status = 'reserved'", r.copy_id);
    audit(db, actor.id, status === 'cancelled' ? 'reservation.cancelled' : 'reservation.staff_cancelled', 'reservation', r.id, { ...describe(db, r.user_id, r.book_id, r.copy_id), reason: reason || undefined });
    return { id: r.id, status };
  });
}

function resolveDueAt(db, dueAt) {
  if (dueAt === undefined || dueAt === null || dueAt === '') return endOfDayAfterDays(getSettings(db).loanDays);
  if (!Number.isFinite(dueAt) || dueAt < startOfToday()) fail(400, 'Son teslim tarihi bugünden önce olamaz.');
  return dueAt;
}

// İşlem geçmişinde okunabilir olsun diye kayda kitap adı, okul no / kullanıcı adı ve barkod eklenir.
function describe(db, userId, bookId, copyId) {
  return {
    title: db.get('SELECT title FROM books WHERE id = ?', bookId)?.title,
    username: db.get('SELECT username FROM users WHERE id = ?', userId)?.username,
    barcode: db.get('SELECT barcode FROM copies WHERE id = ?', copyId)?.barcode,
  };
}

function openLoan(db, staffId, { userId, bookId, copyId, reservationId, dueAt }) {
  db.run("UPDATE copies SET status = 'loaned' WHERE id = ?", copyId);
  const now = Date.now();
  const id = Number(db.run(
    'INSERT INTO loans (user_id, book_id, copy_id, reservation_id, checked_out_at, due_at, checked_out_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    userId, bookId, copyId, reservationId ?? null, now, dueAt, staffId,
  ).lastInsertRowid);
  audit(db, staffId, 'loan.checked_out', 'loan', id, { ...describe(db, userId, bookId, copyId), reservationId: reservationId ?? undefined, dueAt });
  return { id, userId, bookId, copyId, checkedOutAt: now, dueAt };
}

// Ayırmadaki kitabı fiziksel olarak teslim etme. Öğrenci aynı kitabın başka bir kopyasını getirdiyse barkodla değiştirilebilir.
function checkoutReservation(db, staffId, reservationId, { dueAt, barcode } = {}) {
  return db.tx(() => {
    expireReservations(db);
    const r = db.get('SELECT * FROM reservations WHERE id = ?', Number(reservationId));
    if (!r) fail(404, 'İstek bulunamadı.');
    if (r.status !== 'awaiting_pickup') fail(409, 'Bu istek artık etkin değil (süresi dolmuş veya iptal edilmiş olabilir).');
    assertLoanLimit(db, r.user_id);
    let copyId = r.copy_id;
    if (barcode) {
      const copy = db.get('SELECT id, book_id, status FROM copies WHERE barcode = ?', String(barcode).trim());
      if (!copy) fail(404, 'Bu barkoda ait kopya bulunamadı.');
      if (copy.book_id !== r.book_id) fail(409, 'Okutulan barkod istenen kitaba ait değil.');
      if (copy.id !== r.copy_id) {
        if (copy.status !== 'available') fail(409, 'Okutulan kopya şu anda uygun değil.');
        db.run("UPDATE copies SET status = 'available' WHERE id = ? AND status = 'reserved'", r.copy_id);
        copyId = copy.id;
      }
    }
    const due = resolveDueAt(db, dueAt);
    db.run("UPDATE reservations SET status = 'fulfilled', closed_at = ?, closed_by = ?, copy_id = ? WHERE id = ?", Date.now(), staffId, copyId, r.id);
    return openLoan(db, staffId, { userId: r.user_id, bookId: r.book_id, copyId, reservationId: r.id, dueAt: due });
  });
}

// İstek olmadan kütüphanede doğrudan ödünç verme (okul no / kullanıcı adı + barkod).
// Öğrenciler, okul personeli, kütüphane görevlileri ve yönetici ödünç alabilir.
function directCheckout(db, staffId, { username, barcode, dueAt }) {
  return db.tx(() => {
    expireReservations(db);
    const student = db.get('SELECT id, full_name, active FROM users WHERE username = ?', String(username || '').trim());
    if (!student) fail(404, 'Bu okul numarası / kullanıcı adına ait hesap bulunamadı.');
    if (!student.active) fail(409, 'Bu hesap kapalı.');
    const copy = db.get('SELECT id, book_id, status FROM copies WHERE barcode = ?', String(barcode || '').trim());
    if (!copy) fail(404, 'Bu barkoda ait kopya bulunamadı.');
    const due = resolveDueAt(db, dueAt);
    // Öğrencinin bu kitap için bekleyen isteği varsa, istek bu teslimle tamamlanır.
    const pending = db.get("SELECT id, copy_id FROM reservations WHERE user_id = ? AND book_id = ? AND status = 'awaiting_pickup'", student.id, copy.book_id);
    if (copy.status === 'reserved' && (!pending || pending.copy_id !== copy.id)) fail(409, 'Bu kopya başka bir kullanıcı için ayrılmış.');
    if (copy.status !== 'available' && copy.status !== 'reserved') fail(409, `Bu kopya şu anda verilemez (durum: ${copyStatusLabel(copy.status)}).`);
    if (db.get('SELECT 1 FROM loans WHERE user_id = ? AND book_id = ? AND returned_at IS NULL', student.id, copy.book_id)) fail(409, 'Bu kitap zaten bu kullanıcıda.');
    assertLoanLimit(db, student.id);
    if (pending) {
      if (pending.copy_id !== copy.id) db.run("UPDATE copies SET status = 'available' WHERE id = ? AND status = 'reserved'", pending.copy_id);
      db.run("UPDATE reservations SET status = 'fulfilled', closed_at = ?, closed_by = ?, copy_id = ? WHERE id = ?", Date.now(), staffId, copy.id, pending.id);
    }
    return openLoan(db, staffId, { userId: student.id, bookId: copy.book_id, copyId: copy.id, reservationId: pending?.id, dueAt: due });
  });
}

function returnLoan(db, staffId, { loanId, barcode, condition = 'ok', note }) {
  if (!['ok', 'damaged', 'lost'].includes(condition)) fail(400, 'Geçersiz iade durumu.');
  return db.tx(() => {
    let loan;
    if (loanId) loan = db.get('SELECT * FROM loans WHERE id = ? AND returned_at IS NULL', Number(loanId));
    else if (barcode) loan = db.get('SELECT l.* FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.barcode = ? AND l.returned_at IS NULL', String(barcode).trim());
    if (!loan) fail(404, barcode ? 'Bu barkoda ait açık ödünç kaydı yok.' : 'Açık ödünç kaydı bulunamadı.');
    const now = Date.now();
    db.run('UPDATE loans SET returned_at = ?, returned_by = ?, return_condition = ?, note = ? WHERE id = ?', now, staffId, condition, note || null, loan.id);
    const copyStatus = condition === 'ok' ? 'available' : condition;
    db.run('UPDATE copies SET status = ? WHERE id = ?', copyStatus, loan.copy_id);
    audit(db, staffId, 'loan.returned', 'loan', loan.id, { ...describe(db, loan.user_id, loan.book_id, loan.copy_id), condition, late: now > loan.due_at });
    return { id: loan.id, returnedAt: now, condition, late: now > loan.due_at };
  });
}

function changeLoanDue(db, staffId, loanId, dueAt) {
  return db.tx(() => {
    const loan = db.get('SELECT id, due_at, user_id, book_id, copy_id FROM loans WHERE id = ? AND returned_at IS NULL', Number(loanId));
    if (!loan) fail(404, 'Açık ödünç kaydı bulunamadı.');
    if (!Number.isFinite(dueAt) || dueAt < startOfToday()) fail(400, 'Son teslim tarihi bugünden önce olamaz.');
    db.run('UPDATE loans SET due_at = ? WHERE id = ?', dueAt, loan.id);
    audit(db, staffId, 'loan.due_changed', 'loan', loan.id, { ...describe(db, loan.user_id, loan.book_id, loan.copy_id), from: loan.due_at, to: dueAt });
    return { id: loan.id, dueAt };
  });
}

const COPY_STATUS_LABELS = {
  available: 'rafta', reserved: 'ayrıldı', loaned: 'ödünçte', damaged: 'hasarlı', lost: 'kayıp', archived: 'arşivde',
};
const copyStatusLabel = status => COPY_STATUS_LABELS[status] || status;

module.exports = {
  expireReservations, listBooks, getBook, getBooksByIds, listGenres, bookSearchText, studentState,
  createReservation, cancelReservation, checkoutReservation, directCheckout, returnLoan, changeLoanDue,
  copyStatusLabel, BOOK_COLUMNS,
};
