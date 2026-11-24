'use strict';
// Deneme için örnek kitaplar ve iki örnek öğrenci yükler. Katalog boş değilse --force olmadan çalışmaz.
// Kullanım: npm run demo-data            (yalnızca boş veritabanında)
//           npm run demo-data -- --force (yine de ekle)
const { loadConfig } = require('../server/config');
const config = loadConfig();
process.env.TZ = config.timezone;
const { openDatabase, audit } = require('../server/db');
const { hashPassword } = require('../server/auth');
const { bookSearchText } = require('../server/library');
const { addCopy } = require('../server/routes/staff');
const { searchKey } = require('../server/util');

const BOOKS = [
  ['Küçük Prens', 'Antoine de Saint-Exupéry', 'Klasik', 3, 'Sevgi, dostluk ve büyümek üzerine zamansız bir yolculuk.'],
  ['Martı', 'Richard Bach', 'Roman', 2, 'Sınırlarını aşmayı seçen bir martının ilham veren hikâyesi.'],
  ['Dune', 'Frank Herbert', 'Bilim Kurgu', 1, 'Arrakis çöl gezegeninde geçen büyük bir bilim kurgu destanı.'],
  ['İnsan Neyle Yaşar?', 'Lev Tolstoy', 'Klasik', 1, 'İnsan hayatının anlamına dair düşündüren öyküler.'],
  ['Hobbit', 'J. R. R. Tolkien', 'Fantastik', 2, 'Bilbo Baggins ile ejderhaya uzanan beklenmedik bir macera.'],
  ['Sapiens', 'Yuval Noah Harari', 'Bilim', 4, 'İnsan türünün geçmişine ve bugüne farklı bir bakış.'],
  ['Simyacı', 'Paulo Coelho', 'Roman', 3, 'Kendi hazinesini arayan Santiago’nun yolculuğu ve hayallerinin peşinden gitme cesareti.'],
  ['Fahrenheit 451', 'Ray Bradbury', 'Bilim Kurgu', 2, 'Kitapların yasaklandığı bir dünyada düşünmenin ve sorgulamanın gücünü anlatan bir roman.'],
  ['Beyaz Diş', 'Jack London', 'Roman', 2, 'Vahşi doğada başlayan, güven ve bağlılıkla değişen bir yaşam öyküsü.'],
  ['Şeker Portakalı', 'José Mauro de Vasconcelos', 'Roman', 3, 'Zezé’nin çocuk dünyasını, hayal gücünü ve dostluğunu anlatan dokunaklı bir hikâye.'],
  ['Suç ve Ceza', 'Fyodor Dostoyevski', 'Klasik', 2, 'Bir öğrencinin işlediği suçun ardından vicdanı ve adaletle hesaplaşması.'],
  ['Zaman Makinesi', 'H. G. Wells', 'Bilim Kurgu', 2, 'Uzak bir geleceğe yolculuk eden bir gezginin karşılaştığı toplumları keşfi.'],
  ['Yüzüklerin Efendisi', 'J. R. R. Tolkien', 'Fantastik', 3, 'Orta Dünya’da tehlikeli bir yolculuğa çıkan dostların karanlığa karşı mücadelesi.'],
  ['Hayvan Çiftliği', 'George Orwell', 'Klasik', 2, 'Bir çiftlikte başlayan değişim üzerinden güç, eşitlik ve yönetim üzerine düşündüren bir fabl.'],
  ['Kozmos', 'Carl Sagan', 'Bilim', 2, 'Evrenin büyüklüğünü ve insanlığın bilimsel merakla kurduğu bağı anlatan bir keşif.'],
];

const STUDENTS = [
  { username: '1001', fullName: 'Ada Demir', grade: '11', section: 'A', password: 'ogrenci1001' },
  { username: '1002', fullName: 'Mert Yılmaz', grade: '10', section: 'B', password: 'ogrenci1002' },
];

const db = openDatabase(config.dataDir);
const force = process.argv.includes('--force');
const existing = db.get('SELECT COUNT(*) AS n FROM books').n;
if (existing && !force) {
  console.log(`Katalogda zaten ${existing} kitap var; örnek veri eklenmedi. Yine de eklemek için: npm run demo-data -- --force`);
  process.exit(0);
}

db.tx(() => {
  BOOKS.forEach(([title, author, genre, copies, summary], i) => {
    const book = { title, author, genre, summary };
    const id = Number(db.run(
      'INSERT INTO books (title, author, genre, summary, cover, search_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      title, author, genre, summary, (i % 15) + 1, bookSearchText(book), Date.now(),
    ).lastInsertRowid);
    for (let c = 0; c < copies; c++) addCopy(db, id);
  });
  for (const s of STUDENTS) {
    if (db.get('SELECT 1 FROM users WHERE username = ?', s.username)) continue;
    db.run(
      `INSERT INTO users (role, username, full_name, grade, section, password_hash, must_change_password, search_text, created_at)
       VALUES ('student', ?, ?, ?, ?, ?, 0, ?, ?)`,
      s.username, s.fullName, s.grade, s.section, hashPassword(s.password), searchKey(s.username, s.fullName), Date.now(),
    );
  }
  audit(db, null, 'demo.loaded', null, null, { books: BOOKS.length });
});
db.close();

console.log(`${BOOKS.length} örnek kitap ve ${STUDENTS.length} örnek öğrenci eklendi.`);
for (const s of STUDENTS) console.log(`  Öğrenci: ${s.username} / ${s.password}  (${s.fullName}, ${s.grade}-${s.section})`);
console.log('Gerçek kullanıma geçmeden önce örnek öğrencileri personel panelinden kapatın.');
