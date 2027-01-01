import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { databaseUrlSchema, openPlatformDatabase } from '@memeify/database';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';

test('the migrated PostgreSQL database serves readiness and ordered categories', async (context) => {
  const databaseUrl = databaseUrlSchema.safeParse(process.env.DATABASE_URL);
  assert.ok(databaseUrl.success, 'Set DATABASE_URL to a disposable, migrated PostgreSQL database.');
  const database = openPlatformDatabase({
    connectionString: databaseUrl.data,
    max: 2,
    statementTimeoutMs: 1500,
    onBackgroundError: (error) => assert.fail(error),
  });
  const app = buildApi({ database });
  context.after(() => app.close());

  const readiness = await app.inject('/health/ready');
  assert.equal(readiness.statusCode, 200);
  assert.equal(readiness.json().database, 'ok');
  const categories = await app.inject('/api/v1/categories');
  assert.equal(categories.statusCode, 200);
  assert.deepEqual(categories.json().items.map(({ id }) => id), ['reactions', 'animals', 'work-school', 'relatable']);
  assert.ok(categories.json().items.every(({ name, description }) => name && description));
});

test('the community API keeps concurrent votes idempotent and protects post moderation', async (context) => {
  const database = openPlatformDatabase({
    connectionString: databaseUrlSchema.parse(process.env.DATABASE_URL),
    max: 5,
    statementTimeoutMs: 2500,
    onBackgroundError: (error) => assert.fail(error),
  });
  const app = buildApi({ database });
  const id = randomUUID();
  const account = randomUUID();
  const token = randomUUID().replaceAll('-', '').repeat(2);
  const adminPassword = randomUUID();
  const headers = { 'x-memeify-request': '1', cookie: `memeify_session=${token}` };
  const { rows: [before] } = await database.pool.query('select count(*)::int as accounts from accounts');
  context.after(async () => {
    try {
      await database.pool.query('delete from posts where id=$1', [id]);
      await database.pool.query('delete from accounts where id=$1', [account]);
    } finally { await app.close(); }
  });
  await app.register(async (scope) => {
    communityRoutes(scope, { pool: database.pool, dataDir: tmpdir(), secure: false, processMedia: false,
      listCategories: database.listCategories, adminPassword, klipyAppKey: 'test-browser-app-key' });
  });
  await database.pool.query("insert into accounts(id,handle,password,login_id,mailbox_key) values ($1,$2::text,'test',$2::text,$2::text)", [account, `test_${account.slice(0, 8)}`]);
  await database.pool.query("insert into sessions values (encode(sha256(convert_to($1,'UTF8')),'hex'),$2,$3)",
    [token, account, Date.now() + 60_000]);
  await database.pool.query(`insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at)
    values($1,'Test post','animals','test','','image','/test.jpg','','',$2)`, [id, Date.now()]);

  const onFeed = async () => (await app.inject('/api/posts?order=new&category=animals')).json().posts.find((post) => post.id === id);
  const otherPostUrl = '/api/posts/panic-mode';
  const otherScore = (await app.inject(otherPostUrl)).json().score;
  assert.equal((await onFeed()).score, 0);
  const votes = await Promise.all(Array.from({ length: 4 }, () => app.inject({
    method: 'PUT', url: `/api/posts/${id}/vote`, payload: { value: 1 }, headers,
  })));
  assert.ok(votes.every((response) => response.statusCode === 200 && response.json().score === 1));
  assert.equal((await onFeed()).score, 1);
  assert.equal((await app.inject(otherPostUrl)).json().score, otherScore);
  assert.equal((await app.inject(`/api/posts/${id}`)).json().communities.some(({ id }) => id === 'animals'), true);

  const commentsUrl = `/api/posts/${id}/comments`;
  const comment = (payload) => app.inject({ method: 'POST', url: commentsUrl, payload, headers });
  assert.equal((await comment({ body: '' })).statusCode, 400);
  assert.equal((await comment({ gifSlug: 'https://example.invalid/image.gif' })).statusCode, 400);
  const gifReply = await comment({ gifSlug: 'reaction-test' });
  assert.equal(gifReply.statusCode, 200);
  assert.equal(gifReply.json().comment.body, '');
  assert.equal(gifReply.json().post.commentCount, 1);
  const textReply = await comment({ body: 'A text reply' });
  assert.equal(textReply.statusCode, 200);
  assert.equal(textReply.json().comment.gifSlug, null);
  const parentId = gifReply.json().comment.id;
  const wrongPost = await app.inject({ method: 'POST', url: `${otherPostUrl}/comments`, payload: { parentId, body: 'Wrong post' }, headers });
  assert.equal(wrongPost.statusCode, 404);
  const threaded = await comment({ parentId, body: 'A reply to the GIF' });
  assert.equal(threaded.statusCode, 200);
  assert.equal(threaded.json().comment.parentId, parentId);
  assert.equal(threaded.json().comment.parentAuthor, `test_${account.slice(0, 8)}`);
  assert.equal(threaded.json().post.commentCount, 3);
  const thread = (await app.inject(commentsUrl)).json();
  assert.equal(thread.length, 3);
  assert.equal(thread.find(({ id }) => id === gifReply.json().comment.id)?.gifSlug, 'reaction-test');
  assert.equal(thread.find(({ id }) => id === textReply.json().comment.id)?.gifSlug, null);
  assert.equal(thread.find(({ id }) => id === threaded.json().comment.id)?.parentId, parentId);
  const operator = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: adminPassword },
    headers: { 'x-memeify-request': '1' } });
  assert.equal(operator.statusCode, 200);
  const operatorHeaders = { 'x-memeify-request': '1', cookie: operator.cookies[0].name + '=' + operator.cookies[0].value };
  const adminList = (view, q = id) => app.inject({ url: `/api/admin/posts?view=${view}&q=${q}`, headers: operatorHeaders });
  const moderationUrl = `/api/admin/posts/${id}/moderation`;
  const moderate = (action, authHeaders = operatorHeaders) => app.inject({
    method: 'PUT', url: moderationUrl, payload: { action }, headers: authHeaders,
  });
  const trendingInCategory = async () => (await app.inject('/api/posts?order=trending&category=animals')).json().posts.some(post => post.id === id);
  const postUrl = `/api/posts/${id}`;
  assert.equal((await app.inject({ url: '/api/admin/stats', headers })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/admin/posts', headers })).statusCode, 401);
  assert.equal((await moderate('hide', headers)).statusCode, 401);
  const stats = await app.inject({ url: '/api/admin/stats', headers: operatorHeaders });
  assert.equal(stats.statusCode, 200);
  assert.equal(stats.json().registeredUsers, before.accounts + 1);
  const report = (reason, authHeaders = headers) => app.inject({
    method: 'POST', url: postUrl + '/report', payload: { reason }, headers: authHeaders,
  });
  assert.equal((await report('Spam', { 'x-memeify-request': '1' })).statusCode, 401);
  const submitted = await Promise.all([report('Spam'), report('Spam')]);
  assert.ok(submitted.every((response) => response.statusCode === 200));
  assert.deepEqual(submitted.map((response) => response.json().alreadyReported).sort(), [false, true]);
  const reported = await adminList('reported');
  assert.equal(reported.statusCode, 200, reported.body);
  assert.equal(reported.json().posts[0].reportCount, 1);
  assert.deepEqual(reported.json().posts[0].reasons, ['Spam']);
  assert.equal((await adminList('trending')).json().posts[0].id, id);
  assert.equal(await trendingInCategory(), true);

  const excluded = await moderate('exclude-trending');
  assert.equal(excluded.statusCode, 200, excluded.body);
  assert.deepEqual(excluded.json(), { hidden: false, excludedFromTrending: true });
  assert.equal(await trendingInCategory(), false);
  assert.equal((await adminList('trending')).json().posts.length, 0);
  assert.equal((await adminList('all', 'Test%20post')).json().posts[0].id, id);
  assert.equal((await onFeed()).id, id);
  assert.equal((await app.inject(postUrl)).statusCode, 200);
  const hidden = await app.inject({ method: 'POST', url: `/api/admin/hide/${id}`, payload: {}, headers: operatorHeaders });
  assert.equal(hidden.statusCode, 200);
  assert.equal(await onFeed(), undefined);
  assert.equal((await app.inject(postUrl)).statusCode, 404);
  assert.equal((await report('Spam')).statusCode, 404);
  assert.equal((await adminList('hidden')).json().posts[0].hidden, true);
  assert.equal((await adminList('reported')).json().posts.length, 0);

  const restored = await moderate('restore');
  assert.equal(restored.statusCode, 200, restored.body);
  assert.deepEqual(restored.json(), { hidden: false, excludedFromTrending: true });
  assert.equal((await app.inject(postUrl)).statusCode, 200);
  assert.equal(await trendingInCategory(), false);
  assert.equal((await moderate('allow-trending')).statusCode, 200);
  assert.equal(await trendingInCategory(), true);
});

