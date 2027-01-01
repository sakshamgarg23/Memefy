import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAdmin, getCookie } from './admin.mjs';
import { readKlipyAppKey } from './klipy.mjs';
import { contentTypes, detectMedia, sendFile } from './media.mjs';
import { createTraffic, isCrawler } from './traffic.mjs';

const UPLOAD_LIMIT = 25 * 1024 * 1024;
const VISITOR_COOKIE = 'memeify_visitor';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function identify(request, response) {
  const cookie = getCookie(request, VISITOR_COOKIE);
  if (cookie && UUID.test(cookie)) return cookie;
  const visitor = randomUUID();
  response.appendHeader('Set-Cookie', `${VISITOR_COOKIE}=${visitor}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`);
  return visitor;
}

async function readBody(request, limit) {
  if (Number(request.headers['content-length']) > limit) {
    request.resume();
    throw new RequestError(413, 'This file is too large. Upload a file up to 25 MB.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new RequestError(413, 'This request is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new RequestError(415, 'Expected JSON.');
  }
  const data = await readBody(request, 8192);
  try {
    return JSON.parse(data.toString('utf8'));
  } catch {
    throw new RequestError(400, 'Invalid request.');
  }
}

function field(value, label, limit, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (required && !text) throw new RequestError(400, `${label} is required.`);
  if (text.length > limit) throw new RequestError(400, `${label} must be ${limit} characters or less.`);
  return text;
}

export function createCommunity(siteRoot, dataDir = join(siteRoot, '..', '.memeify-data')) {
  const { communities, posts: seeds } = JSON.parse(readFileSync(join(siteRoot, 'catalog.json'), 'utf8'));
  const communityIds = new Set(communities.map(({ id }) => id));
  const uploads = join(dataDir, 'uploads');
  mkdirSync(uploads, { recursive: true });

  const db = new DatabaseSync(join(dataDir, 'community.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, community TEXT NOT NULL, author TEXT NOT NULL,
      body TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('image', 'video')),
      media TEXT NOT NULL, poster TEXT, alt TEXT NOT NULL, tags TEXT NOT NULL, createdAt INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS votes (
      post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, visitor TEXT NOT NULL,
      value INTEGER NOT NULL CHECK(value IN (-1, 1)), PRIMARY KEY(post, visitor)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY, post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      author TEXT NOT NULL, body TEXT NOT NULL, createdAt INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS comments_post ON comments(post, createdAt);
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(comments)').all().map(({ name }) => name));
    if (!columns.has('gifSlug')) db.exec('ALTER TABLE comments ADD COLUMN gifSlug TEXT');
    if (!columns.has('parentId')) db.exec('ALTER TABLE comments ADD COLUMN parentId TEXT REFERENCES comments(id)');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  const admin = createAdmin(db, dataDir);
  const traffic = createTraffic(db);
  const insertPost = db.prepare('INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const seedPost = db.prepare('INSERT OR IGNORE INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const seededAt = Date.now();
  seeds.forEach((seed, index) => {
    seedPost.run(seed.id, seed.title, seed.community, 'Moxio', '', seed.kind ?? 'image',
      seed.media ?? `/memes/${seed.id}.jpg`, seed.poster ?? null, seed.alt, seed.tags, seededAt - index * 60_000);
  });

  const fields = `
    SELECT p.id, p.title, p.community, CASE WHEN p.author = 'Memeify' THEN 'Moxio' ELSE p.author END AS author,
    p.body, p.kind, p.media, p.poster, p.alt, p.tags, p.createdAt,
    COALESCE((SELECT SUM(value) FROM votes WHERE post = p.id), 0) AS score,
    COALESCE((SELECT value FROM votes WHERE post = p.id AND visitor = ?), 0) AS vote,
    (SELECT COUNT(*) FROM comments WHERE post = p.id) AS commentCount FROM posts p
  `;
  const feed = db.prepare(`${fields} ORDER BY p.createdAt DESC, p.id`);
  const postById = db.prepare(`${fields} WHERE p.id = ?`);
  const comments = db.prepare(`SELECT c.id, c.author, c.body, c.createdAt, c.gifSlug, c.parentId, parent.author AS parentAuthor
    FROM comments c LEFT JOIN comments parent ON parent.id = c.parentId WHERE c.post = ? ORDER BY c.createdAt, c.id`);
  const hasUpload = db.prepare('SELECT 1 FROM posts WHERE id = ? AND media = ?');

  async function addPost(request, response, visitor) {
    const contentType = request.headers['content-type'] ?? '';
    if (!/^multipart\/form-data;/i.test(contentType)) throw new RequestError(415, 'Upload a meme file.');
    const body = await readBody(request, UPLOAD_LIMIT + 16_384);
    const form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData().catch(() => {
      throw new RequestError(400, 'Could not read the upload.');
    });
    const title = field(form.get('title'), 'Title', 120);
    const community = field(form.get('community'), 'Community', 32);
    if (!communityIds.has(community)) throw new RequestError(400, 'Choose a community.');
    const caption = field(form.get('body'), 'Caption', 600, false);
    const alt = field(form.get('alt'), 'Media description', 180, false) || title;
    const file = form.get('media');
    if (!(file instanceof File) || !file.size) throw new RequestError(400, 'Choose an image or video.');
    if (file.size > UPLOAD_LIMIT) throw new RequestError(413, 'Upload a file up to 25 MB.');
    const bytes = Buffer.from(await file.arrayBuffer());
    const media = detectMedia(bytes);
    if (!media) throw new RequestError(415, 'Use a JPG, PNG, GIF, WebP, MP4, or WebM file.');

    const id = randomUUID();
    const filename = `${id}.${media.ext}`;
    const path = join(uploads, filename);
    writeFileSync(path, bytes, { flag: 'wx' });
    try {
      insertPost.run(id, title, community, 'Moxio', caption, media.kind, `/media/${filename}`,
        null, alt, '', Date.now());
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
    json(response, 201, postById.get(visitor, id));
  }

  async function adminRoute(request, response, pathname) {
    const method = request.method;
    const fetchSite = request.headers['sec-fetch-site'];
    const origin = request.headers.origin;
    const secure = request.socket.encrypted || process.env.MEMEIFY_SECURE_COOKIES === '1';
    if (method === 'POST' && ((fetchSite && fetchSite !== 'same-origin')
      || (origin && origin !== `${secure ? 'https' : 'http'}://${request.headers.host}`))) {
      throw new RequestError(403, 'Open the admin dashboard to make this request.');
    }
    if (method === 'POST' && pathname === '/api/admin/login') {
      const data = await readJson(request);
      const failure = admin.signIn(request, response, data?.password);
      if (failure) return json(response, failure.status, { error: failure.error });
      const visitor = getCookie(request, VISITOR_COOKIE);
      if (visitor && UUID.test(visitor)) traffic.forget(visitor);
      return json(response, 200, { signedIn: true });
    }

    if (!admin.signedIn(request)) throw new RequestError(401, 'Sign in to open the admin dashboard.');
    if (method === 'POST' && pathname === '/api/admin/logout') {
      admin.signOut(request, response);
      return json(response, 200, { signedIn: false });
    }
    if (method === 'GET' && pathname === '/api/admin/stats') {
      return json(response, 200, { ...traffic.snapshot(), communities });
    }
    if (method === 'POST' && pathname === '/api/admin/posts') {
      return addPost(request, response, identify(request, response));
    }
    throw new RequestError(404, 'Page not found.');
  }

  async function route(request, response, pathname) {
    const method = request.method;
    if (pathname.startsWith('/media/')) {
      const filename = pathname.slice('/media/'.length);
      const [id, ext, extra] = filename.split('.');
      if (['GET', 'HEAD'].includes(method) && !extra && UUID.test(id)
        && Object.hasOwn(contentTypes, ext) && hasUpload.get(id, pathname)
        && sendFile(request, response, join(uploads, filename), contentTypes[ext], 'public, max-age=3600')) return;
      throw new RequestError(404, 'Media not found.');
    }

    if (['POST', 'PUT'].includes(method) && request.headers['x-memeify-request'] !== '1') {
      throw new RequestError(403, 'Open Moxio to make this request.');
    }
    if (pathname === '/api/leaderboard' && method === 'GET') return json(response, 200, { preview: true });
    if (pathname.startsWith('/api/admin/')) return adminRoute(request, response, pathname);
    if (pathname === '/api/account' && method === 'GET') return json(response, 200, { account: null, authenticationAvailable: false });
    if (pathname === '/api/account/communities' && method === 'GET') return json(response, 200, { joined: [] });
    if (pathname === '/api/communities/visit' && method === 'POST') return json(response, 200, { ok: true });
    const communityMatch = /^\/api\/communities\/([a-z0-9-]{1,48})$/.exec(pathname);
    if (communityMatch && method === 'GET') {
      const community = communities.find(item => item.id === communityMatch[1]);
      if (!community) throw new RequestError(404, 'Community not found.');
      return json(response, 200, { ...community, rules: '', members: 0, joined: false, moderator: false, restricted: false, pinned: null });
    }
    if (pathname === '/api/klipy/config' && method === 'GET') return json(response, 200, { appKey: readKlipyAppKey() });
    const visitor = identify(request, response);
    if (pathname === '/api/presence' && method === 'POST') {
      const data = await readJson(request);
      if (!admin.signedIn(request)) traffic.record(request, visitor, true, data?.automated === true);
      return json(response, 200, { ok: true });
    }
    if (pathname === '/api/posts') {
      if (method === 'GET') return json(response, 200, { communities, posts: feed.all(visitor) });
      if (method === 'POST') throw new RequestError(401, 'Sign in to create a post.');
    }
    const postMatch = /^\/api\/posts\/([a-z0-9-]{1,96})$/.exec(pathname);
    if (postMatch && method === 'GET') {
      const post = postById.get(visitor, postMatch[1]);
      if (!post) throw new RequestError(404, 'This post is unavailable.');
      return json(response, 200, { ...post, communities });
    }

    const match = /^\/api\/posts\/([a-z0-9-]+)\/(vote|comments)$/.exec(pathname);
    if (!match) throw new RequestError(404, 'Page not found.');
    const [, id, action] = match;
    if (method === 'POST' || method === 'PUT') throw new RequestError(401, 'Sign in to participate.');
    if (!postById.get(visitor, id)) throw new RequestError(404, 'This post is unavailable.');

    if (action === 'comments' && method === 'GET') return json(response, 200, comments.all(id));
    throw new RequestError(405, 'Method not allowed.');
  }

  function middleware(request, response, next) {
    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      return json(response, 400, { error: 'Invalid address.' });
    }
    if ((pathname === '/' || pathname === '/index.html') && request.method === 'GET'
      && (request.headers.accept?.includes('text/html') || isCrawler(request))) {
      if (!admin.signedIn(request)) traffic.record(request, identify(request, response));
    }
    if (!pathname.startsWith('/api/') && !pathname.startsWith('/media/')) return next();
    void route(request, response, pathname).catch((error) => {
      if (response.destroyed) return;
      if (error instanceof RequestError) return json(response, error.status, { error: error.message });
      console.error('[Moxio]', error);
      json(response, 500, { error: 'Something went wrong. Try again.' });
    });
  }

  return { middleware, close: () => db.close() };
}
