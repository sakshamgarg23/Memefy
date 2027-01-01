import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { openPlatformDatabase } from '@memeify/database';
import { cloudVideoJobs } from '../dist/cloud-video.js';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';

test('background image jobs publish responsive files, and hidden variants stop resolving', async context => {
  const database = openPlatformDatabase({ connectionString: process.env.DATABASE_URL, max: 2,
    statementTimeoutMs: 2500, onBackgroundError: assert.fail });
  const id = randomUUID();
  const source = id + '.png';
  const generated = new Map();
  const bytes = await sharp({create:{width:1600,height:1000,channels:3,background:'#fff'}}).png().toBuffer();
  const app = buildApi({ database });
  context.after(async () => {
    await database.pool.query('delete from posts where id=$1', [id]);
    await app.close();
  });
  await database.pool.query(`insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at)
    values($1,'Responsive media test','animals','test','','image',$2,'','',$3)`, [id, '/api/media/r2/' + source, Date.now()]);
  await database.pool.query("insert into media_jobs(post,source,storage,available_at) values ($1,$2,'r2',$3)", [id, source, Date.now()]);
  let fail = true;
  const jobs = cloudVideoJobs(database.pool, {
    readVideo: async () => bytes,
    saveRendition: async (name, data) => {
      if (fail && generated.size === 1) {fail = false; throw Error('Test partial write');}
      generated.set(name, data);
    },
    removeRendition: async name => {generated.delete(name);},
  }, async () => { throw Error('Image jobs must not invoke FFmpeg'); }, () => {});
  assert.equal(await jobs.runUpload(id), true);
  const { rows: [post] } = await database.pool.query('select media,media_width,media_height,media_variants from posts where id=$1', [id]);
  assert.equal(post.media, '/api/media/r2/' + source);
  assert.deepEqual([post.media_width, post.media_height], [1600,1000]);
  assert.deepEqual(post.media_variants.map(image => image.width), [480,800,1200]);
  assert.equal(generated.size, 3, 'failed attempt must leave no orphan outputs');
  await app.register(async scope => communityRoutes(scope, { pool: database.pool,
    dataDir: '.', secure: true, processMedia: false, listCategories: async()=>[],
    r2: {accountId:'test',bucket:'test',accessKeyId:'test',secretAccessKey:'test'} }));
  const variant = post.media_variants[0].src;
  assert.equal((await app.inject(variant)).statusCode, 302);
  await database.pool.query('update posts set hidden_at=$2 where id=$1', [id,Date.now()]);
  assert.equal((await app.inject(variant)).statusCode, 404);
});
