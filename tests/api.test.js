'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.TZ = 'Europe/Istanbul';
const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');

let server, base, db, live, dataDir;

// Çerezleri hatırlayan küçük istemci: her "tarayıcı" ayrı oturum tutar.
function client() {
  let cookie = '';
  return async function call(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  };
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'macka-test-'));
  const config = { ...loadConfig({}), dataDir, adminUsername: 'admin', adminPassword: 'yonetici-sifre', silent: true };
  const created = createApp(config, { log: () => {} });
  db = created.db;
  live = created.live;
  await new Promise(resolve => { server = created.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(() => {
  live.close();
  server.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const admin = client();
const student = client();
const other = client();
let bookId, singleCopyBookId, studentTempPassword;

test('giriş yapılmadan API kapalı', async () => {
  assert.equal((await client()('GET', '/books')).status, 401);
  assert.equal((await client()('GET', '/staff/summary')).status, 401);
});

test('yönetici girişi ve hatalı şifre', async () => {
  assert.equal((await admin('POST', '/auth/login', { username: 'admin', password: 'yanlis' })).status, 401);
  const res = await admin('POST', '/auth/login', { username: 'admin', password: 'yonetici-sifre' });
  assert.equal(res.status, 200);
  assert.equal(res.data.user.role, 'admin');
});

test('JSON olmayan veya başka siteden gelen değişiklik isteği reddedilir', async () => {
  const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=admin' });
  assert.equal(res.status, 415);
  const cross = await admin('POST', '/auth/logout', {}, { Origin: 'https://kotu-site.example' });
  assert.equal(cross.status, 403);
});

test('personel kitap ve kopya ekler', async () => {
  const res = await admin('POST', '/staff/books', { title: 'Şeker Portakalı', author: 'José Mauro de Vasconcelos', genre: 'Roman', copyCount: 2 });
  assert.equal(res.status, 201);
  assert.equal(res.data.copies.length, 2);
  assert.match(res.data.copies[0].barcode, /^MK-\d{6}$/);
  bookId = res.data.id;
  const single = await admin('POST', '/staff/books', { title: 'Dune', author: 'Frank Herbert', genre: 'Bilim Kurgu', barcodes: ['DUNE-1'] });
  singleCopyBookId = single.data.id;
  for (const t of ['Kitap A', 'Kitap B', 'Kitap C']) await admin('POST', '/staff/books', { title: t, author: 'Yazar', copyCount: 1 });
  assert.equal((await admin('POST', '/staff/books/' + bookId + '/copies', { barcode: 'DUNE-1' })).status, 409, 'aynı barkod iki kez kullanılamaz');
});

test('CSV ile öğrenci yükleme (noktalı virgül, Türkçe başlık)', async () => {
  const csv = 'Okul No;Ad Soyad;Sınıf;Şube\n2001;Ayşe Kaya;11-A;\n2002;Can Öz;10;B\n;Eksik Numara;9;A\n2003;Hatalı Sınıf;14;A';
  const res = await admin('POST', '/staff/users/import', { csv });
  assert.equal(res.status, 200);
  assert.equal(res.data.created.length, 2);
  assert.equal(res.data.errors.length, 2);
  studentTempPassword = res.data.created.find(c => c.username === '2001').password;
  const users = await admin('GET', '/staff/users?q=ayse');
  assert.equal(users.data.items[0].grade, '11');
  assert.equal(users.data.items[0].section, 'A');
});

test('CSV ile toplu kitap ekleme', async () => {
  const csv = [
    'Kitap Adı;Yazar;Tür;ISBN;Raf;Kopya Sayısı;Barkod',
    'Toplu Kitap Bir;Yazar A;Roman;9780000000011;A-1;2;',
    'Toplu Kitap İki;Yazar B;Şiir;;B-2;;TOPLU-1|TOPLU-2|TOPLU-3',
    ';Adsız Yazar;Roman;;;;',
    'Hatalı Barkod;Yazar C;Roman;;;;TOPLU-1',
    'Toplu Kitap Bir;Yazar A;Roman;9780000000011;A-1;1;',
    'Çok Kopya;Yazar D;Roman;;;99;',
  ].join('\n');
  const res = await admin('POST', '/staff/books/import', { csv });
  assert.equal(res.status, 200);
  assert.equal(res.data.created.length, 2);
  assert.equal(res.data.merged.length, 1);
  assert.equal(res.data.copies, 6);
  assert.deepEqual(res.data.errors.map(e => e.line), [4, 5, 7]);
  // Hatalı satır yarım kitap bırakmamalı.
  assert.equal((await admin('GET', '/staff/books?q=hatali barkod')).data.total, 0);
  const one = await admin('GET', `/staff/books/${res.data.created[0].id}`);
  assert.equal(one.data.copies.length, 3);
  assert.equal((await admin('POST', '/staff/books/import', { csv: 'ad;soyad\nx;y' })).status, 400);
});

test('öğrenci ilk girişte şifresini değiştirmek zorunda', async () => {
  const login = await student('POST', '/auth/login', { username: '2001', password: studentTempPassword });
  assert.equal(login.data.user.mustChangePassword, true);
  const blocked = await student('GET', '/books');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await student('POST', '/auth/password', { currentPassword: studentTempPassword, newPassword: 'kisa' })).status, 400);
  assert.equal((await student('POST', '/auth/password', { currentPassword: studentTempPassword, newPassword: 'yeni-sifre-123' })).status, 200);
  assert.equal((await student('GET', '/books')).status, 200);
});

test('öğrenci personel uçlarına erişemez', async () => {
  assert.equal((await student('GET', '/staff/summary')).status, 403);
});

test('okul etkinlikleri: personel ekler, öğrenci takip eder ve katılım bildirir', async () => {
  const day = 86400000;
  const base = { category: 'panel', location: 'Konferans salonu', organizer: 'Bilişim Bölümü', description: 'Satır 1\nSatır 2' };
  assert.equal((await admin('POST', '/staff/events', { ...base, title: '', startsAt: Date.now() + day })).status, 400);
  assert.equal((await admin('POST', '/staff/events', { ...base, title: 'X', category: 'yok', startsAt: Date.now() + day })).status, 400);
  assert.equal((await admin('POST', '/staff/events', { ...base, title: 'X', startsAt: Date.now() + day, endsAt: Date.now() })).status, 400);

  const panel = await admin('POST', '/staff/events', { ...base, title: 'Yapay Zekâ Paneli', startsAt: Date.now() + 2 * day, endsAt: Date.now() + 2 * day + 7200000 });
  assert.equal(panel.status, 201);
  const concert = await admin('POST', '/staff/events', { ...base, title: 'Bahar Konseri', category: 'konser', startsAt: Date.now() + 5 * day });
  const past = await admin('POST', '/staff/events', { ...base, title: 'Eski Sergi', category: 'sergi', startsAt: Date.now() - 3 * day });
  assert.equal(past.data.event.past, true);

  // Öğrenci personel uçlarına erişemez, ama etkinlikleri görür.
  assert.equal((await student('POST', '/staff/events', { ...base, title: 'Y', startsAt: Date.now() + day })).status, 403);
  const upcoming = await student('GET', '/events');
  assert.equal(upcoming.status, 200);
  assert.deepEqual(upcoming.data.items.map(e => e.title), ['Yapay Zekâ Paneli', 'Bahar Konseri']);
  assert.equal(upcoming.data.items[0].categoryLabel, 'Panel');
  assert.equal(upcoming.data.items[0].description, 'Satır 1\nSatır 2');
  assert.equal(upcoming.data.categories.konser, 'Konser / Müzik');
  assert.deepEqual((await student('GET', '/events?category=konser')).data.items.map(e => e.title), ['Bahar Konseri']);
  assert.deepEqual((await student('GET', '/events?scope=past')).data.items.map(e => e.title), ['Eski Sergi']);

  // Katılım bildirme ve geri alma.
  const attend = await student('PUT', `/events/${panel.data.event.id}/attend`, {});
  assert.equal(attend.data.event.attending, true);
  assert.equal(attend.data.event.attendCount, 1);
  await student('PUT', `/events/${panel.data.event.id}/attend`, {}); // iki kez basmak sayıyı artırmaz
  await other('POST', '/auth/login', { username: 'admin', password: 'yonetici-sifre' });
  assert.equal((await other('PUT', `/events/${panel.data.event.id}/attend`, {})).data.event.attendCount, 2);
  assert.equal((await student('PUT', `/events/${past.data.event.id}/attend`, {})).status, 409);
  const attendees = await admin('GET', `/staff/events/${panel.data.event.id}/attendees`);
  assert.equal(attendees.data.items.length, 2);
  assert.ok(attendees.data.items.some(a => a.username === '2001'));
  assert.equal((await other('DELETE', `/events/${panel.data.event.id}/attend`)).data.event.attendCount, 1);
  await other('POST', '/auth/logout', {});

  // Düzenleme, iptal ve silme.
  const edited = await admin('PUT', `/staff/events/${concert.data.event.id}`, { ...base, title: 'Bahar Konseri (Okul Korosu)', category: 'konser', startsAt: Date.now() + 6 * day });
  assert.equal(edited.data.event.title, 'Bahar Konseri (Okul Korosu)');
  assert.equal((await admin('POST', `/staff/events/${panel.data.event.id}/cancel`, {})).data.event.status, 'cancelled');
  const afterCancel = (await student('GET', '/events')).data.items.find(e => e.id === panel.data.event.id);
  assert.equal(afterCancel.status, 'cancelled');
  assert.equal(afterCancel.attending, true);
  assert.equal((await student('PUT', `/events/${panel.data.event.id}/attend`, {})).status, 409);
  assert.equal((await admin('DELETE', `/staff/events/${past.data.event.id}`)).status, 200);
  assert.equal((await admin('GET', '/staff/events?scope=all')).data.items.length, 2);
  const actions = new Set((await admin('GET', '/staff/audit')).data.items.map(i => i.action));
  for (const a of ['event.created', 'event.updated', 'event.cancelled', 'event.deleted']) assert.ok(actions.has(a), a);
});

// Canlı akışı açar; gelen olayları biriktirir ve belirli bir olayı bekleyebilir.
async function openStream(username, password) {
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const ctrl = new AbortController();
  const res = await fetch(`${base}/live`, { headers: { Cookie: cookie }, signal: ctrl.signal });
  const events = [];
  let buffer = '';
  const waiters = [];
  (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, i); buffer = buffer.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event) events.push({ event, data: data ? JSON.parse(data) : null });
          waiters.forEach(w => w());
        }
      }
    } catch { /* kapatıldı */ }
  })();
  const waitFor = (pred, ms = 2000) => new Promise((resolve, reject) => {
    const check = () => { const hit = events.find(pred); if (hit) { resolve(hit); return true; } return false; };
    if (check()) return;
    const timer = setTimeout(() => reject(new Error(`olay gelmedi: ${JSON.stringify(events)} status=${res.status}`)), ms);
    waiters.push(() => { if (check()) clearTimeout(timer); });
  });
  return { res, events, waitFor, close: () => ctrl.abort() };
}

