'use strict';
// Okul kültürü: paneller, söyleşiler, kültürel ve sanatsal etkinlikler. Personel ekler, öğrenciler takip eder.
const { fail, cleanText, optionalText } = require('./util');

const EVENT_CATEGORIES = {
  panel: 'Panel',
  soylesi: 'Söyleşi',
  konferans: 'Konferans / Seminer',
  konser: 'Konser / Müzik',
  tiyatro: 'Tiyatro / Gösteri',
  sergi: 'Sergi',
  atolye: 'Atölye',
  yarisma: 'Yarışma',
  gezi: 'Gezi',
  toren: 'Tören / Kutlama',
  spor: 'Spor',
  diger: 'Diğer',
};

const EVENT_COLUMNS = `e.id, e.title, e.category, e.description, e.location, e.organizer,
  e.starts_at AS startsAt, e.ends_at AS endsAt, e.status, e.created_at AS createdAt,
  (SELECT COUNT(*) FROM event_attendance a WHERE a.event_id = e.id) AS attendCount`;

// Bitiş saati girilmediyse etkinlik başlangıçtan 2 saat sonrasına kadar "yaklaşan" listesinde kalır.
const DEFAULT_DURATION = 2 * 60 * 60 * 1000;
const END_EXPR = `COALESCE(e.ends_at, e.starts_at + ${DEFAULT_DURATION})`;

function readEventInput(body) {
  const event = {
    title: cleanText(body.title, 200),
    category: String(body.category || ''),
    description: cleanText(body.description, 3000),
    location: optionalText(body.location, 120),
    organizer: optionalText(body.organizer, 120),
    startsAt: Number(body.startsAt),
    endsAt: body.endsAt === '' || body.endsAt === null || body.endsAt === undefined ? null : Number(body.endsAt),
  };
  if (!event.title) fail(400, 'Etkinlik adı gerekli.');
  if (!EVENT_CATEGORIES[event.category]) fail(400, 'Geçersiz etkinlik türü.');
  if (!Number.isInteger(event.startsAt) || event.startsAt <= 0) fail(400, 'Başlangıç tarihi ve saati geçersiz.');
  if (event.endsAt !== null) {
    if (!Number.isInteger(event.endsAt)) fail(400, 'Bitiş tarihi ve saati geçersiz.');
    if (event.endsAt < event.startsAt) fail(400, 'Bitiş zamanı başlangıçtan önce olamaz.');
  }
  return event;
}

function listEvents(db, { scope = 'upcoming', category, userId, limit = 100 } = {}) {
  const now = Date.now();
  const where = [];
  const params = [];
  if (scope === 'upcoming') { where.push(`${END_EXPR} >= ?`); params.push(now); }
  else if (scope === 'past') { where.push(`${END_EXPR} < ?`); params.push(now); }
  if (category && EVENT_CATEGORIES[category]) { where.push('e.category = ?'); params.push(category); }
  const order = scope === 'past' ? 'e.starts_at DESC' : 'e.starts_at ASC';
  const n = Math.min(300, Math.max(1, Number(limit) || 100));
  const attending = userId ? ', EXISTS (SELECT 1 FROM event_attendance a WHERE a.event_id = e.id AND a.user_id = ?) AS attending' : '';
  const rows = db.all(
    `SELECT ${EVENT_COLUMNS}${attending} FROM events e ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT ${n}`,
    ...(userId ? [userId] : []), ...params,
  );
  return rows.map(r => decorate(r, now));
}

function getEvent(db, id, userId) {
  const attending = userId ? ', EXISTS (SELECT 1 FROM event_attendance a WHERE a.event_id = e.id AND a.user_id = ?) AS attending' : '';
  const row = db.get(`SELECT ${EVENT_COLUMNS}${attending} FROM events e WHERE e.id = ?`, ...(userId ? [userId] : []), Number(id));
  return row ? decorate(row, Date.now()) : null;
}

function decorate(r, now) {
  const end = r.endsAt ?? r.startsAt + DEFAULT_DURATION;
  return {
    ...r,
    categoryLabel: EVENT_CATEGORIES[r.category] || r.category,
    attending: r.attending === undefined ? undefined : Boolean(r.attending),
    past: end < now,
  };
}

module.exports = { EVENT_CATEGORIES, readEventInput, listEvents, getEvent };
