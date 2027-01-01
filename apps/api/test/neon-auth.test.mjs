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
  const googlePair = await generateKeyPair('RS256');
  const googleKey = { ...await exportJWK(googlePair.publicKey), kid: 'google-test', alg: 'RS256' };
  const googleClient = 'fixture.apps.googleusercontent.com';
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => String(url) === 'https://www.googleapis.com/oauth2/v3/certs'
    ? Promise.resolve(Response.json({ keys: [googleKey] })) : fetch(url, options));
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
  const googleSubject = 'google-' + suffix;
  const googleNewSubject = 'google-new-' + suffix;
  let googleNonce;
  t.after(async () => {
    try {
      await db.pool.query('delete from request_limits where key=any($1)',
        [[...[subject, newSubject, duplicateSubject].map(value => 'neon:sync:' + digest(value)),
          ...(googleNonce ? ['pace:google:nonce:' + digest(googleNonce)] : [])]]);
      const { rows } = await db.pool.query('select id from accounts where neon_auth_id=$1', [newSubject]);
      if (rows[0]) await db.pool.query('update username_pool set reserved_for=null,claimed=false where reserved_for=$1', [rows[0].id]);
      await db.pool.query('delete from username_pool where key=any($1) and reserved_for=$2', [newHandles, id]);
      await db.pool.query('delete from accounts where id=$1 or neon_auth_id=$2', [id, newSubject]);
      await db.pool.query(`update username_pool set reserved_for=null,claimed=false where reserved_for in
        (select id from accounts where google_auth_id=$1)`, [googleNewSubject]);
      await db.pool.query('delete from accounts where google_auth_id=$1', [googleNewSubject]);
      await db.pool.query('delete from neon_auth."user" where id=$1', [subject]);
    } finally {
      await app.close();
      await new Promise(resolve => upstream.close(resolve));
    }
  });
  await app.register(async scope => communityRoutes(scope, {
    pool: db.pool, secure: true, dataDir: tmpdir(), processMedia: false, listCategories: db.listCategories,
    managed: managedAuth(issuer + '/auth', preview, undefined, new URL(production).hostname,
      { origin: production, clientId: googleClient }),
  }));
  const { rows: [{ avatarId }] } = await db.pool.query(`insert into accounts(id, handle, login_id, password, mailbox_key, board_unlocked)
    values ($1,$2,$2,'test',$3,true) returning avatar_id::text as "avatarId"`, [id, handle, mailboxKey(email)]);
  await db.pool.query('create schema if not exists neon_auth');
  await db.pool.query('create table if not exists neon_auth."user"(id text primary key,banned boolean default false,"banExpires" timestamptz)');
  await db.pool.query('insert into neon_auth."user"(id) values($1)', [subject]);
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


  const google = (path, { origin = production, cookie, payload = {} } = {}) => app.inject({
    method: 'POST', url: '/api/neon-auth/google/' + path, payload,
    headers: { host: new URL(origin).hostname, origin, 'x-memeify-request': '1', ...(cookie ? { cookie } : {}) },
  });
  assert.deepEqual((await google('challenge', { origin: preview })).json(), { clientId: null });
  const challenge = await google('challenge');
  assert.equal(challenge.statusCode, 200, challenge.body);
  assert.equal(challenge.json().clientId, googleClient);
  googleNonce = challenge.json().nonce;
  assert.match(googleNonce, /^[a-f\d]{64}$/);
  assert.match(String(challenge.headers['set-cookie']), /; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/);
  const cookie = String(challenge.headers['set-cookie']).split(';')[0] + '; __Secure-neon-auth.session_token=old';
  const credential = ({ nonce = googleNonce, audience = googleClient, verified = true, address = email, sub = googleSubject } = {}) =>
    new SignJWT({ email: address, email_verified: verified, nonce }).setProtectedHeader({ alg: 'RS256', kid: googleKey.kid })
      .setSubject(sub).setIssuer('https://accounts.google.com').setAudience(audience)
      .setIssuedAt().setExpirationTime('1m').sign(googlePair.privateKey);
  const idToken = await credential();
  assert.equal((await google('credential', { payload: { credential: idToken } })).statusCode, 400);
  for (const options of [{ nonce: 'wrong' }, { audience: 'wrong' }, { verified: false }]) {
    const rejected = await google('credential', { cookie, payload: { credential: await credential(options) } });
    assert.equal(rejected.statusCode, 401, rejected.body);
  }
  const exchangeGoogle = () => google('credential', { cookie, payload: { credential: idToken } });
  const logins = await Promise.all([exchangeGoogle(), exchangeGoogle()]);
  assert.deepEqual(logins.map(result => result.statusCode).sort(), [200, 429]);
  const login = logins.find(result => result.statusCode === 200);
  assert.deepEqual(login.json().account, renamed);
  assert.equal(socialBody.idToken, undefined);
  assert.match(String(login.headers['set-cookie']), /__Host-moxio-google-session=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure/);
  assert.match(String(login.headers['set-cookie']), /__Host-moxio-google-nonce=;.*Max-Age=0/);
  assert.match(String(login.headers['set-cookie']), /__Secure-neon-auth.session_token=;.*Max-Age=0/);
  const sessionCookie = login.headers['set-cookie'].find(value => value.startsWith('__Host-moxio-google-session=')).split(';')[0];
  const restoredGoogle = await app.inject({ url: '/api/account', headers: { cookie: sessionCookie } });
  assert.deepEqual(restoredGoogle.json().account, renamed);
  const { rows: [linked] } = await db.pool.query('select google_auth_id,neon_auth_id,board_unlocked from accounts where id=$1', [id]);
  assert.equal(linked.google_auth_id, googleSubject);
  assert.equal(linked.neon_auth_id, subject);
  assert.equal(linked.board_unlocked, true);
  await db.pool.query('update neon_auth."user" set banned=true where id=$1', [subject]);
  assert.equal((await app.inject({ url: '/api/account', headers: { cookie: sessionCookie } })).statusCode, 403);
  await db.pool.query('update neon_auth."user" set "banExpires"=now()-interval \'1 minute\' where id=$1', [subject]);
  assert.deepEqual((await app.inject({ url: '/api/account', headers: { cookie: sessionCookie } })).json().account, renamed);
  await db.pool.query('update neon_auth."user" set banned=false where id=$1', [subject]);
  const signedOut = await app.inject({ method: 'POST', url: '/api/account/google/logout', payload: {},
    headers: { cookie: sessionCookie, 'x-memeify-request': '1' } });
  assert.equal(signedOut.statusCode, 200);
  assert.equal(signedOut.json().signedOut, true);
  assert.match(String(signedOut.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await app.inject({ url: '/api/account', headers: { cookie: sessionCookie } })).json().account, null);

  const freshGoogle = await google('challenge');
  const freshCookie = String(freshGoogle.headers['set-cookie']).split(';')[0];
  const freshToken = await credential({ nonce: freshGoogle.json().nonce, sub: googleNewSubject, address: 'new.' + suffix + '@gmail.com' });
  const freshLogin = await google('credential', { cookie: freshCookie, payload: { credential: freshToken } });
  assert.equal(freshLogin.statusCode, 200, freshLogin.body);
  assert.notEqual(freshLogin.json().account.id, id);
  assert.equal(freshLogin.json().account.verified, true);
  assert.ok(freshLogin.json().account.avatarId);
  const thirdParty = await google('challenge');
  const thirdPartyToken = await credential({ nonce: thirdParty.json().nonce, sub: 'third-party-' + suffix, address: suffix + '@example.test' });
  const thirdPartyLogin = await google('credential', { cookie: String(thirdParty.headers['set-cookie']).split(';')[0], payload: { credential: thirdPartyToken } });
  assert.equal(thirdPartyLogin.statusCode, 409, thirdPartyLogin.body);
});