test('canlı güncelleme: değişiklikler açık sayfalara konu adıyla duyurulur', async () => {
  assert.equal((await fetch(`${base}/live`)).status, 401);
  const staffStream = await openStream('admin', 'yonetici-sifre');
  const studentStream = await openStream('2001', 'yeni-sifre-123');
  try {
    assert.match(staffStream.res.headers.get('content-type'), /text\/event-stream/);
    await staffStream.waitFor(e => e.event === 'hello');
    await studentStream.waitFor(e => e.event === 'hello');

    // Personel kitap ekler → öğrenci sayfası "catalog" sinyali alır (veri değil, yalnızca konu).
    await admin('POST', '/staff/books', { title: 'Canlı Kitap', author: 'Yazar', copyCount: 1 });
    const change = await studentStream.waitFor(e => e.event === 'change' && e.data.topics.includes('catalog'));
    assert.deepEqual(Object.keys(change.data), ['topics']);

    // Öğrencinin kendi listesi ("me") başka kullanıcılara duyurulmaz.
    await student('PUT', `/lists/want/${bookId}`, {});
    await studentStream.waitFor(e => e.event === 'change' && e.data.topics.includes('me'));
    await admin('POST', '/staff/events', { title: 'Canlı Etkinlik', category: 'diger', startsAt: Date.now() + 86400000 });
    await staffStream.waitFor(e => e.event === 'change' && e.data.topics.includes('events'));
    assert.ok(!staffStream.events.some(e => e.event === 'change' && e.data.topics.includes('me')));

    // Hatalı istek duyurulmaz.
    await studentStream.waitFor(e => e.event === 'change' && e.data.topics.includes('events'));
    const before = studentStream.events.length;
    assert.equal((await admin('POST', '/staff/books', { title: '' })).status, 400);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(studentStream.events.length, before);
  } finally {
    staffStream.close();
    studentStream.close();
  }
});

