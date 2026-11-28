'use strict';
// Okur raporu: seçilen dönemde kütüphaneyi kimin, ne kadar kullandığı.
// Etkinlik ölçüsü ödünç alınan kitaptır (dönem içinde teslim alınan ödünç kayıtları).
const { fail, endOfDayFromDateString, GRADES, normalizeGrade } = require('./util');

const DAY = 86400000;
const ROLE_GROUPS = {
  all: ['student', 'teacher', 'staff', 'admin'],
  student: ['student'],
  teacher: ['teacher'],
  staff: ['staff', 'admin'],
};
const ROLE_LABELS = { student: 'Öğrenci', teacher: 'Okul personeli', staff: 'Kütüphane personeli', admin: 'Kütüphane personeli' };

// Sıralama: Hazırlık, 9, 10, 11, 12; sınıfı belirtilmemiş en sonda.
const gradeRank = g => (g === 'H' ? 0 : Number(g) || 99);

function startOfDayFromDateString(value) {
  const end = endOfDayFromDateString(value);
  return end === null ? null : end - DAY + 1000;
}

function parseRange(query, now = Date.now()) {
  const to = query.to ? endOfDayFromDateString(query.to) : now;
  if (to === null) fail(400, 'Bitiş tarihi geçersiz.');
  const from = query.from ? startOfDayFromDateString(query.from) : startOfDayFromDateString(toDateString(to - 29 * DAY));
  if (from === null) fail(400, 'Başlangıç tarihi geçersiz.');
  if (from > to) fail(400, 'Başlangıç tarihi bitiş tarihinden sonra olamaz.');
  return { from, to };
}

function toDateString(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function readersReport(db, query = {}, now = Date.now()) {
  const { from, to } = parseRange(query, now);
  const roleKey = ROLE_GROUPS[query.role] ? query.role : 'all';
  const roles = ROLE_GROUPS[roleKey];
  const wantedGrade = normalizeGrade(query.grade);
  const grade = roleKey === 'student' && GRADES.includes(wantedGrade) ? wantedGrade : null;

  const userWhere = [`u.role IN (${roles.map(() => '?').join(',')})`];
  const userParams = [...roles];
  if (grade) { userWhere.push('u.grade = ?'); userParams.push(grade); }
  const userSql = userWhere.join(' AND ');

  // Dönem içinde en az bir kitap ödünç alan herkes (kapatılmış hesaplar da geçmiş için listelenir).
  const readers = db.all(
    `SELECT u.id, u.role, u.username, u.full_name AS fullName, u.grade, u.section, u.active,
            COUNT(l.id) AS loans,
            COUNT(DISTINCT l.book_id) AS books,
            MAX(l.checked_out_at) AS lastLoanAt,
            SUM(CASE WHEN (l.returned_at IS NOT NULL AND l.returned_at > l.due_at) OR (l.returned_at IS NULL AND l.due_at < ?) THEN 1 ELSE 0 END) AS late,
            SUM(CASE WHEN l.returned_at IS NULL THEN 1 ELSE 0 END) AS open
       FROM loans l JOIN users u ON u.id = l.user_id
      WHERE l.checked_out_at BETWEEN ? AND ? AND ${userSql}
      GROUP BY u.id
      ORDER BY loans DESC, books DESC, lastLoanAt DESC`,
    now, from, to, ...userParams,
  ).map(r => ({ ...r, active: Boolean(r.active) }));

  // Etkin (açık) hesaplar: aktif okur oranının paydası.
  const members = db.all(`SELECT u.id, u.role, u.grade, u.section FROM users u WHERE u.active = 1 AND ${userSql}`, ...userParams);
  const readerById = new Map(readers.map(r => [r.id, r]));
  const activeReaders = members.filter(m => readerById.has(m.id)).length;
  const totalLoans = readers.reduce((s, r) => s + r.loans, 0);

  // Kırılım: öğrenciler sınıf-şubeye, diğerleri role göre gruplanır.
  const gradeName = g => (g === 'H' ? 'Hazırlık' : g);
  const groupKey = u => (u.role === 'student' ? (u.grade ? `${gradeName(u.grade)}${u.section ? `-${u.section}` : ''}` : 'Sınıfı belirtilmemiş') : ROLE_LABELS[u.role]);
  const groups = new Map();
  const groupOf = u => {
    const key = groupKey(u);
    if (!groups.has(key)) groups.set(key, { group: key, isStudent: u.role === 'student', grade: u.grade || '', section: u.section || '', members: 0, readers: 0, loans: 0 });
    return groups.get(key);
  };
  for (const m of members) {
    const g = groupOf(m);
    g.members++;
    if (readerById.has(m.id)) g.readers++;
  }
  for (const r of readers) groupOf(r).loans += r.loans;
  const byGroup = [...groups.values()].sort((a, b) =>
    (b.isStudent - a.isStudent) || (gradeRank(a.grade) - gradeRank(b.grade)) || a.section.localeCompare(b.section, 'tr') || a.group.localeCompare(b.group, 'tr'))
    .map(({ isStudent, grade: _g, section: _s, ...g }) => ({ ...g, rate: g.members ? g.readers / g.members : 0 }));

  const topBooks = db.all(
    `SELECT b.id, b.title, b.author, COUNT(*) AS loans, COUNT(DISTINCT l.user_id) AS readers
       FROM loans l JOIN books b ON b.id = l.book_id JOIN users u ON u.id = l.user_id
      WHERE l.checked_out_at BETWEEN ? AND ? AND ${userSql}
      GROUP BY b.id ORDER BY loans DESC, readers DESC, b.title LIMIT 10`,
    from, to, ...userParams,
  );

  return {
    range: { from, to, fromDate: toDateString(from), toDate: toDateString(to) },
    filter: { role: roleKey, grade },
    summary: {
      totalLoans,
      readers: readers.length,
      activeReaders,
      members: members.length,
      inactiveMembers: members.length - activeReaders,
      rate: members.length ? activeReaders / members.length : 0,
      loansPerReader: readers.length ? totalLoans / readers.length : 0,
      lateLoans: readers.reduce((s, r) => s + r.late, 0),
    },
    readers,
    byGroup,
    topBooks,
  };
}

module.exports = { readersReport };
