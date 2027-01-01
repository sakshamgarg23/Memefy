import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { waitUntil } from '@vercel/functions';
import { openPlatformDatabase } from '../../../packages/database/dist/index.js';
import { buildApi } from './app.js';
import { communityRoutes } from './community.js';
import { loadConfig, r2Settings } from './config.js';
import { brevoMailer } from './mailbox.js';
import { managedAuth } from './neon-auth.js';

let ffmpegPromise: Promise<string> | undefined;

function getFFmpeg() {
  if (process.env.MEMEIFY_FFMPEG_PATH) return Promise.resolve(process.env.MEMEIFY_FFMPEG_PATH);
  ffmpegPromise ??= (async () => {
    const directory = await mkdtemp(join(tmpdir(), 'memeify-ffmpeg-'));
    const binary = join(directory, 'ffmpeg');
    try {
      await pipeline(createReadStream(new URL('../bin/ffmpeg.gz', import.meta.url)), createGunzip(),
        createWriteStream(binary, { mode: 0o700, flags: 'wx' }));
      return binary;
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  })().catch(error => {
    ffmpegPromise = undefined;
    throw error;
  });
  return ffmpegPromise;
}

async function createApp() {
  const config = loadConfig({ ...process.env, DB_POOL_SIZE: process.env.DB_POOL_SIZE ?? '2' });
  if (!config.success) {
    console.error('Invalid Vercel API configuration', config.error.issues.map(issue => issue.path.join('.')).join(', '));
    return null;
  }
  const env = config.data;
  const database = openPlatformDatabase({
    connectionString: env.DATABASE_URL,
    max: env.DB_POOL_SIZE,
    statementTimeoutMs: 2500,
    onBackgroundError: error => app.log.error({ name: error.name }, 'Idle PostgreSQL connection failed'),
  });
  const app = buildApi({
    database,
    trustProxy: true,
    logger: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
  });
  app.register(async scope => {
    communityRoutes(scope, {
      pool: database.pool,
      dataDir: tmpdir(),
      secure: true,
      processMedia: false,
      uploadsAvailable: false,
      r2: r2Settings(env),
      backgroundVideo: {
        ffmpeg: getFFmpeg,
        defer: waitUntil,
        cronSecret: process.env.CRON_SECRET,
      },
      listCategories: database.listCategories,
      adminPassword: env.MEMEIFY_ADMIN_PASSWORD,
      mailer: brevoMailer(env.BREVO_SMTP_LOGIN, env.BREVO_SMTP_KEY, env.MEMEIFY_MAIL_FROM),
      managed: managedAuth(env.NEON_AUTH_BASE_URL, env.NEON_AUTH_ORIGIN, process.env.VERCEL_URL,
        process.env.VERCEL_ENV === 'production' ? process.env.VERCEL_PROJECT_PRODUCTION_URL : undefined,
        process.env.VERCEL_ENV === 'production' && env.GOOGLE_SIGN_IN_CLIENT_ID
          ? { clientId: env.GOOGLE_SIGN_IN_CLIENT_ID, origin: 'https://moxio.lol' } : undefined),
      klipyAppKey: process.env.KLIPY_APP_KEY?.trim(),
    });
  });
  await app.ready();
  return app;
}

let appPromise: ReturnType<typeof createApp> | undefined;

export async function handler(request: IncomingMessage, response: ServerResponse) {
  appPromise ??= createApp();
  const app = await appPromise;
  if (!app) {
    response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ error: 'The community API is temporarily unavailable.' }));
    return;
  }
  app.server.emit('request', request, response);
}
