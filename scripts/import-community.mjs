import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPool, databaseUrlSchema } from '../packages/database/dist/index.js';

const source = resolve(process.argv[2] ?? '.memeify-data');
const target = resolve(process.env.MEMEIFY_DATA_DIR ?? '.memeify-data');
const config = databaseUrlSchema.safeParse(process.env.DATABASE_URL);
if (!config.success) throw new Error('Set DATABASE_URL to the migrated PostgreSQL database.');
const legacy = new DatabaseSync(join(source, 'community.sqlite'), { readOnly: true });
const pool = createPool({ connectionString: config.data, max: 1, statementTimeoutMs: 60_000,
  onBackgroundError: () => console.error('The PostgreSQL import connection failed.') });
const hash = (buffer) => createHash('sha256').update(buffer).digest('hex');

try {
  legacy.exec('begin');
  const posts = legacy.prepare('select * from posts').all();
  const comments = legacy.prepare('select * from comments order by rowid').all();
  const votes = legacy.prepare('select * from votes').all();
  legacy.exec('commit');
  await mkdir(join(target, 'uploads'), { recursive: true });
  for (const post of posts) {
    if (!post.media.startsWith('/media/')) continue;
    const filename = post.media.slice('/media/'.length);
    if (!/^[a-f0-9-]{36}\.(jpg|png|gif|webp|mp4|webm)$/.test(filename)) throw new Error(`Invalid media reference for ${post.id}.`);
    const original = join(source, 'uploads', filename);
    const attributes = await stat(original);
    if (!attributes.isFile() || !attributes.size) throw new Error(`Missing media for ${post.id}.`);
    if (source === target) continue;
    const destination = join(target, 'uploads', filename);
    try { await copyFile(original, destination, constants.COPYFILE_EXCL); }
    catch (error) {
      if (error.code !== 'EEXIST' || hash(await readFile(original)) !== hash(await readFile(destination))) throw error;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(726167519420254)');
    for (const post of posts) {
      await client.query(`insert into posts(id,title,community,author,body,kind,media,poster,alt,tags,created_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(id) do nothing`,
      [post.id, post.title, post.community, post.author, post.body, post.kind, post.media, post.poster, post.alt, post.tags, post.createdAt]);
    }
    for (const vote of votes) {
      await client.query('insert into votes values($1,$2,$3) on conflict do nothing', [vote.post, vote.visitor, vote.value]);
    }
    for (const comment of comments) {
      await client.query('insert into comments(id,post,author,body,created_at,gif_slug,parent_id) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing',
        [comment.id, comment.post, comment.author, comment.body, comment.createdAt, comment.gifSlug ?? null, comment.parentId ?? null]);
    }
    // Run during cutover before opening the destination to new writes.
    await client.query(`update posts p set score=coalesce((select sum(v.value) from votes v where v.post=p.id),0),
      comment_count=(select count(*) from comments c where c.post=p.id) where p.id=any($1)`, [posts.map((post) => post.id)]);
    await client.query('commit');
    console.log(`Compared or imported ${posts.length} posts, ${votes.length} votes and ${comments.length} comments.`);
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
} finally {
  legacy.close();
  await pool.end();
}
