import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const node = process.execPath;
const tsc = 'node_modules/typescript/bin/tsc';
const projects = ['packages/database', 'apps/api'];
const compilerArgs = project => [tsc, '-p', project, '--incremental', '--tsBuildInfoFile', project + '/dist/dev.tsbuildinfo'];
const children = new Set();
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill();
}

function start(command, args, env) {
  const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
  children.add(child);
  child.once('error', error => {
    console.error(error.message);
    stop(1);
  });
  child.once('exit', code => {
    children.delete(child);
    stop(code ?? 1);
  });
}

function run(command, args, env, failure) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(failure, { cause: result.error });
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

try {
  const customDatabase = process.env.MEMEIFY_DEV_DATABASE_URL;
  const database = new URL(customDatabase || 'postgresql://memeify:memeify_local_db@127.0.0.1:5432/memeify');
  if (!['postgresql:', 'postgres:'].includes(database.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(database.hostname)) {
    throw new Error('Set MEMEIFY_DEV_DATABASE_URL to a local PostgreSQL database. npm run dev only migrates local databases.');
  }
  if (!customDatabase) {
    if (process.env.MEMEIFY_POSTGRES_PORT) database.port = process.env.MEMEIFY_POSTGRES_PORT;
    if (process.env.MEMEIFY_DB_PASSWORD) database.password = process.env.MEMEIFY_DB_PASSWORD;
  }
  const port = process.env.MEMEIFY_DEV_API_PORT || '4000';
  const api = 'http://127.0.0.1:' + port;
  const env = {
    ...process.env,
    DATABASE_URL: database.href,
    DATABASE_URL_UNPOOLED: database.href,
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: port,
    MEMEIFY_SECURE_COOKIES: '0',
    MEMEIFY_PROCESS_MEDIA: '0',
    MEMEIFY_DATA_DIR: process.env.MEMEIFY_DEV_DATA_DIR || fileURLToPath(new URL('../.memeify-data/dev/', import.meta.url)),
    MEMEIFY_DEV_PRINT_CODES: process.env.MEMEIFY_DEV_PRINT_CODES || '1',
    MEMEIFY_DEV_API_URL: api,
  };

  if (!customDatabase) {
    run('docker', ['compose', '--env-file', '.env.example', 'up', '-d', '--wait', 'postgres'], env,
      'Start Docker Desktop and rerun npm run dev, or set MEMEIFY_DEV_DATABASE_URL in .env.development.local.');
  }
  for (const project of projects) {
    run(node, compilerArgs(project), env, 'Could not build the local API. Run pnpm install --frozen-lockfile and check the build output.');
  }
  run(node, ['packages/database/dist/migrate.js'], env, 'Could not migrate the local PostgreSQL database.');
  start(node, ['--watch', 'apps/api/dist/server.js'], env);

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (!stopping && Date.now() < deadline) {
    const response = await fetch(api + '/health/ready', { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) {
      ready = true;
      break;
    }
    await delay(250);
  }
  if (!stopping) {
    if (!ready) throw new Error('The local API did not become ready. Check the API output above.');
    for (const project of projects) start(node, [...compilerArgs(project), '--watch', '--preserveWatchOutput'], env);
    start(node, ['node_modules/vite/bin/vite.js', '--config', 'vite.site.config.ts', '--strictPort', ...process.argv.slice(2)], env);
  }
} catch (error) {
  console.error(error.message);
  stop(1);
}
