import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { S3Client } from '@aws-sdk/client-s3';
import { openPlatformDatabase } from '@memeify/database';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';

const ffmpeg = process.env.MEMEIFY_FFMPEG_PATH ?? 'ffmpeg';
const hash = value => createHash('sha256').update(value).digest('hex');

function mp4Atoms(bytes) {
  const types = [];
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length);
    types.push(bytes.toString('ascii', offset + 4, offset + 8));
    offset += size;
  }
  return types;
}

test('cloud video uploads publish both renditions, retry partial writes, and backfill older posts safely', { timeout: 45_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'memeify-cloud-video-test-'));
  const database = openPlatformDatabase({ connectionString: process.env.DATABASE_URL, max: 8,
    statementTimeoutMs: 6000, onBackgroundError: assert.fail });
  const app = buildApi({ database });
  const owner = randomUUID();
  let post;
  let imagePost;
  const old = randomUUID();
  const hidden = randomUUID();
  const broken = randomUUID();
  const prefix = '/api/media/r2/';
  const stored = new Map();
  const deferred = [];
  const removed = [];
  let rejectPoster = true;
  let releaseInput;
  const inputBlocked = new Promise(resolve => { releaseInput = resolve; });

  const send = S3Client.prototype.send;
  S3Client.prototype.send = async function (command) {
    const { Key, CopySource, Range, Body, ContentType } = command.input;
    if (command.constructor.name === 'CopyObjectCommand') {
      stored.set(Key, stored.get(CopySource.replace('test-videos/', '')));
      return {};
    }
    if (command.constructor.name === 'PutObjectCommand') {
      if (ContentType === 'image/jpeg' && rejectPoster) {
        rejectPoster = false;
        throw Error('Simulated poster upload failure');
      }
      stored.set(Key, { bytes: Buffer.from(Body), type: ContentType });
      return {};
    }
    if (command.constructor.name === 'DeleteObjectCommand') {
      removed.push(Key);
      stored.delete(Key);
      return {};
    }
    const entry = stored.get(Key);
    assert.ok(entry, 'expected test object');
    const result = { ContentLength: entry.bytes.length, ContentType: entry.type, ETag: 'unchanged' };
    if (command.constructor.name === 'HeadObjectCommand') return result;
    assert.equal(command.constructor.name, 'GetObjectCommand');
    if (!Range && Key === `memes/${post}.mp4`) await inputBlocked;
    return { ...result, Body: { transformToByteArray: async () => Range ? entry.bytes.subarray(0, 256) : entry.bytes } };
  };

  async function session(id = null) {
    const token = randomBytes(32).toString('hex');
    await database.pool.query('insert into sessions values ($1,$2,$3)', [hash(token), id, Date.now() + 60_000]);
    return `${id ? 'memeify_session' : 'memeify_operator'}=${token}`;
  }
  function call(method, url, payload, cookie, extra = {}) {
    return app.inject({ method, url, payload,
      headers: { 'x-memeify-request': '1', ...(cookie ? { cookie } : {}), ...extra } });
  }
  function body(response, status) {
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }
  async function settle() {
    const pending = deferred.splice(0);
    await Promise.all(pending);
  }

  let admin;
  try {
    const input = join(directory, 'original.mp4');
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=900x1200:rate=24',
      '-t', '2', '-threads', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', input], { timeout: 15_000 });
    const original = await readFile(input);
    const upload = { bytes: original, type: 'video/mp4' };

    await database.pool.query('insert into accounts(id,handle,mailbox_key) values($1,$2,$3)', [owner, 'video' + owner.slice(0, 10), owner]);
    const member = await session(owner);
    admin = await session();
    await app.register(async scope => communityRoutes(scope, {
      pool: database.pool, dataDir: directory, processMedia: false, secure: false,
      listCategories: database.listCategories,
      r2: { accountId: '0'.repeat(32), bucket: 'test-videos', accessKeyId: '1'.repeat(32), secretAccessKey: '2'.repeat(64) },
      backgroundVideo: { ffmpeg, cronSecret: 'a-test-secret', defer: promise => deferred.push(promise) },
    }));
    const begin = (type, size, cookie = member) => call('POST', '/api/uploads/r2/start', {
      type, size, community: 'animals',
    }, cookie);
    assert.equal((await begin('video/mp4', original.length, '')).statusCode, 401);
    assert.equal((await begin('video/mp4', 26 * 1024 * 1024)).statusCode, 413);
    const started = body(await begin('video/mp4', original.length), 200);
    post = started.id;
    assert.ok(new URL(started.uploadUrl).pathname.endsWith(`/pending/${owner}/${post}.mp4`));
    assert.equal(started.headers['If-None-Match'], '*');
    const finish = id => call('POST', `/api/uploads/r2/${id}/finish`, {
      type: 'video/mp4', title: 'Test clip', community: 'animals', body: '', alt: '',
    }, member);
    stored.set(`pending/${owner}/${post}.mp4`, upload);
    assert.deepEqual(body(await finish(post), 202), { id: post, status: 'queued' });
    assert.deepEqual(body(await finish(post), 202), { id: post, status: 'queued' });
    assert.equal((await call('GET', `/api/posts/${post}`)).statusCode, 404);
    assert.equal((await call('GET', `${prefix}${post}.mp4`)).statusCode, 404);
    assert.equal((await call('GET', `/api/uploads/${post}`)).statusCode, 404);
    const privateProfile = body(await call('GET', `/api/profiles/${owner}`, undefined, member), 200);
    assert.equal(privateProfile.videoUploads[0].id, post);
    assert.equal(body(await call('GET', `/api/profiles/${owner}`), 200).videoUploads, undefined);
    releaseInput();
    await settle();
    const published = body(await call('GET', `/api/uploads/${post}`, undefined, member), 200).post;
    assert.ok(published.poster.endsWith('.jpg'));
    assert.notEqual(published.media, prefix + post + '.mp4');
    assert.equal(body(await finish(post), 200).media, published.media);
    const mp4 = stored.get('memes/' + published.media.slice(prefix.length)).bytes;
    const jpeg = stored.get('memes/' + published.poster.slice(prefix.length)).bytes;
    const atoms = mp4Atoms(mp4);
    assert.ok(atoms.indexOf('moov') >= 0 && atoms.indexOf('moov') < atoms.indexOf('mdat'));
    assert.ok(mp4.length < original.length);
    assert.deepEqual([...jpeg.subarray(0, 3)], [255, 216, 255]);
    assert.equal(removed.length, 2);
    assert.ok(stored.has(`memes/${post}.mp4`));
    assert.equal(body(await call('GET', `/api/profiles/${owner}`), 200).posts.find(row => row.id === post).preview, published.poster);

    const jpegInput = await readFile(new URL('../../../site/public/memes/the-box-is-fine.jpg', import.meta.url));
    imagePost = body(await begin('image/jpeg', jpegInput.length), 200).id;
    stored.set(`pending/${owner}/${imagePost}.jpg`, { bytes: jpegInput, type: 'image/jpeg' });
    const image = body(await call('POST', `/api/uploads/r2/${imagePost}/finish`, {
      type: 'image/jpeg', title: 'Test photo', community: 'animals', body: '', alt: 'An image',
    }, member), 201);
    assert.deepEqual([image.kind, image.media], ['image', prefix + imagePost + '.jpg']);
    assert.equal((await call('GET', image.media)).statusCode, 302);
    const mismatch = body(await begin('image/jpeg', original.length), 200).id;
    stored.set(`pending/${owner}/${mismatch}.jpg`, { bytes: original, type: 'image/jpeg' });
    assert.equal((await call('POST', `/api/uploads/r2/${mismatch}/finish`, {
      type: 'image/jpeg', title: 'Wrong file format', community: 'animals', body: '', alt: '',
    }, member)).statusCode, 415);
    assert.equal((await call('GET', prefix + mismatch + '.jpg')).statusCode, 404);
    const throttled = await begin('image/jpeg', jpegInput.length);
    assert.equal(throttled.statusCode, 429);
    assert.ok(Number(throttled.headers['retry-after']) > 0);

    for (const id of [old, hidden]) {
      stored.set(`memes/${id}.mp4`, upload);
      await database.pool.query(`insert into posts(id,title,community,author,author_account,body,kind,media,alt,tags,created_at,hidden_at)
        values($1,'Older clip','animals','test',$2,'','video',$3,'','',$4,$5)`,
      [id, owner, prefix + id + '.mp4', Date.now(), id === hidden ? Date.now() : null]);
    }
    assert.equal((await call('POST', '/api/admin/videos/backfill', {}, member)).statusCode, 401);
    assert.equal((await call('GET', '/api/internal/video-recovery')).statusCode, 401);
    assert.equal(body(await call('POST', '/api/admin/videos/backfill', {}, admin), 202).queued, 1);
    assert.equal(body(await call('POST', '/api/admin/videos/backfill', {}, admin), 202).queued, 0);
    assert.equal((await call('GET', `/api/posts/${old}`)).statusCode, 200);
    await settle();
    const restored = body(await call('GET', `/api/posts/${old}`), 200);
    assert.ok(restored.poster);
    const cachedPath = await call('GET', `${prefix}${old}.mp4`);
    assert.equal(cachedPath.statusCode, 302);
    assert.ok(new URL(cachedPath.headers.location).pathname.endsWith(restored.media.slice(prefix.length)));
    assert.equal((await call('GET', `/api/posts/${hidden}`)).statusCode, 404);
    assert.ok(stored.has(`memes/${old}.mp4`));

    stored.set(`pending/${owner}/${broken}.mp4`, { ...upload, bytes: original.subarray(0, 256) });
    body(await finish(broken), 202);
    await settle();
    assert.equal(body(await call('GET', `/api/uploads/${broken}`, undefined, member), 200).status, 'failed');
    assert.equal((await call('GET', `/api/posts/${broken}`)).statusCode, 404);
    assert.equal((await call('GET', '/api/internal/video-recovery', undefined, undefined, { authorization: 'Bearer a-test-secret' })).statusCode, 202);
    await settle();
  } finally {
    releaseInput();
    await settle();
    S3Client.prototype.send = send;
    if (admin) await database.pool.query('delete from sessions where digest=$1', [hash(admin.split('=')[1])]);
    await database.pool.query('delete from posts where id=any($1)', [[post, imagePost, old, hidden, broken]]);
    await database.pool.query('delete from accounts where id=$1', [owner]);
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
