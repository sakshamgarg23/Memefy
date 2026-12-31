import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCommunity } from './community.mjs';
import { contentTypes, sendFile } from './media.mjs';

const siteRoot = fileURLToPath(new URL('../', import.meta.url));
const build = process.env.MEMEIFY_BUILD_DIR ? resolve(process.env.MEMEIFY_BUILD_DIR) : resolve(siteRoot, '../dist-site');
if (!existsSync(join(build, 'index.html'))) {
  console.error('Run npm run build:site before starting the site.');
  process.exit(1);
}

const community = createCommunity(siteRoot);
const server = createServer((request, response) => {
  community.middleware(request, response, () => {
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405).end();
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    } catch {
      return response.writeHead(400).end();
    }
    const entry = ['/', '/admin', '/admin/', '/leaderboard', '/leaderboard/', '/create', '/create/', '/joined', '/joined/'].includes(pathname) || /^\/(posts|u|c)\/[a-z0-9-]{1,96}\/?$/.test(pathname) ? '/index.html' : pathname;
    const file = resolve(build, `.${entry}`);
    if (!file.startsWith(`${build}${sep}`)) return response.writeHead(404).end();
    const ext = extname(file).slice(1);
    if (!Object.hasOwn(contentTypes, ext) || !sendFile(request, response, file, contentTypes[ext])) {
      return response.writeHead(404).end('Not found');
    }
  });
});
server.once('close', community.close);
const host = process.env.MEMEIFY_HOST || '127.0.0.1';
const port = Number(process.env.MEMEIFY_PORT || 4173);
server.listen(port, host, () => console.log(`Memeify is running at http://${host}:${server.address().port}/`));
