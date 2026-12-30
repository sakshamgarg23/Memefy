import { openPlatformDatabase } from '@memeify/database';
import { fileURLToPath } from 'node:url';
import { readKlipyAppKey } from '../../../site/server/klipy.mjs';
import { buildApi } from './app.js';
import { loadConfig, r2Settings } from './config.js';
import { brevoMailer } from './mailbox.js';
import { managedAuth } from './neon-auth.js';
import { communityRoutes } from './community.js';
import { operatorPassword, serveWeb } from './files.js';

const config = loadConfig(process.env);
if (!config.success) {
  const fields = config.error.issues.map((issue) => issue.path.join('.')).join(', ');
  console.error(`Invalid Memeify API configuration (${fields}).`);
  process.exit(1);
}

const env = config.data;
const database = openPlatformDatabase({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_SIZE,
  statementTimeoutMs: 2500,
  onBackgroundError: (error) => app.log.error({ name: error.name }, 'Idle PostgreSQL connection failed'),
});
const app = buildApi({
  database,
  trustProxy: env.MEMEIFY_TRUST_PROXY === '1',
  logger: {
    level: env.LOG_LEVEL,
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
  },
});

let stopping = false;

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'Stopping API');
  const deadline = setTimeout(() => {
    app.log.error('API shutdown exceeded its deadline');
    process.exit(1);
  }, 10_000);
  deadline.unref();
  try {
    await app.close();
  } catch {
    app.log.error('Could not shut down API cleanly');
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
  }
}

try {
  const dataDir = env.MEMEIFY_DATA_DIR ?? fileURLToPath(new URL('../../../.memeify-data/', import.meta.url));
  const webDir = env.MEMEIFY_WEB_DIR ?? fileURLToPath(new URL('../../web/dist/', import.meta.url));
  const password = await operatorPassword(dataDir, env.MEMEIFY_ADMIN_PASSWORD);
  const printVerificationCodes = process.env.NODE_ENV === 'development' &&
    process.env.MEMEIFY_DEV_PRINT_CODES === '1' && env.HOST === '127.0.0.1';
  const mailer = printVerificationCodes
    ? async (_email: string, code: string) => { console.log(`[local dev] Email verification code: ${code}`); }
    : brevoMailer(env.BREVO_SMTP_LOGIN, env.BREVO_SMTP_KEY, env.MEMEIFY_MAIL_FROM);
  await app.register(async (scope) => {
    const pageView = communityRoutes(scope, {
      pool: database.pool, dataDir, secure: env.MEMEIFY_SECURE_COOKIES === '1',
      processMedia: env.MEMEIFY_PROCESS_MEDIA === '1',
      r2: r2Settings(env),
      mailer,
      managed: managedAuth(env.NEON_AUTH_BASE_URL, env.NEON_AUTH_ORIGIN),
      klipyAppKey: readKlipyAppKey,
      adminPassword: password, listCategories: database.listCategories,
    });
    serveWeb(scope, webDir, pageView);
  });
  await app.listen({ host: env.HOST, port: env.PORT });
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
} catch (error) {
  app.log.error({
    name: error instanceof Error ? error.name : 'Error',
    code: error instanceof Error && 'code' in error ? error.code : undefined,
  }, 'API startup failed');
  await app.close();
  process.exitCode = 1;
}
