import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { databaseUrlSchema, openPlatformDatabase } from '@memeify/database';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';

test('Home ranks unseen posts first and keeps the same session order as views arrive', async context => {
  const database = openPlatformDatabase({
    connectionString: databaseUrlSchema.parse(process.env.DATABASE_URL),
    max: 5, statementTimeoutMs: 2500, onBackgroundError: assert.fail,
  });
  const app = buildApi({ database });
  const account = randomUUID();
  const ids = Array.from({ length: 26 }, () => randomUUID());
  const [old, newer, recent] = ids;
  const now = Date.now();
  const day = 86_400_000;
  const history = [[old, now - 6 * day], [newer, now - 4 * day], [recent, now - 1000]];
  context.after(async () => {
    try {
      await database.pool.query('delete from posts where id=any($1::varchar[])', [ids]);
      await database.pool.query('delete from accounts where id=$1', [account]);
    } finally { await app.close(); }
  });
  await app.register(async scope => {
    communityRoutes(scope, { pool: database.pool, dataDir: tmpdir(), secure: false, processMedia: false,
      listCategories: database.listCategories });
  });
  await database.pool.query(`insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at,score)
    select id,'Home feed test','animals','test','','text','','','',$2,0 from unnest($1::varchar[]) as p(id)`, [ids, now]);

  async function post(url, payload, cookie, expected = 200) {
    const result = await app.inject({ method: 'POST', url, payload,
      headers: { 'x-memeify-request': '1', ...(cookie ? { cookie } : {}) } });
    assert.equal(result.statusCode, expected, result.body);
    return result;
  }
  async function start(guestViews = [], cookie) {
    const response = await post('/api/home', { guestViews }, cookie);
    const { posts, remainingIds } = response.json();
    return { response, remainingIds, order: [...posts.map(item => item.id), ...remainingIds] };
  }

  const guest = await start(history);
  const visitor = guest.response.cookies.find(cookie => cookie.name === 'memeify_visitor');
  assert.ok(visitor?.httpOnly && visitor.maxAge > 0);
  const guestCookie = `${visitor.name}=${visitor.value}`;
  const otherGuest = await start(history);
  assert.notEqual(otherGuest.response.cookies[0].value, visitor.value);
  const compared = order => order.filter(id => ids.includes(id));
  assert.notDeepEqual(compared(otherGuest.order), compared(guest.order));
  const refreshed = await start(history, guestCookie);
  assert.equal(refreshed.response.cookies.length, 0);
  assert.notDeepEqual(compared(refreshed.order), compared(guest.order));
  assert.deepEqual(compared(guest.order).slice(-3), [old, newer, recent]);
  assert.equal(new Set(guest.order).size, guest.order.length);
  const stored = await database.pool.query('select count(*)::int as count from post_impressions where post=any($1::varchar[])', [ids]);
  assert.equal(stored.rows[0].count, 0);

  const handle = 'hometest_' + account.slice(0, 8);
  await database.pool.query('insert into accounts(id,handle,password,login_id,mailbox_key) values ($1,$2::text,\'test\',$2::text,$2::text)', [account, handle]);
  const devices = await Promise.all([1, 2].map(async () => {
    const token = randomUUID().replaceAll('-', '').repeat(2);
    await database.pool.query('insert into sessions values ($1,$2,$3)',
      [createHash('sha256').update(token).digest('hex'), account, now + 60_000]);
    return 'memeify_session=' + token;
  }));
  const feed = await start([], devices[1]);
  const pageIds = feed.remainingIds.slice(0, 20);
  assert.ok(pageIds.length);
  await post('/api/home/impressions', { accountId: randomUUID(), views: history }, devices[0], 403);
  await post('/api/home/impressions', { accountId: account, views: [...history, [recent, now - day]] }, devices[0]);
  await post('/api/home/impressions', { accountId: account, views: [[recent, now - 2 * day]] }, devices[1]);
  const accountFeed = await start([], devices[1]);
  assert.deepEqual(compared(accountFeed.order).slice(-3), [old, newer, recent]);
  const lastViewed = await database.pool.query('select viewed_at::float8 as time from post_impressions where account=$1 and post=$2', [account, recent]);
  assert.equal(lastViewed.rows[0].time, now - 1000);

  const removed = pageIds[0];
  await database.pool.query('update posts set hidden_at=$2 where id=$1', [removed, now]);
  const page = await post('/api/home/page', { ids: pageIds }, devices[1]);
  assert.deepEqual(page.json().posts.map(item => item.id), pageIds.slice(1));
  assert.equal((await app.inject(`/api/posts/${recent}`)).statusCode, 200);
});