test('Türkçe karakterden bağımsız arama', async () => {
  const res = await student('GET', '/books?q=seker portakali');
  assert.equal(res.data.total, 1);
  assert.equal(res.data.items[0].available, 2);
});

test('ödünç isteği bir kopyayı ayırır, diğer kopya uygun kalır', async () => {
  const res = await student('POST', '/requests', { bookId });
  assert.equal(res.status, 201);
  const book = await student('GET', '/books/' + bookId);
  assert.equal(book.data.book.available, 1);
  assert.equal((await student('POST', '/requests', { bookId })).status, 409, 'aynı kitap iki kez istenemez');
});

test('tek kopya iki öğrenciye ayrılamaz', async () => {
  await admin('POST', '/staff/users', { username: '2010', fullName: 'Diğer Öğrenci', grade: '9', password: 'diger-sifre-1' });
  db.run("UPDATE users SET must_change_password = 0 WHERE username = '2010'");
  await other('POST', '/auth/login', { username: '2010', password: 'diger-sifre-1' });
  assert.equal((await student('POST', '/requests', { bookId: singleCopyBookId })).status, 201);
  const res = await other('POST', '/requests', { bookId: singleCopyBookId });
  assert.equal(res.status, 409);
  assert.match(res.data.error, /uygun kopya yok/);
});