test('trending ranks recent engagement and paginates without exposing hidden or pending posts', async (context) => {
  const database = openPlatformDatabase({ connectionString: databaseUrlSchema.parse(process.env.DATABASE_URL),
    max: 2, statementTimeoutMs: 2500, onBackgroundError: (error) => assert.fail(error) });
  const app = buildApi({ database });
  const prefix = 'trend' + randomUUID().replaceAll('-', '');
  const ids = [];
  context.after(async () => {
    try { await database.pool.query('delete from posts where id=any($1)', [ids]); }
    finally { await app.close(); }
  });
  await app.register(async (scope) => {
    communityRoutes(scope, { pool: database.pool, dataDir: tmpdir(), secure: false, processMedia: false,
      listCategories: database.listCategories });
  });
  const now = Date.now();
  async function insert(suffix, age, score, comments = 0, hidden = null, published = true) {
    const id = prefix + '-' + suffix;
    ids.push(id);
    await database.pool.query(`insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at,score,comment_count,hidden_at,published)
      values($1,$2,'animals','test','','image','/test.jpg','','',$3,$4,$5,$6,$7)`,
    [id, prefix, now - age, score, comments, hidden, published]);
    return id;
  }
  for (let i = 1; i <= 25; i++) await insert(String(i), 3_600_000, i);
  const old = await insert('older', 6 * 86_400_000, 500);
  const discussion = await insert('discussion', 3_600_000, 0, 100);
  await insert('expired', 8 * 86_400_000, 99999);
  await insert('hidden', 0, 99999, 0, now);
  await insert('pending', 0, 99999, 0, null, false);
  await insert('future', -86_400_000, 99999);
  await insert('inactive', 0, 0);
  const path = `/api/posts?order=trending&category=animals&q=${prefix}`;
  const response = await app.inject(path);
  assert.equal(response.statusCode, 200);
  const first = response.json();
  assert.equal(first.posts.length, 20);
  assert.equal(first.totalPosts, 27);
  assert.equal(first.posts[0].totalPosts, undefined);
  assert.equal(first.posts[0].id, discussion);
  assert.equal(JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString()).length, 4);
  const next = await app.inject(`${path}&cursor=${encodeURIComponent(first.nextCursor)}`);
  assert.equal(next.statusCode, 200);
  const second = next.json();
  assert.equal(second.totalPosts, undefined);
  assert.equal(second.nextCursor, null);
  const ranked = [...first.posts, ...second.posts].map(post => post.id);
  assert.equal(ranked.length, 27);
  assert.equal(new Set(ranked).size, 27);
  assert.ok(ranked.indexOf(prefix + '-25') < ranked.indexOf(old));
  assert.equal((await app.inject(path + 'missing')).json().totalPosts, 0);
  assert.equal((await app.inject(path + '&cursor=invalid')).statusCode, 400);
});

