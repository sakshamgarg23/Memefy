import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { createRequire } from 'node:module';
import { createPool } from '../packages/database/dist/index.js';
import { r2Storage } from '../apps/api/dist/r2.js';
import { cloudVideoJobs } from '../apps/api/dist/cloud-video.js';

if (!process.env.DATABASE_URL && existsSync('.env')) loadEnvFile();
const apply = process.argv.includes('--apply');
const limit = Number(process.env.MEMEIFY_MEDIA_BACKFILL_LIMIT ?? 12);
if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Set a backfill limit between 1 and 100.');
const pool = createPool({ connectionString: process.env.DATABASE_URL, max: 2, statementTimeoutMs: 6000, onBackgroundError: () => {} });
const sharp = createRequire(new URL('../apps/api/package.json', import.meta.url))('sharp');
try {
  const { rows } = await pool.query(`select id,kind,media,poster from posts where published and hidden_at is null
    and media_width is null order by id`);
  const candidates = rows.filter(post => post.kind === 'image' && /^\/api\/media\/r2\/[a-f0-9-]{36}\.(jpg|png|webp|gif)$/.test(post.media));
  console.log(JSON.stringify({ apply, missingDimensions: rows.length, imagesToOptimize: candidates.length, maxGeneratedFiles: candidates.length * 3, limit }));
  if (!apply) {
    console.log('Dry run. Use --apply to generate additional files and save dimensions. Originals remain available.');
  } else {
    if (candidates.length > limit) throw Error('Backfill exceeds the configured bound.');
    const { rows: [{ pending }] } = await pool.query("select count(*)::int as pending from media_jobs where status in ('queued','processing')");
    if (pending) throw Error('Let existing jobs finish before running a manual backfill.');
    const storage = r2Storage({ accountId: process.env.R2_ACCOUNT_ID, bucket: process.env.R2_BUCKET,
      accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY });
    const jobs = cloudVideoJobs(pool, storage, process.env.MEMEIFY_FFMPEG_PATH ?? 'ffmpeg', (job,error) => {
      console.error('Media job failed', job.post, error instanceof Error ? error.message : 'unknown');
    });
    await jobs.enqueueBackfill();
    await jobs.drain();
    for (const post of rows) {
      const source = post.kind === 'video' ? post.poster : post.media;
      if (!source) continue;
      let bytes;
      if (source.startsWith('/api/media/r2/')) bytes = await storage.readVideo(source.split('/').at(-1));
      else if (source.startsWith('/memes/')) bytes = await readFile(new URL('../site/public' + source, import.meta.url));
      else continue;
      const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
      const rotated = (metadata.orientation ?? 1) >= 5;
      if (metadata.width && metadata.height) {
        await pool.query('update posts set media_width=$2,media_height=$3 where id=$1 and media_width is null',
          [post.id, rotated ? metadata.height : metadata.width, rotated ? metadata.width : metadata.height]);
      }
    }
    console.log((await pool.query(`select kind,count(*)::int as total,count(media_width)::int as dimensions,
      count(*) filter(where jsonb_array_length(media_variants)>0)::int as variants
      from posts where published and hidden_at is null group by kind`)).rows);
  }
} finally { await pool.end(); }
