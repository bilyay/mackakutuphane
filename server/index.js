'use strict';
const os = require('node:os');
const { loadConfig } = require('./config');

const config = loadConfig();
// Ayırma bitişi ve teslim tarihleri yerel saate göre hesaplanır; sunucu hangi ülkede olursa olsun okulun saat dilimi kullanılır.
process.env.TZ = config.timezone;

const { createApp } = require('./app');
const { expireReservations } = require('./library');
const { backupDatabase } = require('./db');

const { app, db, live } = createApp(config);

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal)
    .map(i => i.address);
}

const server = app.listen(config.port, config.host, () => {
  console.log('Maçka Kütüphane çalışıyor.');
  console.log(`  Bu bilgisayardan : http://localhost:${config.port}`);
  if (config.host === '0.0.0.0') {
    for (const ip of lanAddresses()) console.log(`  Okul ağından     : http://${ip}:${config.port}`);
  }
  console.log(`  Personel paneli  : http://localhost:${config.port}/personel.html`);
  console.log(`  Veritabanı       : ${db.file}`);
  console.log('Durdurmak için Ctrl+C.');
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${config.port} kullanımda. .env dosyasında PORT değerini değiştirin veya diğer programı kapatın.`);
  else console.error(err);
  process.exit(1);
});

// Süresi dolan ayırmalar her dakika kapatılır (istek geldiğinde de ayrıca kontrol edilir).
const expiryTimer = setInterval(() => {
  try { expireReservations(db); } catch (err) { console.error('[ayırma süresi kontrolü]', err); }
}, 60 * 1000);

let backupTimer = null;
if (config.backupIntervalHours > 0) {
  const runBackup = () => {
    try { console.log(`[yedek] ${backupDatabase(db, config.dataDir, config.backupKeep)}`); }
    catch (err) { console.error('[yedek] başarısız:', err); }
  };
  setTimeout(runBackup, 60 * 1000).unref();
  backupTimer = setInterval(runBackup, config.backupIntervalHours * 3600 * 1000);
}

function shutdown() {
  clearInterval(expiryTimer);
  if (backupTimer) clearInterval(backupTimer);
  live.close(); // açık canlı bağlantılar kapanmazsa sunucu kapanmayı bekler
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
