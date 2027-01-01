import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createPool, databaseUrlSchema } from '@memeify/database';
import sharp from 'sharp';

const run = promisify(execFile);
const url = databaseUrlSchema.parse(process.env.DATABASE_URL);
const dataDir = process.env.MEMEIFY_DATA_DIR ?? fileURLToPath(new URL('../../../.memeify-data/', import.meta.url));
const uploads = join(dataDir, 'uploads');
const ffmpeg = process.env.MEMEIFY_FFMPEG_PATH ?? 'ffmpeg';
await run(ffmpeg, ['-version'], { timeout: 10_000, windowsHide: true });
await mkdir(uploads, { recursive: true });
const pool = createPool({ connectionString: url, max: 2, statementTimeoutMs: 5000,
  onBackgroundError: () => console.error('Media worker PostgreSQL connection failed.') });

let stopping = false;
process.once('SIGINT', () => { stopping = true; });
process.once('SIGTERM', () => { stopping = true; });

async function processJob(job: { post: string; source: string; attempts: number }, claim: string) {
  const extension = extname(job.source);
  const source = join(uploads, job.source);
  const output = `${claim}${extension === '.gif' ? '.gif' : ['.mp4', '.webm'].includes(extension) ? '.mp4' : '.webp'}`;
  const poster = output.endsWith('.mp4') ? `${claim}.jpg` : null;
  const generated = poster ? [output, poster] : [output];
  const options = ['-nostdin', '-hide_banner', '-v', 'error', '-n', '-protocol_whitelist', 'file,pipe', '-threads', '1', '-filter_threads', '1'];
  try {
    if (!/^[a-f0-9-]{36}\.(jpg|png|gif|webp|mp4|webm)$/.test(job.source)) throw new Error('Invalid source name.');
    const args = poster
      ? ['-f', extension === '.webm' ? 'matroska' : 'mov', '-i', source, '-t', '60', '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', 'scale=720:720:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1',
        '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '26',
        '-maxrate', '2200k', '-bufsize', '4400k', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', join(uploads, output)]
      : extension === '.gif' ? ['-f', 'gif', '-i', source, '-t', '15', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease,fps=15', join(uploads, output)]
      : ['-f', 'image2', '-pattern_type', 'none', '-i', source, '-frames:v', '1', '-vf', 'scale=960:960:force_original_aspect_ratio=decrease',
        '-c:v', 'libwebp', '-q:v', '78', join(uploads, output)];
    const limits = { timeout: 70_000, maxBuffer: 128 * 1024, windowsHide: true };
    await run(ffmpeg, [...options, ...args], limits);
    if (poster) await run(ffmpeg, [...options, '-i', join(uploads, output), '-frames:v', '1', '-q:v', '4', join(uploads, poster)], { ...limits, timeout: 15_000 });
    for (const file of generated) if (!(await stat(join(uploads, file))).size) throw new Error('Empty rendition.');
    const dimensions = await sharp(join(uploads, poster ?? output)).metadata();
    const result = await pool.query(`with completed as (
      update media_jobs set status='ready',claim=null where post=$1 and claim=$2 returning post
    ) update posts set media=$3,poster=$4,published=true,media_width=$5,media_height=$6 from completed where id=completed.post`,
    [job.post, claim, `/media/${output}`, poster ? `/media/${poster}` : null, dimensions.width, dimensions.pageHeight ?? dimensions.height]);
    if (!result.rowCount) {
      await Promise.all(generated.map((file) => rm(join(uploads, file), { force: true })));
    } else {
      await rm(source, { force: true }).catch(() => {});
    }
  } catch {
    await Promise.allSettled(generated.map((file) => rm(join(uploads, file), { force: true })));
    const failed = job.attempts >= 2;
    const updated = await pool.query("update media_jobs set status=$3,claim=null,available_at=$4 where post=$1 and claim=$2",
      [job.post, claim, failed ? 'failed' : 'queued', Date.now() + 15_000]);
    if (failed && updated.rowCount && /^[a-f0-9-]{36}\.(jpg|png|gif|webp|mp4|webm)$/.test(job.source)) {
      await rm(source, { force: true }).catch(() => {});
    }
    console.error(JSON.stringify({ event: 'media_processing_failed', post: job.post, attempt: job.attempts, terminal: failed }));
  }
}

try {
  while (!stopping) {
    try {
      const claim = randomUUID();
      const now = Date.now();
      const { rows: [job] } = await pool.query<{ post: string; source: string; attempts: number }>(`
        with next as (select post from media_jobs where storage='local' and status in ('queued','processing') and available_at <= $1
          order by available_at,post for update skip locked limit 1)
        update media_jobs j set status='processing',attempts=attempts+1,available_at=$2,claim=$3
        from next where j.post=next.post returning j.post,j.source,j.attempts`, [now, now + 120_000, claim]);
      if (job) await processJob(job, claim);
      else await sleep(900);
    } catch {
      console.error('Media worker could not read or update its queue.');
      await sleep(3000);
    }
  }
} finally { await pool.end(); }
