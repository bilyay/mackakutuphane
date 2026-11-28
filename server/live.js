'use strict';
// Canlı güncelleme: açık sayfalara Server-Sent Events ile "şu konuda veri değişti" sinyali gönderir.
// Sinyal yalnızca konu adını taşır (ör. "catalog"); sayfa yeni veriyi kendi oturumuyla API'den çeker.
// Böylece kimse yetkisi olmayan bir veriyi bu kanaldan göremez.

const HEARTBEAT_MS = 25 * 1000;
const MAX_STREAMS_PER_USER = 8;

// Değişiklik yapan istek yolundan (/api sonrası) etkilenen konular.
// circulation: ödünç istekleri, teslim, iade (kitapların raftaki sayısını da değiştirir).
const TOPIC_RULES = [
  [/^\/staff\/(requests|loans|returns)\b/, ['circulation']],
  [/^\/requests\b/, ['circulation']],
  [/^\/staff\/(books|copies)\b/, ['catalog']],
  [/^\/staff\/users\b/, ['users']],
  [/^\/(staff\/)?events\b/, ['events']],
  [/^\/staff\/reviews\b/, ['reviews']],
  [/^\/books\/\d+\/(reviews|rating)\b/, ['reviews']],
  [/^\/staff\/settings\b/, ['settings']],
  [/^\/(lists|me)\b/, ['me']],
];

function topicsForPath(path) {
  for (const [re, topics] of TOPIC_RULES) if (re.test(path)) return topics;
  return [];
}

function createLiveHub(db) {
  const clients = new Set();

  function write(client, event, data) {
    try { client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { drop(client); }
  }
  function drop(client) {
    if (!clients.delete(client)) return;
    try { client.res.end(); } catch { /* bağlantı zaten kapanmış */ }
  }

  // Oturumu sona eren veya hesabı kapatılan kullanıcının bağlantısı da kapatılır.
  function sessionValid(client) {
    return Boolean(db.get(
      'SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1',
      client.sessionHash, Date.now(),
    ));
  }

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!sessionValid(client)) { write(client, 'logout', {}); drop(client); continue; }
      try { client.res.write(': ping\n\n'); } catch { drop(client); }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  function handler(req, res) {
    const mine = [...clients].filter(c => c.userId === req.user.id);
    // Aynı kullanıcı çok fazla sekme açtıysa en eski bağlantı kapatılır.
    if (mine.length >= MAX_STREAMS_PER_USER) drop(mine[0]);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // nginx gibi vekil sunucular akışı tamponlamasın
    });
    res.flushHeaders();
    const client = { res, userId: req.user.id, role: req.user.role, sessionHash: req.sessionHash };
    clients.add(client);
    res.write('retry: 5000\n\n');
    write(client, 'hello', { at: Date.now() });
    req.on('close', () => drop(client));
  }

  // "me" konusu yalnızca o kullanıcının diğer sekmelerine gider; diğerleri herkese.
  function publish(topics, { userId = null } = {}) {
    const list = [...new Set(topics)].filter(Boolean);
    if (!list.length) return;
    const shared = list.filter(t => t !== 'me');
    for (const client of clients) {
      const forClient = client.userId === userId ? list : shared;
      if (forClient.length) write(client, 'change', { topics: forClient });
    }
  }

  // Başarılı her değişiklik isteğinden sonra ilgili konular duyurulur.
  function middleware(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    // Yol şimdi alınır: alt yönlendiriciler (ör. /staff) işlem sırasında req.url'i kısaltır.
    const topics = topicsForPath(req.path);
    if (!topics.length) return next();
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      publish(topics, { userId: req.user?.id ?? null });
    });
    next();
  }

  function close() {
    clearInterval(heartbeat);
    for (const client of [...clients]) drop(client);
  }

  return { handler, publish, middleware, close, get size() { return clients.size; } };
}

module.exports = { createLiveHub, topicsForPath };
