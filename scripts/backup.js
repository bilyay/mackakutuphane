'use strict';
// Veritabanının anlık yedeğini data/backups klasörüne alır. Sunucu çalışırken de güvenle kullanılabilir.
const { loadConfig } = require('../server/config');
const { openDatabase, backupDatabase } = require('../server/db');

const config = loadConfig();
const db = openDatabase(config.dataDir);
const file = backupDatabase(db, config.dataDir, config.backupKeep);
db.close();
console.log(`Yedek alındı: ${file}`);