test('en fazla 3 etkin istek', async () => {
  const list = await student('GET', '/books?q=kitap');
  assert.equal((await student('POST', '/requests', { bookId: list.data.items[0].id })).status, 201);
  const fourth = await student('POST', '/requests', { bookId: list.data.items[1].id });
  assert.equal(fourth.status, 409);
  assert.match(fourth.data.error, /dolu/);
});

test('öğrenci isteğini iptal eder, kopya serbest kalır', async () => {
  const state = await student('GET', '/me/state');
  const dune = state.data.requests.find(r => r.bookId === singleCopyBookId);
  assert.equal((await student('POST', `/requests/${dune.id}/cancel`, {})).status, 200);
  assert.equal((await other('POST', '/requests', { bookId: singleCopyBookId })).status, 201, 'iptalden sonra diğer öğrenci alabilmeli');
  assert.equal((await other('POST', `/requests/${state.data.requests[0].id}/cancel`, {})).status, 404, 'başkasının isteği iptal edilemez');
});

test('süresi dolan ayırma kapanır ve kopya yeniden uygun olur', async () => {
  const state = await other('GET', '/me/state');
  const r = state.data.requests.find(x => x.status === 'awaiting_pickup');
  db.run('UPDATE reservations SET expires_at = ? WHERE id = ?', Date.now() - 1000, r.id);
  const after = await other('GET', '/me/state');
  assert.equal(after.data.requests.find(x => x.id === r.id).status, 'expired');
  const book = await other('GET', '/books/' + singleCopyBookId);
  assert.equal(book.data.book.available, 1);
});

test('personel fiziksel teslimi onaylar → Çantam; iade → kopya rafta', async () => {
  const pending = await admin('GET', '/staff/requests');
  const r = pending.data.items.find(x => x.bookId === bookId && x.username === '2001');
  const due = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  const checkout = await admin('POST', `/staff/requests/${r.id}/checkout`, { dueDate: due });
  assert.equal(checkout.status, 200);
  let state = await student('GET', '/me/state');
  assert.equal(state.data.loans.length, 1);
  assert.equal(state.data.requests.some(x => x.id === r.id && x.status === 'awaiting_pickup'), false);
  const ret = await admin('POST', '/staff/returns', { barcode: r.barcode, condition: 'ok' });
  assert.equal(ret.status, 200);
  state = await student('GET', '/me/state');
  assert.equal(state.data.loans.length, 0);
  const book = await student('GET', '/books/' + bookId);
  assert.equal(book.data.book.available, 2);
});

