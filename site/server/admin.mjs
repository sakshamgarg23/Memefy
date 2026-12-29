import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ADMIN_COOKIE = 'memeify_admin';
const SESSION_SECONDS = 8 * 60 * 60;
const ATTEMPT_WINDOW = 10 * 60_000;
const MAX_ATTEMPTS = 8;

export function getCookie(request, name) {
  return request.headers.cookie?.split(';').map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
}

function initialPassword(dataDir) {
  if (process.env.MEMEIFY_ADMIN_PASSWORD) return process.env.MEMEIFY_ADMIN_PASSWORD;
  const file = join(dataDir, 'admin-password.txt');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const generated = randomBytes(24).toString('base64url');
  try {
    writeFileSync(file, `${generated}\n`, { flag: 'wx', mode: 0o600 });
    return generated;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return readFileSync(file, 'utf8').trim();
  }
}

function passwordDigest(password) {
  return createHash('sha256').update(password).digest();
}

export function createAdmin(db, dataDir) {
  const password = initialPassword(dataDir);
  if (password.length < 12 || password.length > 256) throw new Error('Set a Memeify admin password between 12 and 256 characters.');
  const digest = passwordDigest(password);
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_sessions (id TEXT PRIMARY KEY, expiresAt INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS admin_attempts (client TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expiresAt INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS admin_key (slot INTEGER PRIMARY KEY CHECK(slot = 1), salt TEXT NOT NULL) STRICT;
  `);
  db.prepare('INSERT OR IGNORE INTO admin_key VALUES (1, ?)').run(randomBytes(32).toString('hex'));
  const attemptKey = db.prepare('SELECT salt FROM admin_key WHERE slot = 1').get().salt;
  const session = db.prepare('SELECT 1 FROM admin_sessions WHERE id = ? AND expiresAt > ?');
  const saveSession = db.prepare('INSERT INTO admin_sessions VALUES (?, ?)');
  const deleteSession = db.prepare('DELETE FROM admin_sessions WHERE id = ?');
  const pruneSessions = db.prepare('DELETE FROM admin_sessions WHERE expiresAt <= ?');
  const attempts = db.prepare('SELECT attempts, expiresAt FROM admin_attempts WHERE client = ?');
  const addAttempt = db.prepare(`
    INSERT INTO admin_attempts VALUES (?, 1, ?)
    ON CONFLICT(client) DO UPDATE SET attempts = attempts + 1
  `);
  const clearAttempts = db.prepare('DELETE FROM admin_attempts WHERE client = ?');
  const pruneAttempts = db.prepare('DELETE FROM admin_attempts WHERE expiresAt <= ?');

  function tokenHash(token) {
    return createHmac('sha256', digest).update(token).digest('hex');
  }

  function sessionId(request) {
    const token = getCookie(request, ADMIN_COOKIE);
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? tokenHash(token) : null;
  }

  function setSessionCookie(request, response, token, seconds) {
    const secure = request.socket.encrypted || process.env.MEMEIFY_SECURE_COOKIES === '1' ? '; Secure' : '';
    response.appendHeader('Set-Cookie', `${ADMIN_COOKIE}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${secure}`);
  }

  function signedIn(request) {
    const id = sessionId(request);
    return Boolean(id && session.get(id, Date.now()));
  }

  function signIn(request, response, supplied) {
    const now = Date.now();
    const key = createHmac('sha256', attemptKey).update(request.socket.remoteAddress ?? '').digest('hex');
    pruneAttempts.run(now);
    const previous = attempts.get(key);
    if (previous?.attempts >= MAX_ATTEMPTS) {
      response.setHeader('Retry-After', Math.ceil((previous.expiresAt - now) / 1000));
      return { status: 429, error: 'Too many attempts. Try again in a few minutes.' };
    }

    const candidate = typeof supplied === 'string' && supplied.length <= 256 ? supplied : '';
    if (!timingSafeEqual(digest, passwordDigest(candidate))) {
      addAttempt.run(key, now + ATTEMPT_WINDOW);
      return { status: 401, error: 'Incorrect password.' };
    }

    clearAttempts.run(key);
    pruneSessions.run(now);
    const previousSession = sessionId(request);
    if (previousSession) deleteSession.run(previousSession);
    const token = randomBytes(32).toString('base64url');
    saveSession.run(tokenHash(token), now + SESSION_SECONDS * 1000);
    setSessionCookie(request, response, token, SESSION_SECONDS);
    return null;
  }

  function signOut(request, response) {
    const id = sessionId(request);
    if (id) deleteSession.run(id);
    setSessionCookie(request, response, '', 0);
  }

  return { signedIn, signIn, signOut };
}
