'use strict';
// Unutulan şifreyi (yönetici dahil) sunucu bilgisayarından sıfırlar. Yeni geçici şifre ilk girişte değiştirilmelidir.
// Kullanım: npm run reset-password -- admin
const { loadConfig } = require('../server/config');
const { openDatabase, audit } = require('../server/db');
const { hashPassword, generatePassword } = require('../server/auth');

const username = process.argv[2];
if (!username) {
  console.error('Kullanım: npm run reset-password -- <kullanıcı adı veya okul no>');
  process.exit(1);
}
const config = loadConfig();
const db = openDatabase(config.dataDir);
const user = db.get('SELECT id, username, full_name FROM users WHERE username = ?', username);
if (!user) {
  console.error(`"${username}" adlı kullanıcı bulunamadı.`);
  process.exit(1);
}
const password = generatePassword();
db.tx(() => {
  db.run('UPDATE users SET password_hash = ?, must_change_password = 1, active = 1 WHERE id = ?', hashPassword(password), user.id);
  db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
  audit(db, null, 'user.password_reset_cli', 'user', user.id, { username: user.username });
});
db.close();
console.log(`${user.full_name} (${user.username}) için geçici şifre: ${password}`);
console.log('İlk girişte yeni şifre belirlenmesi istenecek.');
