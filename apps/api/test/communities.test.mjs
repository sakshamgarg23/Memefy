import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { openPlatformDatabase } from '@memeify/database';
import sharp from 'sharp';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';

test('community creators own their communities, with private membership, scoped moderation and site appeals', async t => {
  const db = openPlatformDatabase({ connectionString: process.env.DATABASE_URL, max: 6, statementTimeoutMs: 5000,
    onBackgroundError: assert.fail });
  const app = buildApi({ database: db });
  const dataDir = await mkdtemp(join(tmpdir(), 'memeify-community-test-'));
  const tag = randomUUID().slice(0, 8);
  const groups = ['placement-' + tag, 'campus-' + tag];
  const [first, second] = groups;
  const posts = [randomUUID(), randomUUID(), randomUUID()];
  const [post, otherPost, platformRemoval] = posts;
  const users = ['mod', 'member', 'reporter', 'owner', 'unverified'].map(label => ({ id: randomUUID(), handle: label + tag }));
  const [mod, member, reporter, owner, unverified] = users;
  const sessionTokens = new Set();
  const visitor = randomUUID();
  const avatarObjects = new Map();
  t.mock.method(S3Client.prototype, 'send', async command => {
    if (command instanceof PutObjectCommand) avatarObjects.set(command.input.Key, command.input.Body);
    else if (command instanceof DeleteObjectCommand) avatarObjects.delete(command.input.Key);
    else assert.fail('Unexpected cloud storage call in community test');
    return {};
  });
  t.after(async () => {
    try {
      await db.pool.query('delete from sessions where digest=any($1)', [[...sessionTokens]]);
      await db.pool.query('delete from posts where community=any($1)', [groups]);
      await db.pool.query('delete from categories where id=any($1)', [groups]);
      await db.pool.query('delete from accounts where id=any($1)', [users.map(user => user.id)]);
    } finally {
      await app.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  await app.register(async scope => communityRoutes(scope, {
    pool: db.pool, dataDir, secure: false, processMedia: false, listCategories: db.listCategories,
    r2: { accountId: 'test-account', bucket: 'test-media', accessKeyId: 'test-key', secretAccessKey: 'test-secret' },
  }));

  async function cookie(user) {
    const token = randomUUID().replaceAll('-', '').repeat(2);
    const digest = createHash('sha256').update(token).digest('hex');
    sessionTokens.add(digest);
    await db.pool.query('insert into sessions(digest,account,expires_at) values ($1,$2,$3)',
      [digest, user?.id ?? null, Date.now() + 600_000]);
    return (user ? 'memeify_session=' : 'memeify_operator=') + token;
  }

  for (const user of users) {
    await db.pool.query('insert into accounts(id,handle,mailbox_key) values ($1,$2,$3)', [user.id, user.handle, user === unverified ? null : user.id]);
    user.cookie = await cookie(user);
  }
  const admin = await cookie();
  const read = (url, session) => app.inject({ url, headers: session ? { cookie: session } : {} });
  const write = (method, url, payload, session, extras = {}) => app.inject({
    method, url, payload, headers: { 'x-memeify-request': '1', ...(session ? { cookie: session } : {}), ...extras },
  });
  async function expect(response, code) {
    const result = await response;
    assert.equal(result.statusCode, code, result.body);
    return result.json();
  }
  function group(id = first) { return '/api/communities/' + id; }
  function modPost(id = post, community = first) { return group(community) + '/posts/' + id + '/moderation'; }
  const create = id => ({ id, name: 'Student memes ' + id, description: 'Memes about placements.', rules: 'Keep posts on topic.' });
  await expect(write('POST', '/api/admin/communities', create(first), admin), 404);
  await expect(write('POST', '/api/communities', create(first)), 401);
  await expect(write('POST', '/api/communities', create(first), admin), 401);
  await expect(write('POST', '/api/communities', create(first), unverified.cookie), 403);
  await expect(write('POST', '/api/communities', create(first), owner.cookie, { origin: 'https://foreign.invalid' }), 403);
  const creation = await Promise.all([owner, owner].map(user => write('POST', '/api/communities', create(first), user.cookie)));
  assert.deepEqual(creation.map(response => response.statusCode).sort(), [201, 409]);
  const sticker = 'sticker:chai';
  await expect(write('POST', '/api/communities', { ...create(second), avatar: 'sticker:unknown' }, reporter.cookie), 400);
  await expect(write('POST', '/api/communities', { ...create(second), avatar: sticker }, reporter.cookie), 201);
  assert.equal((await expect(read(group(second)), 200)).avatar, sticker);
  await expect(read(group('missing-' + tag)), 404);
  assert.equal((await expect(read(group()), 200)).rules, 'Keep posts on topic.');
  assert.equal((await expect(read(group()), 200)).moderator, false);
  assert.equal((await expect(read(group()), 200)).owner, false);
  const owned = await expect(read(group(), owner.cookie), 200);
  assert.deepEqual([owned.owner, owned.joined, owned.moderator, owned.members], [true, true, true, 1]);
  assert.deepEqual((await expect(read('/api/account/communities', owner.cookie), 200)).joined, [first]);
  await expect(read(group() + '/moderation', owner.cookie), 200);
  const settings = { name: 'Campus placements', description: 'Interview and placement memes.' };
  await expect(write('PUT', group(second) + '/settings', settings, owner.cookie), 403);
  await expect(write('PUT', group() + '/settings', settings, member.cookie), 403);
  await expect(write('PUT', group() + '/settings', settings, owner.cookie), 200);
  assert.equal((await expect(read(group()), 200)).name, settings.name);
  for (const [index, id] of posts.entries()) {
    await db.pool.query(
      "insert into posts(id,title,community,author,author_account,body,kind,media,alt,tags,created_at) values ($1,$2,$3,$4,$5,'','image','/media/sample.jpg','','',$6)",
      [id, 'Post ' + index, index === 1 ? second : first, member.handle, member.id, Date.now() + index]);
  }

  await expect(write('PUT', group() + '/membership', { joined: true }), 401);
  await expect(write('PUT', group() + '/membership', { joined: true }, member.cookie, { origin: 'https://foreign.invalid' }), 403);
  await Promise.all([true, true].map(joined => expect(write('PUT', group() + '/membership', { joined }, member.cookie), 200)));
  assert.deepEqual((await expect(read('/api/account/communities', member.cookie), 200)).joined, [first]);
  assert.equal((await expect(read(group()), 200)).members, 2);
  assert.equal((await expect(read(group(), member.cookie), 200)).joined, true);
  assert.equal((await expect(read(group(), reporter.cookie), 200)).joined, false);
  const joinedFeed = await expect(read('/api/posts?joined=1&order=new', member.cookie), 200);
  assert.deepEqual(joinedFeed.posts.map(item => item.id), [platformRemoval, post]);
  assert.equal(joinedFeed.totalPosts, 2);
  const guestFeed = await expect(read('/api/posts?joined=1'), 200);
  assert.deepEqual(guestFeed.posts, []);
  assert.equal(guestFeed.totalPosts, 0);
  await db.pool.query('insert into bookmarks(account,post) values ($1,$2),($1,$3)', [member.id, post, otherPost]);
  assert.equal((await expect(read('/api/posts?saved=1', member.cookie), 200)).totalPosts, 2);
  assert.equal((await expect(read('/api/posts?saved=1&category=' + first, member.cookie), 200)).totalPosts, 1);
  assert.equal((await expect(read('/api/posts?saved=1', reporter.cookie), 200)).totalPosts, 0);
  assert.deepEqual((await expect(read('/api/posts?category=' + first + '&order=new'), 200)).posts.map(item => item.id),
    [platformRemoval, post]);

  await expect(write('PUT', modPost(), { action: 'pin' }, member.cookie), 403);
  await expect(write('PUT', group() + '/moderators', { handle: mod.handle, enabled: true }, member.cookie), 403);
  await expect(write('PUT', group() + '/moderators', { handle: unverified.handle, enabled: true }, owner.cookie), 404);
  await expect(write('PUT', group() + '/moderators', { handle: mod.handle, enabled: true }, owner.cookie), 200);
  assert.deepEqual((await expect(read(group() + '/moderators', owner.cookie), 200)).moderators, [mod.handle]);
  await expect(read(group() + '/moderators', mod.cookie), 403);
  await expect(write('PUT', group() + '/settings', settings, mod.cookie), 403);
  const png = await sharp({ create: { width: 48, height: 32, channels: 3, background: '#edf88a' } }).png().toBuffer();
  async function uploadAvatar(session, file = png) {
    const form = new FormData();
    for (const [key, value] of Object.entries(settings)) form.set(key, value);
    form.set('photo', new Blob([file], { type: 'image/png' }), 'test.png');
    const upload = new Response(form);
    return write('PUT', group() + '/settings', Buffer.from(await upload.arrayBuffer()), session, {
      'content-type': upload.headers.get('content-type'),
    });
  }
  await expect(uploadAvatar(mod.cookie), 403);
  await expect(uploadAvatar(owner.cookie, Buffer.from('This file is not an image.')), 415);
  assert.equal(avatarObjects.size, 0);
  await expect(uploadAvatar(owner.cookie), 200);
  const photoId = (await expect(read(group()), 200)).avatar.slice(6);
  const photoPath = '/api/community-avatars/' + photoId;
  const photo = await read(photoPath);
  assert.equal(photo.statusCode, 302, photo.body);
  const object = new URL(photo.headers.location).pathname;
  assert.ok(object.endsWith('/memes/' + photoId + '.webp'));
  const { format, width, height } = await sharp(avatarObjects.get('memes/' + photoId + '.webp')).metadata();
  assert.deepEqual([format, width, height], ['webp', 192, 192]);
  await expect(write('PUT', group() + '/settings', settings, owner.cookie), 200);
  assert.equal((await expect(read(group()), 200)).avatar, 'photo:' + photoId);
  await expect(write('PUT', group() + '/settings', { ...settings, avatar: sticker }, owner.cookie), 200);
  assert.equal((await expect(read(group()), 200)).avatar, sticker);
  await expect(read(photoPath), 404);
  assert.equal(avatarObjects.size, 0);
  const adminAvatar = '/api/admin/communities/' + first + '/avatar';
  await expect(write('PUT', adminAvatar, { avatar: null }), 401);
  await expect(write('PUT', adminAvatar, { avatar: null }, owner.cookie), 401);
  await expect(write('PUT', adminAvatar, { avatar: null }, mod.cookie), 401);
  await expect(app.inject({ method: 'PUT', url: adminAvatar, payload: { avatar: null }, headers: { cookie: admin } }), 403);
  await expect(write('PUT', adminAvatar, { avatar: null }, admin, { origin: 'https://foreign.invalid' }), 403);
  await expect(write('PUT', adminAvatar, {}, admin), 400);
  await expect(write('PUT', adminAvatar, { avatar: 'sticker:unknown' }, admin), 400);
  await expect(write('PUT', adminAvatar, { avatar: 'photo:' + randomUUID() }, admin), 400);
  await expect(write('PUT', '/api/admin/communities/missing-' + tag + '/avatar', { avatar: null }, admin), 404);
  const beforeAdminEdit = await expect(read(group(), owner.cookie), 200);
  const ownerless = 'admin-avatar-' + tag;
  groups.push(ownerless);
  await db.pool.query("insert into categories(id,name,description,rules) values ($1,'Ownerless fixture','Admin picture test','Keep it civil')", [ownerless]);
  const ownerlessAvatar = '/api/admin/communities/' + ownerless + '/avatar';
  assert.equal((await expect(write('PUT', ownerlessAvatar, { avatar: sticker }, admin), 200)).avatar, sticker);
  assert.equal((await expect(read(group(ownerless)), 200)).avatar, sticker);
  async function adminPhoto(path, file = png) {
    const form = new FormData();
    form.set('photo', new Blob([file], { type: 'image/png' }), 'admin.png');
    const upload = new Response(form);
    return write('PUT', path, Buffer.from(await upload.arrayBuffer()), admin, {
      'content-type': upload.headers.get('content-type'),
    });
  }
  await expect(adminPhoto(adminAvatar, Buffer.from('Invalid image')), 415);
  await expect(adminPhoto(adminAvatar, Buffer.alloc(2 * 1024 * 1024 + 1)), 413);
  await expect(adminPhoto('/api/admin/communities/missing-' + tag + '/avatar'), 404);
  assert.equal(avatarObjects.size, 0);
  const { avatar: adminPhotoId } = await expect(adminPhoto(adminAvatar), 200);
  assert.match(adminPhotoId, /^photo:[0-9a-f-]{36}$/);
  const adminPhotoPath = '/api/community-avatars/' + adminPhotoId.slice(6);
  assert.equal((await read(adminPhotoPath)).statusCode, 302);
  const adminImage = await sharp(avatarObjects.get('memes/' + adminPhotoId.slice(6) + '.webp')).metadata();
  assert.deepEqual([adminImage.format, adminImage.width, adminImage.height], ['webp', 192, 192]);
  const afterAdminEdit = await expect(read(group(), owner.cookie), 200);
  for (const field of ['name', 'description', 'rules', 'owner', 'members']) {
    assert.deepEqual(afterAdminEdit[field], beforeAdminEdit[field], 'Admin picture edits must preserve ' + field);
  }
  assert.equal((await expect(read('/api/admin/communities', admin), 200)).communities.find(item => item.id === first).avatar, adminPhotoId);
  assert.equal((await expect(write('PUT', adminAvatar, { avatar: sticker }, admin), 200)).avatar, sticker);
  assert.equal(avatarObjects.size, 0);
  await expect(read(adminPhotoPath), 404);
  assert.equal((await expect(write('PUT', adminAvatar, { avatar: null }, admin), 200)).avatar, null);
  assert.equal((await expect(read(group()), 200)).avatar, null);
  await expect(write('PUT', group() + '/moderators', { handle: member.handle, enabled: true }, mod.cookie), 403);
  await expect(write('PUT', '/api/admin/communities/' + first + '/moderators', { handle: owner.handle, enabled: false }, admin), 409);
  await expect(write('PUT', group() + '/restrictions', { handle: owner.handle, restricted: true, reason: 'Repeated spam' }, mod.cookie), 409);
  await expect(read(group(second) + '/moderation', mod.cookie), 403);
  await expect(write('PUT', modPost(otherPost), { action: 'pin' }, mod.cookie), 404);
  await expect(write('PUT', group() + '/rules', { rules: 'No personal details.' }, mod.cookie), 200);
  await expect(write('PUT', modPost(), { action: 'pin' }, mod.cookie), 200);
  assert.equal((await expect(read(group()), 200)).pinned.id, post);

  await expect(write('POST', '/api/posts/' + post + '/report', { reason: 'Contains personal details' }, reporter.cookie), 200);
  assert.equal((await expect(read(group() + '/moderation', mod.cookie), 200)).posts[0].id, post);
  await expect(write('PUT', modPost(), { action: 'dismiss' }, mod.cookie), 200);
  assert.deepEqual((await expect(read(group() + '/moderation', mod.cookie), 200)).posts, []);

  const postFields = { title: 'Upload test', community: first, body: '', alt: '', type: 'video/mp4' };
  const video = randomUUID();
  await expect(write('PUT', group() + '/restrictions', { handle: member.handle, restricted: true, reason: 'Repeated spam' }, mod.cookie), 200);
  assert.equal((await expect(read(group(), member.cookie), 200)).restricted, true);
  await expect(write('POST', '/api/posts/' + post + '/comments', { body: 'Restricted reply' }, member.cookie), 403);
  await expect(write('POST', '/api/uploads/r2/start', { community: first, type: 'video/mp4', size: 100 }, member.cookie), 403);
  await expect(write('POST', '/api/uploads/r2/' + video + '/finish', postFields, member.cookie), 403);
  await expect(write('POST', '/api/posts/' + otherPost + '/comments', { body: 'Still active here' }, member.cookie), 200);
  await expect(write('PUT', group() + '/restrictions', { handle: member.handle, restricted: false }, mod.cookie), 200);
  const conversation = '/api/posts/' + post + '/comments';
  const { comment } = await expect(write('POST', conversation, { body: 'Welcome back' }, member.cookie), 200);
  const gif = await expect(write('POST', conversation, { gifSlug: 'memeify-lol', parentId: comment.id }, reporter.cookie), 200);
  const persisted = (await expect(read(conversation), 200)).find(row => row.id === gif.comment.id);
  assert.deepEqual([persisted.body, persisted.gifSlug, persisted.parentId], ['', 'memeify-lol', comment.id]);
  await expect(write('POST', conversation, { gifSlug: 'memeify-nonexistent' }, reporter.cookie), 400);
  const commentMod = group() + '/comments/' + comment.id + '/moderation';
  await expect(write('POST', conversation + '/' + comment.id + '/report', { reason: 'Spam' }, reporter.cookie), 200);
  assert.equal((await expect(read(group() + '/comments/moderation', mod.cookie), 200)).comments[0].id, comment.id);
  await expect(write('PUT', commentMod, { action: 'hide' }, reporter.cookie), 403);
  await expect(write('PUT', commentMod, { action: 'hide' }, mod.cookie), 200);
  const [removedComment] = await expect(read(conversation), 200);
  assert.equal(removedComment.removed, true);
  assert.equal(removedComment.body, '');
  assert.equal(removedComment.authorId, null);
  await expect(write('POST', conversation, { body: 'A reply', parentId: comment.id }, reporter.cookie), 404);
  await expect(write('PUT', '/api/admin/community-comments/' + comment.id, { action: 'hide' }, admin), 200);
  await expect(write('PUT', commentMod, { action: 'restore' }, mod.cookie), 409);
  await expect(write('PUT', '/api/admin/community-comments/' + comment.id, { action: 'restore' }, admin), 200);
  assert.equal((await expect(read(conversation), 200))[0].body, 'Welcome back');

  await expect(write('PUT', modPost(), { action: 'hide', reason: 'Contains private details' }, mod.cookie), 200);
  assert.equal((await expect(read(group()), 200)).pinned, null);
  await expect(read('/api/posts/' + post), 404);
  assert.equal((await expect(read('/api/profiles/' + member.id, member.cookie), 200)).communityRemovals[0].id, post);
  assert.equal((await expect(read('/api/profiles/' + member.id, reporter.cookie), 200)).communityRemovals, undefined);
  await expect(read('/api/posts/' + post + '/community-appeal', reporter.cookie), 404);
  const appeal = '/api/posts/' + post + '/community-appeal';
  await expect(write('PUT', appeal, { body: 'Please review the decision.' }, member.cookie), 200);
  await expect(write('PUT', appeal, { body: 'Duplicate appeal.' }, member.cookie), 409);
  const adminAppeal = '/api/admin/community-appeals/' + post;
  await expect(write('PUT', adminAppeal, { decision: 'restore' }, mod.cookie), 401);
  await expect(write('PUT', adminAppeal, { decision: 'restore' }, admin), 200);
  await expect(read('/api/posts/' + post), 200);
  await expect(write('PUT', '/api/admin/posts/' + platformRemoval + '/moderation', { action: 'hide' }, admin), 200);
  await expect(write('PUT', modPost(platformRemoval), { action: 'restore' }, mod.cookie), 409);

  const visitCookie = 'memeify_visitor=' + visitor;
  await expect(write('POST', '/api/communities/visit', { post, shared: true }, visitCookie), 200);
  await expect(write('POST', '/api/communities/visit', { post, shared: true }, visitCookie), 200);
  await db.pool.query("update community_visits set day=day-1 where community=$1 and visitor=$2", [first, visitor]);
  await expect(write('POST', '/api/communities/visit', { community: first }, visitCookie), 200);
  const overview = await expect(read('/api/admin/communities', admin), 200);
  const stats = overview.communities.find(item => item.id === first);
  assert.deepEqual([stats.sharedVisitors, stats.returnedVisitors, stats.contributors], [1, 1, 1]);
  await expect(write('PUT', group() + '/membership', { joined: false }, member.cookie), 200);
  assert.deepEqual((await expect(read('/api/posts?joined=1', member.cookie), 200)).posts, []);
  await expect(write('PUT', group() + '/moderators', { handle: mod.handle, enabled: false }, owner.cookie), 200);
  await expect(write('PUT', modPost(), { action: 'pin' }, mod.cookie), 403);
});

test('text publishing works without storage and shares one burst limit across API instances', async t => {
  const options = { connectionString: process.env.DATABASE_URL, max: 5, statementTimeoutMs: 5000, onBackgroundError: assert.fail };
  const database = openPlatformDatabase(options);
  const secondDatabase = openPlatformDatabase(options);
  const servers = [database, secondDatabase].map(db => buildApi({ database: db }));
  const owner = randomUUID();
  const unverified = randomUUID();
  const session = randomUUID().replaceAll('-', '').repeat(2);
  const pending = randomUUID().replaceAll('-', '').repeat(2);
  const ip = '192.0.2.38';
  const visitorKeys = [owner, unverified].map(id => 'pace:publish:text:' + id);
  const digest = value => createHash('sha256').update(value).digest('hex');
  t.after(async () => {
    try {
      await database.pool.query('delete from posts where author_account=$1', [owner]);
      await database.pool.query('delete from accounts where id=any($1)', [[owner, unverified]]);
      await database.pool.query('delete from request_limits where key=any($1)',
        [[...visitorKeys, 'pace:publish:text:ip:' + digest(ip)]]);
    } finally { await Promise.all(servers.map(app => app.close())); }
  });
  for (const [index, app] of servers.entries()) {
    const db = [database, secondDatabase][index];
    await app.register(async scope => communityRoutes(scope, {
      pool: db.pool, dataDir: tmpdir(), secure: false, processMedia: false, uploadsAvailable: false, listCategories: db.listCategories,
    }));
  }
  await database.pool.query('insert into accounts(id,handle,mailbox_key) values ($1,$2,$3),($4,$5,null)',
    [owner, 'writer' + owner.slice(0, 8), owner, unverified, 'guest' + unverified.slice(0, 8)]);
  await database.pool.query('insert into sessions(digest,account,expires_at) values ($1,$2,$3),($4,$5,$3)',
    [digest(session), owner, Date.now() + 60_000, digest(pending), unverified]);

  const post = (app, payload, token, headers = {}) => app.inject({
    method: 'POST', url: '/api/posts/text', payload, remoteAddress: ip,
    headers: { 'x-memeify-request': '1', ...(token && { cookie: 'memeify_session=' + token }), ...headers },
  });
  const draft = id => ({ id, title: 'Text-only post', community: 'animals', body: 'Published without an attachment.' });
  assert.equal((await post(servers[0], draft(randomUUID()))).statusCode, 401);
  assert.equal((await post(servers[0], draft(randomUUID()), pending)).statusCode, 403);
  assert.equal((await post(servers[1], draft(randomUUID()), session, { origin: 'https://foreign.invalid' })).statusCode, 403);
  assert.equal((await post(servers[1], { ...draft(randomUUID()), title: '  ' }, session)).statusCode, 400);

  const submissions = Array.from({ length: 5 }, () => draft(randomUUID()));
  const outcomes = await Promise.all(submissions.map((input, index) => post(servers[index % 2], input, session)));
  assert.deepEqual(outcomes.map(item => item.statusCode).sort(), [201, 201, 201, 429, 429]);
  for (const item of outcomes.filter(item => item.statusCode === 429)) assert.ok(Number(item.headers['retry-after']) > 0);
  const result = outcomes.find(item => item.statusCode === 201).json();
  assert.deepEqual([result.kind, result.media, result.poster, result.body], ['text', '', null, submissions[0].body]);
  assert.equal((await post(servers[1], draft(result.id), session)).statusCode, 200);
  assert.equal((await servers[0].inject('/api/posts?kind=text')).json().posts.filter(item => item.authorId === owner).length, 3);
  const profile = (await servers[1].inject('/api/profiles/' + owner)).json();
  assert.equal(profile.posts.find(item => item.id === result.id).preview, null);
});