test('doğrudan ödünç verme, gecikme listesi ve hasarlı iade', async () => {
  const res = await admin('POST', '/staff/loans', { username: '2010', barcode: 'DUNE-1' });
  assert.equal(res.status, 201);
  db.run('UPDATE loans SET due_at = ? WHERE id = ?', Date.now() - 86400000, res.data.id);
  const overdue = await admin('GET', '/staff/loans?filter=overdue');
  assert.equal(overdue.data.items.length, 1);
  assert.equal((await admin('POST', `/staff/loans/${res.data.id}/return`, { condition: 'damaged' })).data.late, true);
  const copies = await admin('GET', '/staff/books/' + singleCopyBookId);
  assert.equal(copies.data.copies[0].status, 'damaged');
  assert.equal((await student('GET', '/books/' + singleCopyBookId)).data.book.available, 0, 'hasarlı kopya rafta görünmez');
});

test('geçmiş tarihli son teslim reddedilir', async () => {
  const res = await admin('POST', '/staff/loans', { username: '2010', barcode: 'MK-000002', dueDate: '2020-01-01' });
  assert.equal(res.status, 400);
});

test('yorum, puan ve yorum gizleme', async () => {
  assert.equal((await student('POST', `/books/${bookId}/reviews`, { text: 'Çok güzel bir kitap.' })).status, 201);
  assert.equal((await student('PUT', `/books/${bookId}/rating`, { value: 5 })).status, 200);
  assert.equal((await student('PUT', `/books/${bookId}/rating`, { value: 9 })).status, 400);
  let detail = await other('GET', '/books/' + bookId);
  assert.equal(detail.data.reviews[0].name, 'Ayşe K.', 'öğrenci adı kısaltılarak gösterilir');
  assert.equal(detail.data.book.rating, 5);
  const reviews = await admin('GET', '/staff/reviews');
  await admin('POST', `/staff/reviews/${reviews.data.items[0].id}/visibility`, { hidden: true });
  detail = await other('GET', '/books/' + bookId);
  assert.equal(detail.data.reviews.length, 0);
});

test('okuma listeleri', async () => {
  await student('PUT', `/lists/want/${bookId}`, {});
  await student('PUT', `/lists/read/${singleCopyBookId}`, {});
  let state = await student('GET', '/me/state');
  assert.deepEqual(state.data.want, [bookId]);
  assert.deepEqual(state.data.read, [singleCopyBookId]);
  await student('DELETE', `/lists/want/${bookId}`);
  state = await student('GET', '/me/state');
  assert.deepEqual(state.data.want, []);
});

test('kapatılan hesabın oturumu sonlanır', async () => {
  const users = await admin('GET', '/staff/users?q=2010');
  await admin('PUT', `/staff/users/${users.data.items[0].id}`, { active: false });
  assert.equal((await other('GET', '/me/state')).status, 401);
  assert.equal((await other('POST', '/auth/login', { username: '2010', password: 'diger-sifre-1' })).status, 401);
});

test('personel hesabını yalnızca yönetici oluşturur; ayarlar yöneticiye özel', async () => {
  const staffRes = await admin('POST', '/staff/users', { username: 'gorevli', fullName: 'Kütüphane Görevlisi', role: 'staff', password: 'gorevli-sifre' });
  assert.equal(staffRes.status, 201);
  db.run("UPDATE users SET must_change_password = 0 WHERE username = 'gorevli'");
  const staff = client();
  await staff('POST', '/auth/login', { username: 'gorevli', password: 'gorevli-sifre' });
  assert.equal((await staff('GET', '/staff/summary')).status, 200);
  assert.equal((await staff('POST', '/staff/users', { username: 'x', fullName: 'X', role: 'admin' })).status, 403);
  assert.equal((await staff('PUT', '/staff/settings', { loanDays: 20 })).status, 403);
  assert.equal((await admin('PUT', '/staff/settings', { loanDays: 20 })).data.loanDays, 20);
});

