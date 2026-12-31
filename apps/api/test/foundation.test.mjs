import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';
import { loadConfig } from '../dist/config.js';

const sample = { id: 'animals', name: 'Animals', description: 'Animal memes.' };

test('the API validates database configuration and pool bounds', () => {
  assert.equal(loadConfig({}).success, false);
  assert.equal(loadConfig({ DATABASE_URL: 'https://example.test' }).success, false);
  const env = { DATABASE_URL: 'postgresql://dev:dev@localhost/memeify' };
  assert.equal(loadConfig({ ...env, DB_POOL_SIZE: '31' }).success, false);
  assert.deepEqual(loadConfig(env).data, {
    ...env, HOST: '127.0.0.1', PORT: 4000, DB_POOL_SIZE: 8, LOG_LEVEL: 'info',
  });
});

test('Brevo SMTP accepts complete settings and rejects a partial configuration', () => {
  const env = { DATABASE_URL: 'postgresql://dev:dev@localhost/memeify' };
  assert.equal(loadConfig({ ...env, BREVO_SMTP_LOGIN: '', BREVO_SMTP_KEY: '', MEMEIFY_MAIL_FROM: '' }).success, true);
  assert.equal(loadConfig({ ...env, BREVO_SMTP_KEY: 'test-key' }).success, false);
  const ready = { ...env, BREVO_SMTP_LOGIN: 'smtp@example.org', BREVO_SMTP_KEY: 'test-key', MEMEIFY_MAIL_FROM: 'hello@example.org' };
  assert.equal(loadConfig(ready).success, true);
  assert.equal(loadConfig({ ...ready, MEMEIFY_MAIL_FROM: 'invalid sender' }).success, false);
});

test('liveness is independent of PostgreSQL, readiness checks it, and close releases it', async (context) => {
  let checks = 0;
  let closed = 0;
  let available = true;
  const app = buildApi({
    database: {
      async ready() {
        checks++;
        if (!available) throw new Error('database connection details');
      },
      async listCategories() { return [sample]; },
      async close() { closed++; },
    },
  });
  context.after(async () => {
    await app.close();
    assert.equal(closed, 1);
  });

  const live = await app.inject('/health/live');
  assert.equal(live.statusCode, 200);
  assert.deepEqual(live.json(), { status: 'ok' });
  assert.equal(checks, 0);
  assert.equal(live.headers['cache-control'], 'no-store');
  assert.equal(live.headers['x-content-type-options'], 'nosniff');

  const ready = await app.inject('/health/ready');
  assert.equal(ready.statusCode, 200);
  assert.deepEqual(ready.json(), { status: 'ok', database: 'ok' });
  available = false;
  const unavailable = await app.inject('/health/ready');
  assert.equal(unavailable.statusCode, 503);
  assert.deepEqual(unavailable.json(), { status: 'unavailable', database: 'unavailable' });
  assert.equal(checks, 2);
  assert.equal((await app.inject('/health/live')).statusCode, 200);

  const categories = await app.inject('/api/v1/categories');
  assert.equal(categories.statusCode, 200);
  assert.deepEqual(categories.json(), { items: [sample] });
});

test('errors have a server-generated request ID and omit internal details', async (context) => {
  const app = buildApi({
    database: {
      async ready() {},
      async listCategories() { throw new Error('test-only connection detail'); },
      async close() {},
    },
  });
  context.after(() => app.close());
  const failure = await app.inject({ url: '/api/v1/categories', headers: { 'x-request-id': 'untrusted' } });
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.json().code, 'DATABASE_UNAVAILABLE');
  assert.equal(failure.json().requestId, failure.headers['x-request-id']);
  assert.notEqual(failure.json().requestId, 'untrusted');
  assert.ok(!failure.body.includes('test-only connection detail'));
  const missing = await app.inject('/api/v1/missing');
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, 'NOT_FOUND');
});

test('only published inline video redirects use shared caching and stable signatures', async context => {
  let now = Date.parse('2026-12-01T12:00:05Z');
  context.mock.method(Date, 'now', () => now);
  let published = true;
  const app = buildApi({ database: { async close() {} } });
  context.after(() => app.close());
  await app.register(async scope => communityRoutes(scope, {
    pool: { async query(sql, args) {
      assert.match(sql, /hidden_at is null and p\.published/);
      return { rows: published ? [{ name: args[1] }] : [] };
    } },
    dataDir: '.', secure: true, processMedia: false, listCategories: async () => [],
    r2: { accountId: 'test-account', bucket: 'test-media', accessKeyId: 'test-key', secretAccessKey: 'test-secret' },
  }));
  const media = '/api/media/r2/01234567-1234-4321-8234-0123456789ab';
  const playback = () => app.inject({ url: media + '.mp4', headers: { range: 'bytes=0-' } });
  const first = await playback();
  assert.equal(first.statusCode, 302);
  assert.equal(first.headers['vercel-cdn-cache-control'], 'public, s-maxage=20');
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.equal(first.headers['referrer-policy'], 'no-referrer');
  const signed = new URL(first.headers.location);
  assert.equal(signed.searchParams.get('X-Amz-Date'), '20261201T120000Z');
  assert.equal(signed.searchParams.get('X-Amz-Expires'), '300');

  now += 30_000;
  assert.equal((await playback()).headers.location, first.headers.location);
  now += 30_000;
  assert.notEqual((await playback()).headers.location, first.headers.location);

  for (const request of [
    { url: media + '.mp4?download=1' },
    { url: media + '.mp4', method: 'HEAD' },
    { url: media + '.webp' },
  ]) {
    const redirect = await app.inject(request);
    assert.equal(redirect.statusCode, 302);
    assert.equal(redirect.headers['vercel-cdn-cache-control'], undefined);
    assert.equal(redirect.headers['cache-control'], 'no-store');
  }
  published = false;
  const hidden = await playback();
  assert.equal(hidden.statusCode, 404);
  assert.equal(hidden.headers.location, undefined);
  assert.equal(hidden.headers['vercel-cdn-cache-control'], undefined);
});
