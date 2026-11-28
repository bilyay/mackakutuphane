'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.TZ = 'Europe/Istanbul';
const { loadConfig } = require('../server/config');
const { createApp } = require('../server/app');

let server, base, db, dataDir;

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
  await new Promise(resolve => { server = created.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(() => {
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

test('işlem geçmişi tutulur ve yedek alınabilir', async () => {
  const log = await admin('GET', '/staff/audit');
  const actions = new Set(log.data.items.map(i => i.action));
  for (const a of ['loan.checked_out', 'loan.returned', 'reservation.created', 'reservation.expired', 'user.imported']) assert.ok(actions.has(a), a);
  const backup = await admin('POST', '/staff/backup', {});
  assert.equal(backup.status, 200);
  assert.ok(fs.existsSync(path.join(dataDir, 'backups', backup.data.file)));
});
