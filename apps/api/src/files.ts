import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, extname, join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { contentTypes, sendFile } from '../../../site/server/media.mjs';

export async function operatorPassword(dataDir: string, configured?: string) {
  if (configured) return configured;
  const path = join(dataDir, 'admin-password.txt');
  await mkdir(dataDir, { recursive: true });
  try { await writeFile(path, randomBytes(24).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
  return (await readFile(path, 'utf8')).trim();
}

export function serveWeb(app: FastifyInstance, webDir: string, pageView: (request: FastifyRequest, reply: FastifyReply) => Promise<void>) {
  const root = resolve(webDir);
  app.get('/*', { exposeHeadRoute: true }, async (request, reply) => {
    let path: string;
    try { path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
    catch { return reply.code(400).send({ error: 'Invalid path.' }); }
    if (path.startsWith('/api/') || path.startsWith('/media/')) return reply.callNotFound();
    const publicPage = /^\/(posts|u|c)\/[a-z0-9-]{1,96}\/?$/.test(path) || /^\/(leaderboard|joined)\/?$/.test(path);
    const entry = ['/', '/admin', '/admin/', '/create', '/create/'].includes(path) || publicPage ? '/index.html' : path;
    const file = resolve(root, `.${entry}`);
    if (!file.startsWith(root + sep) || entry.split('/').some((part) => part.startsWith('.'))) return reply.callNotFound();
    const type = contentTypes[extname(file).slice(1)];
    if (!type) return reply.callNotFound();
    const fingerprinted = entry.startsWith('/assets/') && /-[A-Za-z0-9_-]{8,}\./.test(basename(file));
    if ((path === '/' || publicPage) && request.method === 'GET') {
      try { await pageView(request, reply); }
      catch { request.log.warn('Could not record page activity'); }
      const cookie = reply.getHeader('Set-Cookie');
      if (cookie) reply.raw.setHeader('Set-Cookie', cookie);
    }
    reply.hijack();
    const cache = fingerprinted ? 'public, max-age=31536000, immutable' : entry === '/index.html' ? 'private, no-store' : 'no-cache';
    if (!sendFile(request.raw, reply.raw, file, type, cache)) {
      reply.raw.writeHead(404).end();
    }
  });
}