test('okul personeli kaydedilir ve kitap ödünç alır; görevli ve yönetici de ödünç alabilir', async () => {
  const staff = client();
  await staff('POST', '/auth/login', { username: 'gorevli', password: 'gorevli-sifre' });
  // Okul personeli hesabını kütüphane görevlisi açabilir; panele giremez.
  const created = await staff('POST', '/staff/users', { username: 'ogretmen1', fullName: 'Ayşe Öğretmen', role: 'teacher', password: 'ogretmen-sifre' });
  assert.equal(created.status, 201);
  db.run("UPDATE users SET must_change_password = 0 WHERE username = 'ogretmen1'");
  const teacher = client();
  const login = await teacher('POST', '/auth/login', { username: 'ogretmen1', password: 'ogretmen-sifre' });
  assert.equal(login.data.user.role, 'teacher');
  assert.equal((await teacher('GET', '/staff/summary')).status, 403);
  assert.equal((await staff('GET', '/staff/users?role=teacher')).data.items.some(u => u.username === 'ogretmen1'), true);
  assert.equal((await staff('GET', '/staff/summary')).data.teachers, 1);

  const books = await admin('POST', '/staff/books', { title: 'Personel Kitabı', author: 'Yazar', barcodes: ['PK-1', 'PK-2', 'PK-3'] });
  // Okul personeli katalogdan ödünç ister, görevli teslim eder.
  const reqRes = await teacher('POST', '/requests', { bookId: books.data.id });
  assert.equal(reqRes.status, 201);
  const checkout = await staff('POST', `/staff/requests/${reqRes.data.id}/checkout`, {});
  assert.equal(checkout.status, 200);
  assert.equal((await teacher('GET', '/me/state')).data.loans.length, 1);

  // Masada doğrudan ödünç: kütüphane görevlisi ve yönetici kendi adlarına kitap alabilir.
  const lookup = await staff('GET', '/staff/lookup/student/gorevli');
  assert.equal(lookup.status, 200);
  assert.equal(lookup.data.student.role, 'staff');
  assert.equal((await staff('POST', '/staff/loans', { username: 'gorevli', barcode: 'PK-2' })).status, 201);
  const adminReq = await admin('POST', '/requests', { bookId: books.data.id });
  assert.equal(adminReq.status, 201);
  assert.equal((await admin('GET', '/me/state')).data.requests.some(r => r.id === adminReq.data.id), true);

  // Okul personeli profilinde sınıf/şube tutulmaz.
  const profile = await teacher('PUT', '/me/profile', { grade: '11', section: 'A', email: 'ayse@okul.edu.tr' });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.profile.grade, null);
  assert.equal(profile.data.profile.section, null);

  // Görevli okul personeli hesabını yönetebilir ama rolünü yükseltemez.
  const teacherId = created.data.id;
  assert.equal((await staff('POST', `/staff/users/${teacherId}/reset-password`, {})).status, 200);
  assert.equal((await admin('PUT', `/staff/users/${teacherId}`, { role: 'staff' })).status, 403);
});

test('aynı anda ödünç alınabilecek kitap sınırı (Çantam + bekleyen istekler)', async () => {
  assert.equal((await admin('GET', '/staff/settings')).data.loanLimit, 3, 'varsayılan 3');
  assert.equal((await admin('PUT', '/staff/settings', { loanLimit: 0 })).status, 400);
  assert.equal((await admin('PUT', '/staff/settings', { loanLimit: 2 })).data.loanLimit, 2);
  try {
    await admin('POST', '/staff/users', { username: 'sinir1', fullName: 'Sınır Deneme', grade: '10', password: 'sinir-sifre-1' });
    db.run("UPDATE users SET must_change_password = 0 WHERE username = 'sinir1'");
    const u = client();
    await u('POST', '/auth/login', { username: 'sinir1', password: 'sinir-sifre-1' });
    const ids = [];
    for (const n of [1, 2, 3, 4]) ids.push((await admin('POST', '/staff/books', { title: `Sınır ${n}`, author: 'Yazar', barcodes: [`SN-${n}`] })).data.id);
    assert.equal((await u('GET', '/me/state')).data.settings.loanLimit, 2);

    assert.equal((await admin('POST', '/staff/loans', { username: 'sinir1', barcode: 'SN-1' })).status, 201);
    const req2 = await u('POST', '/requests', { bookId: ids[1] });
    assert.equal(req2.status, 201, '1 kitap + 1 istek = 2');
    assert.equal((await u('POST', '/requests', { bookId: ids[2] })).status, 409, 'sınır dolu');
    assert.equal((await admin('POST', `/staff/requests/${req2.data.id}/checkout`, {})).status, 200);
    const blocked = await admin('POST', '/staff/loans', { username: 'sinir1', barcode: 'SN-3' });
    assert.equal(blocked.status, 409, 'masada da sınır uygulanır');
    assert.match(blocked.data.error, /en fazla 2/);

    assert.equal((await admin('POST', '/staff/returns', { barcode: 'SN-1' })).status, 200);
    assert.equal((await admin('POST', '/staff/loans', { username: 'sinir1', barcode: 'SN-3' })).status, 201, 'iade sonrası yer açılır');
  } finally {
    await admin('PUT', '/staff/settings', { loanLimit: 3 });
  }
});

