import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { openPlatformDatabase } from '../../../packages/database/dist/index.js';
import { buildApi } from './app.js';
import { communityRoutes } from './community.js';
import { loadConfig, r2Settings } from './config.js';
import { brevoMailer } from './mailbox.js';
import { managedAuth } from './neon-auth.js';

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
      listCategories: database.listCategories,
      adminPassword: env.MEMEIFY_ADMIN_PASSWORD,
      mailer: brevoMailer(env.BREVO_SMTP_LOGIN, env.BREVO_SMTP_KEY, env.MEMEIFY_MAIL_FROM),
      managed: managedAuth(env.NEON_AUTH_BASE_URL, env.NEON_AUTH_ORIGIN, process.env.VERCEL_URL),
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
