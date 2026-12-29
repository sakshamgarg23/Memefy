import { createHmac, randomBytes } from 'node:crypto';

const ACTIVE_WINDOW = 2 * 60_000;
const HISTORY_WINDOW = 24 * 60 * 60_000;
const HEARTBEAT_WINDOW = 60_000;
const HEARTBEAT_BURST = 30;
const CRAWLER = /bot\b|crawler|spider|slurp|headless|lighthouse|preview\b|^curl\/|^wget\/|^python-requests\/|^node(?:\/|$)|^undici(?:\/|$)|^axios\//i;

export function isCrawler(request) {
  return CRAWLER.test(request.headers['user-agent'] ?? '');
}

export function createTraffic(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS traffic_key (slot INTEGER PRIMARY KEY CHECK(slot = 1), salt TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS traffic_visitors (
      id TEXT PRIMARY KEY, status TEXT NOT NULL, reason TEXT, lastSeen INTEGER NOT NULL,
      windowStart INTEGER NOT NULL, heartbeats INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS traffic_last_seen ON traffic_visitors(lastSeen);
  `);
  db.prepare('INSERT OR IGNORE INTO traffic_key VALUES (1, ?)').run(randomBytes(32).toString('hex'));
  const key = db.prepare('SELECT salt FROM traffic_key WHERE slot = 1').get().salt;
  const currentVisitor = db.prepare('SELECT * FROM traffic_visitors WHERE id = ?');
  const saveVisitor = db.prepare(`
    INSERT INTO traffic_visitors VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status = excluded.status, reason = excluded.reason,
      lastSeen = excluded.lastSeen, windowStart = excluded.windowStart, heartbeats = excluded.heartbeats
  `);
  const deleteOld = db.prepare('DELETE FROM traffic_visitors WHERE lastSeen < ?');
  const clearVisitor = db.prepare('DELETE FROM traffic_visitors WHERE id = ?');
  const counts = db.prepare(`
    SELECT status, reason, COUNT(*) AS total, SUM(lastSeen >= ?) AS online
    FROM traffic_visitors WHERE lastSeen >= ? GROUP BY status, reason
  `);
  let pruneAfter = 0;

  function record(request, visitor, heartbeat = false, automated = false) {
    const now = Date.now();
    if (now >= pruneAfter) {
      deleteOld.run(now - HISTORY_WINDOW);
      pruneAfter = now + HEARTBEAT_WINDOW;
    }
    const knownCrawler = isCrawler(request);
    // Group cookie-less crawlers without storing their IP address or user agent.
    const id = knownCrawler
      ? createHmac('sha256', key).update(request.socket.remoteAddress ?? '')
        .update('\0').update((request.headers['user-agent'] ?? '').slice(0, 512)).digest('hex')
      : visitor;
    const old = currentVisitor.get(id);
    const inWindow = old && now - old.windowStart < HEARTBEAT_WINDOW;
    const heartbeats = (inWindow ? old.heartbeats : 0) + Number(heartbeat);
    const recent = old && now - old.lastSeen <= ACTIVE_WINDOW;

    let reason = recent && old.status === 'suspected' ? old.reason : null;
    if (knownCrawler) reason = 'Crawler or scripted user agent';
    else if (automated) reason = 'Browser automation signal';
    else if (heartbeats > HEARTBEAT_BURST) reason = 'Rapid repeated heartbeats';

    const status = reason ? 'suspected' : heartbeat || (recent && old.status === 'visitor') ? 'visitor' : 'unconfirmed';
    saveVisitor.run(id, status, reason, now, inWindow ? old.windowStart : now, heartbeats);
  }

  function snapshot() {
    const asOf = Date.now();
    const online = { visitor: 0, suspected: 0, unconfirmed: 0 };
    const lastDay = { ...online };
    const signals = [];
    for (const row of counts.all(asOf - ACTIVE_WINDOW, asOf - HISTORY_WINDOW)) {
      online[row.status] += row.online;
      lastDay[row.status] += row.total;
      if (row.reason) signals.push({ reason: row.reason, total: row.total, online: row.online });
    }
    return { asOf, online, lastDay, signals: signals.sort((a, b) => b.total - a.total) };
  }

  return { record, snapshot, forget: (visitor) => clearVisitor.run(visitor) };
}
