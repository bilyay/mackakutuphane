'use strict';
const express = require('express');
const lib = require('../library');
const events = require('../events');
const { audit, BORROWER_ROLES } = require('../db');
const { fail, cleanText, optionalText, shortName, GRADES, normalizeGrade } = require('../util');

function studentRoutes(db, auth) {
  const router = express.Router();
  router.use(auth.requireUser);

  router.get('/books', (req, res) => {
    lib.expireReservations(db);
    res.json(lib.listBooks(db, {
      q: cleanText(req.query.q, 100),
      genre: cleanText(req.query.genre, 60),
      author: cleanText(req.query.author, 120),
      offset: req.query.offset,
      limit: req.query.limit,
    }));
  });

  router.get('/genres', (req, res) => res.json({ genres: lib.listGenres(db) }));

  router.get('/books/:id', (req, res) => {
    lib.expireReservations(db);
    const book = lib.getBook(db, req.params.id);
    if (!book) fail(404, 'Kitap bulunamadı.');
    const reviews = db.all(
      `SELECT v.id, v.text, v.created_at AS createdAt, u.full_name, v.user_id
         FROM reviews v JOIN users u ON u.id = v.user_id
        WHERE v.book_id = ? AND v.hidden = 0 ORDER BY v.created_at DESC LIMIT 100`,
      book.id,
    ).map(r => ({ id: r.id, text: r.text, createdAt: r.createdAt, name: shortName(r.full_name), mine: r.user_id === req.user.id }));
    res.json({ book, reviews });
  });

  router.get('/me/state', (req, res) => res.json(lib.studentState(db, req.user.id)));

  // Öğrenci, okul personeli, kütüphane görevlisi ve yönetici kendi adına ödünç isteyebilir.
  router.post('/requests', (req, res) => {
    if (!BORROWER_ROLES.includes(req.user.role)) fail(403, 'Bu hesap ödünç isteği oluşturamaz.');
    res.status(201).json(lib.createReservation(db, req.user.id, req.body?.bookId));
  });

  router.post('/requests/:id/cancel', (req, res) => {
    // Personel kendi panelinden iptal eder; burada herkes yalnızca kendi isteğini iptal edebilir.
    res.json(lib.cancelReservation(db, { id: req.user.id, role: 'student' }, req.params.id));
  });

  router.put('/lists/:list/:bookId', (req, res) => {
    const { list } = req.params;
    if (!['want', 'read'].includes(list)) fail(400, 'Geçersiz liste.');
    const book = lib.getBook(db, req.params.bookId, { includeInactive: true });
    if (!book) fail(404, 'Kitap bulunamadı.');
    db.run('INSERT OR IGNORE INTO reading_list (user_id, book_id, list, added_at) VALUES (?, ?, ?, ?)', req.user.id, book.id, list, Date.now());
    res.json({ ok: true });
  });

  router.delete('/lists/:list/:bookId', (req, res) => {
    db.run('DELETE FROM reading_list WHERE user_id = ? AND book_id = ? AND list = ?', req.user.id, Number(req.params.bookId), req.params.list);
    res.json({ ok: true });
  });

  router.put('/books/:id/rating', (req, res) => {
    const value = Number(req.body?.value);
    if (!Number.isInteger(value) || value < 1 || value > 5) fail(400, 'Puan 1 ile 5 arasında olmalı.');
    const book = lib.getBook(db, req.params.id);
    if (!book) fail(404, 'Kitap bulunamadı.');
    db.run(
      `INSERT INTO ratings (user_id, book_id, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, book_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      req.user.id, book.id, value, Date.now(),
    );
    res.json({ ok: true, book: lib.getBook(db, book.id) });
  });

  router.post('/books/:id/reviews', (req, res) => {
    const text = cleanText(req.body?.text, 500);
    if (text.length < 2) fail(400, 'Yorum boş olamaz.');
    const book = lib.getBook(db, req.params.id);
    if (!book) fail(404, 'Kitap bulunamadı.');
    const recent = db.get('SELECT COUNT(*) AS n FROM reviews WHERE user_id = ? AND created_at > ?', req.user.id, Date.now() - 60 * 1000).n;
    if (recent >= 3) fail(429, 'Çok kısa sürede çok fazla yorum gönderdin. Biraz sonra tekrar dene.');
    const id = Number(db.run('INSERT INTO reviews (user_id, book_id, text, created_at) VALUES (?, ?, ?, ?)', req.user.id, book.id, text, Date.now()).lastInsertRowid);
    audit(db, req.user.id, 'review.created', 'review', id, { bookId: book.id });
    res.status(201).json({ id });
  });

  // ---- Okul kültürü: etkinlikler ----
  router.get('/events', (req, res) => {
    const scope = req.query.scope === 'past' ? 'past' : 'upcoming';
    res.json({
      categories: events.EVENT_CATEGORIES,
      items: events.listEvents(db, { scope, category: cleanText(req.query.category, 20), userId: req.user.id, limit: scope === 'past' ? 60 : 100 }),
    });
  });

  router.put('/events/:id/attend', (req, res) => {
    const event = events.getEvent(db, req.params.id, req.user.id);
    if (!event) fail(404, 'Etkinlik bulunamadı.');
    if (event.status === 'cancelled') fail(409, 'Bu etkinlik iptal edildi.');
    if (event.past) fail(409, 'Bu etkinlik sona erdi.');
    db.run('INSERT OR IGNORE INTO event_attendance (event_id, user_id, created_at) VALUES (?, ?, ?)', event.id, req.user.id, Date.now());
    res.json({ event: events.getEvent(db, event.id, req.user.id) });
  });

  router.delete('/events/:id/attend', (req, res) => {
    const event = events.getEvent(db, req.params.id, req.user.id);
    if (!event) fail(404, 'Etkinlik bulunamadı.');
    db.run('DELETE FROM event_attendance WHERE event_id = ? AND user_id = ?', event.id, req.user.id);
    res.json({ event: events.getEvent(db, event.id, req.user.id) });
  });

  router.put('/me/profile', (req, res) => {
    // Sınıf ve şube yalnızca öğrenciler için anlamlı; diğer hesaplarda boş tutulur.
    const isStudent = req.user.role === 'student';
    const grade = isStudent ? normalizeGrade(req.body?.grade) : '';
    if (isStudent && !GRADES.includes(grade)) fail(400, 'Geçersiz sınıf düzeyi.');
    const email = optionalText(req.body?.email, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'E-posta adresi geçerli görünmüyor.');
    const phone = optionalText(req.body?.phone, 24);
    if (phone && !/^[0-9 +()-]{7,24}$/.test(phone)) fail(400, 'Telefon numarası geçerli görünmüyor.');
    const section = isStudent ? (optionalText(req.body?.section, 4)?.toLocaleUpperCase('tr') ?? null) : null;
    db.run('UPDATE users SET grade = ?, section = ?, email = ?, phone = ? WHERE id = ?', grade || null, section, email, phone, req.user.id);
    const u = db.get('SELECT grade, section, email, phone FROM users WHERE id = ?', req.user.id);
    res.json({ profile: u });
  });

  return router;
}

module.exports = { studentRoutes };