test('aktif okur raporu: dönem, rol ve sınıf filtresi', async () => {
  const report = await admin('GET', '/staff/reports/readers');
  assert.equal(report.status, 200);
  const s = report.data.summary;
  const dbLoans = db.get('SELECT COUNT(*) AS n FROM loans WHERE checked_out_at >= ?', report.data.range.from).n;
  assert.equal(s.totalLoans, dbLoans, 'son 30 günün tüm ödünçleri');
  assert.equal(s.activeReaders + s.inactiveMembers, s.members);
  // Sıralama: en çok ödünç alan en üstte.
  const counts = report.data.readers.map(r => r.loans);
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
  const sinir = report.data.readers.find(r => r.username === 'sinir1');
  assert.equal(sinir.loans, 3);
  assert.equal(sinir.books, 3);
  assert.ok(report.data.topBooks.length > 0);

  const teachers = await admin('GET', '/staff/reports/readers?role=teacher');
  assert.ok(teachers.data.readers.length > 0);
  assert.ok(teachers.data.readers.every(r => r.role === 'teacher'));
  assert.deepEqual(teachers.data.byGroup.map(g => g.group), ['Okul personeli']);

  const grade10 = await admin('GET', '/staff/reports/readers?role=student&grade=10');
  assert.ok(grade10.data.readers.every(r => r.grade === '10'));
  assert.ok(grade10.data.readers.some(r => r.username === 'sinir1'));

  // Geçmiş bir dönemde ödünç yok.
  const past = await admin('GET', '/staff/reports/readers?from=2020-01-01&to=2020-12-31');
  assert.equal(past.data.summary.totalLoans, 0);
  assert.equal(past.data.readers.length, 0);

  assert.equal((await admin('GET', '/staff/reports/readers?from=2026-13-01')).status, 400);
  assert.equal((await admin('GET', '/staff/reports/readers?from=2026-05-02&to=2026-05-01')).status, 400);
  assert.equal((await student('GET', '/staff/reports/readers')).status, 403);
});