test('anonymous accounts reserve names atomically and retain public activity after a rename', async (context) => {
  const database = openPlatformDatabase({ connectionString: databaseUrlSchema.parse(process.env.DATABASE_URL),
    max: 5, statementTimeoutMs: 5000, onBackgroundError: (error) => assert.fail(error) });
  const app = buildApi({ database });
  const dataDir = await mkdtemp(join(tmpdir(), 'memeify-auth-test-'));
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const newHandle = 'Dahi' + suffix;
  const finalHandle = 'Nimbu' + suffix;
  const accountIds = [];
  const inbox = new Map();
  let postId;
  context.after(async () => {
    try {
      if (postId) await database.pool.query('delete from posts where id=$1', [postId]);
      await database.pool.query('delete from username_pool where key in (lower($1),lower($2))', [newHandle, finalHandle]);
      await database.pool.query('update username_pool set claimed=false,reserved_for=null where reserved_for=any($1)', [accountIds]);
      await database.pool.query('delete from accounts where id=any($1)', [accountIds]);
    } finally {
      await app.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  await app.register(async (scope) => {
    communityRoutes(scope, { pool: database.pool, dataDir, secure: true, processMedia: false,
      mailer: async (email, code) => { inbox.set(email, code); }, listCategories: database.listCategories });
  });

  const write = (method, url, payload, cookie, extra = {}) => app.inject({
    method, url, payload, remoteAddress: 'fd00:' + suffix.match(/.{4}/g).join(':') + '::1',
    headers: { 'x-memeify-request': '1', ...(cookie ? { cookie } : {}), ...extra },
  });
  const password = 'A private test-only passphrase';
  const cookieFor = (response) => response.headers['set-cookie'].split(';')[0];
  const poolAvailable = async () => (await database.pool.query(
    'select count(*)::int as total from username_pool where not claimed')).rows[0].total;
  const initialAvailable = await poolAvailable();
  assert.ok(initialAvailable >= 2000);
  assert.equal((await app.inject('/api/posts?q=panic')).statusCode, 200);
  assert.equal((await app.inject('/api/posts/panic-mode/comments')).statusCode, 200);
  assert.equal((await app.inject('/api/account')).json().account, null);
  assert.equal((await write('PUT', '/api/posts/panic-mode/vote', { value: 1 })).statusCode, 401);
  assert.equal((await write('PUT', '/api/posts/panic-mode/bookmark', { saved: true })).statusCode, 401);
  assert.equal((await write('POST', '/api/posts/panic-mode/comments', { body: 'guest' })).statusCode, 401);

  assert.equal((await write('POST','/api/account/register',{ password })).statusCode,400);
  const emails = [suffix + 'a@gmail.com',suffix + 'b@gmail.com'];
  const register = async email => {
    const issued = await write('POST','/api/account/mailbox/code',{ email });
    assert.equal(issued.statusCode,200);
    assert.deepEqual(issued.json(),{ sent:true });
    return write('POST','/api/account/register',{ password,email,code:inbox.get(email) });
  };
  const registrations = await Promise.all(emails.map(register));
  const [first, second] = registrations.map((response) => {
    assert.equal(response.statusCode, 200, response.body);
    const { account } = response.json();
    accountIds.push(account.id);
    assert.match(account.loginId, /^mm-[a-z0-9]{32}$/);
    assert.match(response.headers['set-cookie'], /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
    return account;
  });
  const [ownerCookie, otherCookie] = registrations.map(cookieFor);
  assert.notEqual(first.handle.toLowerCase(), second.handle.toLowerCase());
  assert.notEqual(first.loginId, second.loginId);
  assert.equal((await write('POST','/api/account/register',{ password,email:emails[0],code:inbox.get(emails[0]) })).statusCode,400);
  assert.equal((await register(suffix+'a+again@googlemail.com')).statusCode,409);
  assert.equal(await poolAvailable(), initialAvailable - 2);

  const form = new FormData();
  form.set('title', 'Anonymous upload');
  form.set('community', 'animals');
  form.set('body', '');
  form.set('alt', '');
  const image = await readFile(new URL('../../../site/public/memes/the-box-is-fine.jpg', import.meta.url));
  form.set('media', new Blob([image], { type: 'image/jpeg' }), 'meme.jpg');
  const uploadRequest = new Request('http://localhost/api/posts', { method: 'POST', body: form });
  const multipartHeaders = { 'content-type': uploadRequest.headers.get('content-type') };
  const multipart = Buffer.from(await uploadRequest.arrayBuffer());
  assert.equal((await write('POST', '/api/posts', multipart, undefined, multipartHeaders)).statusCode, 401);
  const upload = await write('POST', '/api/posts', multipart, ownerCookie, multipartHeaders);
  assert.equal(upload.statusCode, 201, upload.body);
  postId = upload.json().id;
  assert.equal(upload.json().authorId, first.id);
  assert.equal((await write('PUT', `/api/posts/${postId}/vote`, { value: 1 }, otherCookie)).json().score, 1);

  const commentsUrl = `/api/posts/${postId}/comments`;
  const commentResponse = await write('POST', commentsUrl, { body: '<b>Just text</b>' }, ownerCookie);
  assert.equal(commentResponse.statusCode, 200, commentResponse.body);
  const { comment } = commentResponse.json();
  assert.equal(comment.authorId, first.id);
  assert.match(comment.authorAvatarId, /^[1-9]\d*$/);
  assert.equal(comment.body, '<b>Just text</b>');
  const reply = await write('POST', commentsUrl, { body: 'Reply', parentId: comment.id }, ownerCookie);
  assert.equal(reply.json().comment.parentId, comment.id);
  const likeUrl = `${commentsUrl}/${comment.id}/like`;
  assert.equal((await write('PUT', likeUrl, { liked: true })).statusCode, 401);
  const likes = await Promise.all(Array.from({ length: 4 }, () => write('PUT', likeUrl, { liked: true }, otherCookie)));
  for (const response of likes) {
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { liked: true, likes: 1 });
  }
  assert.deepEqual((await write('PUT', likeUrl, { liked: false }, otherCookie)).json(), { liked: false, likes: 0 });

  const settings = '/api/account/username';
  const check = (handle, cookie = ownerCookie) => app.inject({
    url: settings + '?handle=' + encodeURIComponent(handle), headers: { cookie },
  });
  assert.equal((await check(second.handle.toUpperCase())).json().available, false);
  assert.equal((await write('PUT', settings, { handle: 'admin_team' }, ownerCookie)).statusCode, 400);
  assert.equal((await write('PUT', settings, { handle: 'm4darchod' }, ownerCookie)).statusCode, 400);
  assert.equal((await check(newHandle)).json().available, true);
  const renames = await Promise.all([
    write('PUT', settings, { handle: newHandle }, ownerCookie),
    write('PUT', settings, { handle: newHandle.toUpperCase() }, otherCookie),
  ]);
  assert.deepEqual(renames.map(({ statusCode }) => statusCode).sort(), [200, 409]);
  const winnerIndex = renames.findIndex(({ statusCode }) => statusCode === 200);
  const winningRename = renames[winnerIndex].json().account;
  assert.ok(winningRename.usernameChangeAfter > Date.now());
  const blocked = await write('PUT', settings, { handle: finalHandle }, registrations.map(cookieFor)[winnerIndex]);
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.match(blocked.json().error, /once every 30 days/);
  assert.equal((await database.pool.query('select key from username_pool where key=lower($1)', [finalHandle])).rowCount, 0);
  const ownerHandle = renames[0].statusCode === 200 ? newHandle : first.handle;
  const profile = await app.inject(`/api/profiles/${first.id}`);
  assert.equal(profile.statusCode, 200, profile.body);
  assert.deepEqual(Object.keys(profile.json()).sort(), ['avatarId', 'comments', 'handle', 'id', 'posts', 'stats']);
  assert.match(profile.json().avatarId, /^[1-9]\d*$/);
  assert.equal(upload.json().authorAvatarId, profile.json().avatarId);
  assert.equal(comment.authorAvatarId, profile.json().avatarId);
  const otherProfile = await app.inject(`/api/profiles/${second.id}`);
  assert.equal(otherProfile.statusCode, 200, otherProfile.body);
  assert.notEqual(otherProfile.json().avatarId, profile.json().avatarId);
  assert.equal(profile.json().handle, ownerHandle);
  assert.deepEqual(profile.json().stats, { posts: 1, comments: 2, moxies: 1 });
  assert.equal(profile.body.includes(first.loginId), false);
  assert.equal((await app.inject(`/api/posts/${postId}`)).json().author, ownerHandle);
  assert.ok((await app.inject(commentsUrl)).json().every(({ author, authorAvatarId }) =>
    author === ownerHandle && authorAvatarId === profile.json().avatarId));

  await database.pool.query('update accounts set username_change_after=$1 where id=$2', [Date.now() - 1, first.id]);
  const renamed = await write('PUT', settings, { handle: finalHandle }, ownerCookie);
  assert.equal(renamed.statusCode, 200, renamed.body);
  const newOwner = renamed.json().account;
  assert.equal(newOwner.id, first.id);
  assert.equal(newOwner.loginId, first.loginId);
  assert.equal((await app.inject(`/api/profiles/${first.id}`)).json().avatarId, profile.json().avatarId);
  assert.equal((await app.inject(`/api/posts/${postId}`)).json().author, newOwner.handle);
  assert.equal((await check(first.handle, otherCookie)).json().available, false);
  assert.equal((await write('POST', '/api/account/logout', {}, ownerCookie)).statusCode, 200);
  assert.equal((await write('PUT', `/api/posts/${postId}/vote`, { value: 1 }, ownerCookie)).statusCode, 401);
  assert.equal((await write('POST', '/api/account/login', { loginId: first.loginId, password: 'incorrect password' })).statusCode, 401);
  const login = await write('POST', '/api/account/login', { loginId: first.loginId, password });
  assert.equal(login.statusCode, 200, login.body);
  assert.deepEqual(login.json().account, newOwner);
});
