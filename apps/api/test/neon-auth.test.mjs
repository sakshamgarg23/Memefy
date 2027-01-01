import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { openPlatformDatabase } from '@memeify/database';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';
import { digest } from '../dist/identity.js';
import { mailboxKey } from '../dist/mailbox.js';
import { managedAuth } from '../dist/neon-auth.js';

test('verified Neon accounts keep their existing creator identity and cannot rank twice through email aliases', async t => {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const key = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'EdDSA' };
  const preview = 'https://preview.example.test';
  const production = 'https://moxio.example.test';
  let socialBody;
  let forwardedVerifier;
  const upstream = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/auth/.well-known/jwks.json') response.end(JSON.stringify({ keys: [key] }));
    else if (request.url.startsWith('/auth/get-session')) {
      assert.equal(request.headers.cookie, '__Secure-neon-auth.session_token=owned-by-neon');
      forwardedVerifier = new URL(request.url, issuer).searchParams.get('neon_auth_session_verifier');
      response.setHeader('Set-Cookie', '__Secure-neon-auth.session_token=updated; Secure; HttpOnly; SameSite=None; Domain=neon.tech');
      response.end('null');
    } else if (request.url === '/auth/sign-in/social') {
      let payload = '';
      request.setEncoding('utf8');
      request.on('data', chunk => { payload += chunk; });
      request.on('end', () => {
        socialBody = JSON.parse(payload);
        response.setHeader('Set-Cookie', '__Secure-neon-auth.session_challenge=fixture; Secure; HttpOnly');
        response.end(JSON.stringify({ url: issuer + '/auth/sign-in/social/init?token=fixture' }));
      });
    } else response.writeHead(404).end('{}');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const issuer = 'http://127.0.0.1:' + upstream.address().port;
  const sign = (sub, email, verified = true, aud = issuer) => new SignJWT({ email, emailVerified: verified, role: 'authenticated' })
    .setProtectedHeader({ alg: 'EdDSA', kid: key.kid }).setSubject(sub).setIssuer(issuer).setAudience(aud)
    .setIssuedAt().setExpirationTime('1m').sign(privateKey);
  const db = openPlatformDatabase({ connectionString: process.env.DATABASE_URL, max: 4,
    statementTimeoutMs: 5000, onBackgroundError: assert.fail });
  const app = buildApi({ database: db });
  const id = randomUUID();
  const suffix = id.slice(0, 8);
  const subject = randomUUID();
  const email = 'test.' + suffix + '@gmail.com';
  const handle = 'qa' + suffix;
  const newHandles = ['first' + suffix, 'second' + suffix];
  const newSubject = randomUUID();
  const duplicateSubject = randomUUID();
  t.after(async () => {
    try {
      await db.pool.query('delete from request_limits where key=any($1)',
        [[subject, newSubject, duplicateSubject].map(value => 'neon:sync:' + digest(value))]);
      const { rows } = await db.pool.query('select id from accounts where neon_auth_id=$1', [newSubject]);
      if (rows[0]) await db.pool.query('update username_pool set reserved_for=null,claimed=false where reserved_for=$1', [rows[0].id]);
      await db.pool.query('delete from username_pool where key=any($1) and reserved_for=$2', [newHandles, id]);
      await db.pool.query('delete from accounts where id=$1 or neon_auth_id=$2', [id, newSubject]);
    } finally {
      await app.close();
      await new Promise(resolve => upstream.close(resolve));
    }
  });
  await app.register(async scope => communityRoutes(scope, {
    pool: db.pool, secure: true, dataDir: tmpdir(), processMedia: false, listCategories: db.listCategories,
    managed: managedAuth(issuer + '/auth', preview, undefined, new URL(production).hostname),
  }));
  const { rows: [{ avatarId }] } = await db.pool.query(`insert into accounts(id, handle, login_id, password, mailbox_key, board_unlocked)
    values ($1,$2,$2,'test',$3,true) returning avatar_id::text as "avatarId"`, [id, handle, mailboxKey(email)]);
  const sync = token => app.inject({
    method: 'POST', url: '/api/account/neon/sync', payload: {},
    headers: { 'x-memeify-request': '1', authorization: 'Bearer ' + token },
  });
  assert.equal((await sync(await sign(subject, email, false))).statusCode, 401);
  assert.equal((await sync(await sign(subject, email, true, 'https://wrong.example.test'))).statusCode, 401);
  const token = await sign(subject, email);
  const requests = await Promise.all([sync(token), sync(token)]);
  for (const result of requests) {
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(result.json().account, { id, handle, avatarId, loginId: null, verified: true, usernameChangeAfter: null });
  }
  const { rows: [original] } = await db.pool.query('select board_unlocked from accounts where id=$1', [id]);
  assert.equal(original.board_unlocked, true);
  const alias = await sign(duplicateSubject, 'test' + suffix + '+duplicate@googlemail.com');
  assert.equal((await sync(alias)).statusCode, 409);
  assert.equal((await sync(await sign(subject, 'changed@example.test'))).statusCode, 409);
  const fresh = await sync(await sign(newSubject, suffix + '@example.test'));
  assert.equal(fresh.statusCode, 200, fresh.body);
  assert.equal(fresh.json().account.loginId, null);
  assert.match(fresh.json().account.avatarId, /^\d+$/);
  const session = await app.inject({ url: '/api/account', headers: { authorization: 'Bearer ' + token } });
  assert.equal(session.json().account.id, id);
  assert.equal(session.json().account.avatarId, avatarId);
  assert.equal(session.json().authenticationProvider, 'neon');
  const rename = handle => app.inject({
    method: 'PUT', url: '/api/account/username', payload: { handle },
    headers: { 'x-memeify-request': '1', authorization: 'Bearer ' + token },
  });
  const before = Date.now();
  const renames = await Promise.all(newHandles.map(rename));
  assert.deepEqual(renames.map(({ statusCode }) => statusCode).sort(), [200, 409]);
  const renamed = renames.find(({ statusCode }) => statusCode === 200).json().account;
  assert.ok(renamed.usernameChangeAfter >= before + 30 * 24 * 60 * 60 * 1000);
  const repeated = await rename(renamed.handle);
  assert.equal(repeated.statusCode, 200, repeated.body);
  assert.deepEqual(repeated.json().account, renamed);
  const restored = await sync(token);
  assert.deepEqual(restored.json().account, renamed);
  const proxy = await app.inject({
    url: '/api/neon-auth/get-session',
    headers: { 'x-memeify-request': '1', cookie: 'memeify_operator=private; __Secure-neon-auth.session_token=owned-by-neon' },
  });
  assert.equal(proxy.statusCode, 200, proxy.body);
  assert.match(String(proxy.headers['set-cookie']), /Path=\/api\/neon-auth; SameSite=Lax/);
  assert.doesNotMatch(String(proxy.headers['set-cookie']), /Domain=/);
  const forbidden = await app.inject({ url: '/api/neon-auth/get-session', headers: { origin: 'https://wrong.example.test' } });
  assert.equal(forbidden.statusCode, 403);
  const social = await app.inject({
    method: 'POST', url: '/api/neon-auth/sign-in/social',
    headers: { host: 'preview.example.test', origin: preview, 'x-memeify-request': '1' },
    payload: { provider: 'github', callbackURL: 'https://wrong.example.test' },
  });
  assert.equal(social.statusCode, 200, social.body);
  assert.deepEqual(socialBody, { provider: 'google', callbackURL: preview + '/?auth=google',
    errorCallbackURL: preview + '/?auth=google&failed=1', disableRedirect: true });
  assert.match(String(social.headers['set-cookie']), /session_challenge=fixture; Secure; HttpOnly; Path=\/api\/neon-auth; SameSite=Lax/);
  const productionSocial = await app.inject({
    method: 'POST', url: '/api/neon-auth/sign-in/social',
    headers: { host: new URL(production).hostname, origin: production, 'x-memeify-request': '1' },
    payload: {},
  });
  assert.equal(productionSocial.statusCode, 200, productionSocial.body);
  assert.equal(socialBody.callbackURL, production + '/?auth=google');
  const untrustedSocial = await app.inject({
    method: 'POST', url: '/api/neon-auth/sign-in/social',
    headers: { host: 'untrusted.example.test', origin: 'https://untrusted.example.test', 'x-memeify-request': '1' },
    payload: {},
  });
  assert.equal(untrustedSocial.statusCode, 403);
  const exchange = await app.inject({
    url: '/api/neon-auth/get-session?neon_auth_session_verifier=fixture_verifier',
    headers: { host: new URL(production).hostname, 'x-memeify-request': '1',
      cookie: '__Secure-neon-auth.session_token=owned-by-neon' },
  });
  assert.equal(exchange.statusCode, 200, exchange.body);
  assert.equal(forwardedVerifier, 'fixture_verifier');
});
