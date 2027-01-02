import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import sharp from 'sharp';
import { S3Client } from '@aws-sdk/client-s3';
import { openPlatformDatabase } from '@memeify/database';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';

test('admin operations are private and failed cloud jobs can only be retried once', async context => {
  const database = openPlatformDatabase({ connectionString: process.env.DATABASE_URL, max: 5,
    statementTimeoutMs: 5000, onBackgroundError: assert.fail });
  const app = buildApi({ database });
  const cloud = randomUUID();
  const local = randomUUID();
  const password = randomUUID();
  const background = [];
  const original = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#fff' } }).jpeg().toBuffer();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const originalSend = S3Client.prototype.send;
  S3Client.prototype.send = async command => {
    if (command.constructor.name === 'GetObjectCommand') return { ContentLength: original.length,
      Body: { async transformToByteArray() { await gate; return original; } } };
    return {};
  };
  context.after(async () => {
    release();
    await Promise.allSettled(background);
    S3Client.prototype.send = originalSend;
    await database.pool.query('delete from posts where id=any($1::varchar[])', [[cloud,local]]);
    await app.close();
  });
  await app.register(async scope => communityRoutes(scope, {
    pool: database.pool, dataDir: tmpdir(), secure: false, processMedia: false, adminPassword: password,
    listCategories: database.listCategories,
    r2: { accountId:'test',bucket:'test',accessKeyId:'test',secretAccessKey:'test' },
    backgroundVideo: { ffmpeg: 'unused-image-test', defer: promise => background.push(promise) },
  }));
  assert.equal((await app.inject('/api/admin/stats')).statusCode, 401);
  assert.equal((await app.inject({ method:'POST',url:'/api/admin/media/'+cloud+'/retry',payload:{},
    headers:{'x-memeify-request':'1'} })).statusCode,401);
  const signedIn = await app.inject({method:'POST',url:'/api/admin/login',payload:{password},headers:{'x-memeify-request':'1'}});
  assert.equal(signedIn.statusCode,200);
  const headers = {'x-memeify-request':'1',cookie:signedIn.cookies.map(cookie=>cookie.name+'='+cookie.value).join('; ')};
  for(const [id,storage] of [[cloud,'r2'],[local,'local']]) {
    await database.pool.query(`insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at)
      values($1,'Admin media fixture','animals','test','','image',$2,'','',$3)`,[id,'/api/media/r2/'+id+'.jpg',Date.now()]);
    await database.pool.query(`insert into media_jobs(post,source,storage,status,attempts,available_at)
      values($1,$2,$3,'failed',2,$4)`,[id,id+'.jpg',storage,Date.now()]);
  }
  const stats = await app.inject({url:'/api/admin/stats',headers});
  assert.equal(stats.statusCode,200);
  assert.equal(stats.headers['cache-control'],'no-store');
  assert.ok(stats.json().content.published >= 2);
  assert.ok(stats.json().media.failed >= 2);
  assert.ok(stats.json().media.jobs.some(job=>job.post===cloud&&job.attempts===2));
  assert.ok(stats.json().media.jobs.every(job=>!('source' in job)));
  const retry = id => app.inject({method:'POST',url:'/api/admin/media/'+id+'/retry',payload:{},headers});
  assert.equal((await retry(local)).statusCode,409);
  assert.equal((await retry(cloud)).statusCode,200);
  assert.equal((await retry(cloud)).statusCode,409);
  release();
  await Promise.all(background);
  const {rows:[job]} = await database.pool.query('select status,attempts from media_jobs where post=$1',[cloud]);
  assert.equal(job.status,'ready');
  assert.equal(job.attempts,1);
});