test('hazırlık sınıfı: ekleme, CSV, profil, sıralama ve rapor', async () => {
  const created = await admin('POST', '/staff/users', { username: '5001', fullName: 'Hazırlık Bir', grade: 'Hazırlık', section: 'a', password: 'hazirlik-sifre' });
  assert.equal(created.status, 201);
  assert.equal(db.get("SELECT grade, section FROM users WHERE username = '5001'").grade, 'H');
  assert.equal((await admin('POST', '/staff/users', { username: '5009', fullName: 'X', grade: '13' })).status, 400);

  const csv = 'okul_no;ad_soyad;sinif;sube\n5002;Hazırlık İki;Hazırlık-B;\n5003;Hazırlık Üç;Hz;A\n5004;Hatalı;8;A';
  const imported = await admin('POST', '/staff/users/import', { csv });
  assert.equal(imported.data.created.length, 2);
  assert.equal(imported.data.errors.length, 1);
  assert.deepEqual({ ...db.get("SELECT grade, section FROM users WHERE username = '5002'") }, { grade: 'H', section: 'B' });
  assert.equal(db.get("SELECT grade FROM users WHERE username = '5003'").grade, 'H');

  // Öğrenci listesinde hazırlık 9. sınıftan önce gelir.
  const list = await admin('GET', '/staff/users?role=student');
  const grades = list.data.items.map(u => u.grade).filter(Boolean);
  assert.equal(grades[0], 'H');
  assert.ok(grades.lastIndexOf('H') < grades.indexOf('9') || !grades.includes('9'));

  // Öğrenci profilinden hazırlık seçilebilir.
  db.run("UPDATE users SET must_change_password = 0 WHERE username = '5001'");
  const prep = client();
  await prep('POST', '/auth/login', { username: '5001', password: 'hazirlik-sifre' });
  const profile = await prep('PUT', '/me/profile', { grade: 'H', section: 'A' });
  assert.equal(profile.data.profile.grade, 'H');

  // Rapor: hazırlık filtresi ve "Hazırlık-A" grubu, sınıflar arasında ilk sırada.
  const book = await admin('POST', '/staff/books', { title: 'Hazırlık Kitabı', author: 'Yazar', barcodes: ['HZ-1'] });
  assert.equal(book.status, 201);
  assert.equal((await admin('POST', '/staff/loans', { username: '5001', barcode: 'HZ-1' })).status, 201);
  const report = await admin('GET', '/staff/reports/readers?role=student&grade=H');
  assert.ok(report.data.readers.length > 0 && report.data.readers.every(r => r.grade === 'H'));
  assert.equal(report.data.byGroup[0].group, 'Hazırlık-A');
  const all = await admin('GET', '/staff/reports/readers?role=student');
  assert.match(all.data.byGroup[0].group, /^Hazırlık/);
});

test('eski veritabanı okul personeli rolü için verisi korunarak güncellenir', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { openDatabase, MIGRATIONS } = require('../server/db');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'macka-migrate-'));
  try {
    const raw = new DatabaseSync(path.join(dir, 'macka.db'));
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec(MIGRATIONS[0]);
    raw.exec(MIGRATIONS[1]);
    raw.exec('PRAGMA user_version = 2');
    const now = Date.now();
    raw.exec(`INSERT INTO users (id, role, username, full_name, password_hash, created_at) VALUES (7, 'student', '3001', 'Eski Öğrenci', 'x', ${now})`);
    raw.exec(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('t', 7, ${now}, ${now + 1e6})`);
    raw.exec(`INSERT INTO books (id, title, author, created_at) VALUES (1, 'K', 'Y', ${now})`);
    raw.exec(`INSERT INTO copies (id, book_id, barcode, status, created_at) VALUES (1, 1, 'B-1', 'loaned', ${now})`);
    raw.exec(`INSERT INTO loans (user_id, book_id, copy_id, checked_out_at, due_at) VALUES (7, 1, 1, ${now}, ${now + 1e6})`);
    raw.close();

    const upgraded = openDatabase(dir);
    try {
      assert.equal(upgraded.get('PRAGMA user_version').user_version, MIGRATIONS.length);
      assert.equal(upgraded.get('SELECT full_name FROM users WHERE id = 7').full_name, 'Eski Öğrenci');
      assert.equal(upgraded.get('SELECT COUNT(*) AS n FROM sessions').n, 1, 'oturumlar silinmemeli');
      assert.equal(upgraded.get('SELECT COUNT(*) AS n FROM loans WHERE user_id = 7').n, 1);
      upgraded.run(`INSERT INTO users (role, username, full_name, password_hash, created_at) VALUES ('teacher', 'ogr', 'Öğretmen', 'x', ?)`, now);
      assert.equal(upgraded.get('PRAGMA foreign_keys').foreign_keys, 1);
      assert.throws(() => upgraded.run('INSERT INTO loans (user_id, book_id, copy_id, checked_out_at, due_at) VALUES (999, 1, 1, 0, 0)'));
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('işlem geçmişi tutulur ve yedek alınabilir', async () => {
  const log = await admin('GET', '/staff/audit');
  const actions = new Set(log.data.items.map(i => i.action));
  for (const a of ['loan.checked_out', 'loan.returned', 'reservation.created', 'reservation.expired', 'user.imported']) assert.ok(actions.has(a), a);
  const backup = await admin('POST', '/staff/backup', {});
  assert.equal(backup.status, 200);
  assert.ok(fs.existsSync(path.join(dataDir, 'backups', backup.data.file)));
});
