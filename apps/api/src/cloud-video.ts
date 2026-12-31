import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Pool } from './posts.js';
import { uploadLimit, type r2Storage } from './r2.js';

const run = promisify(execFile);
const sourceName = /^[a-f0-9-]{36}\.(?:mp4|webm)$/;
const leaseMs = 120_000;
const retryMs = 2_000;
const maxAttempts = 2;
const mediaPrefix = '/api/media/r2/';
type Storage = Pick<ReturnType<typeof r2Storage>, 'readVideo' | 'saveRendition' | 'removeRendition'>;
type Job = { post: string; source: string; attempts: number; claim: string };

export function cloudVideoJobs(pool: Pool, storage: Storage, ffmpeg: string | (() => Promise<string>), logFailure: (job: Job, error: unknown) => void) {
  async function claimNext(post: string | null) {
    const now = Date.now();
    const client = await pool.connect();
    try {
      await client.query('begin');
      const { rows: [gate] } = await client.query<{ locked: boolean }>('select pg_try_advisory_xact_lock(726167519420254) as locked');
      if (!gate?.locked) {
        await client.query('rollback');
        return;
      }
      await client.query(`update media_jobs set status='failed',claim=null where storage='r2'
        and status='processing' and available_at<=$1 and attempts>=$2`, [now, maxAttempts]);
      const { rows: [job] } = await client.query<Job>(`with next as (
        select post from media_jobs where storage='r2' and status in ('queued','processing') and available_at<=$1
          and attempts<$2 and ($3::text is null or post=$3)
          and (select count(*) from media_jobs where storage='r2' and status='processing' and available_at>$1)<2
        order by available_at,post limit 1 for update skip locked
      ) update media_jobs j set status='processing',attempts=j.attempts+1,available_at=$4,claim=$5
        from next where j.post=next.post returning j.post,j.source,j.attempts,j.claim`,
      [now, maxAttempts, post, now + leaseMs, randomUUID()]);
      await client.query('commit');
      return job;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally { client.release(); }
  }

  async function process(job: Job) {
    const { post, source, attempts, claim } = job;
    const videoName = claim + '.mp4';
    const posterName = claim + '.jpg';
    let directory: string | undefined;
    let uploading = false;
    // A dropped connection during publication may still have committed the URL switch.
    let publicationStarted = false;
    const removeOutputs = () => Promise.allSettled([storage.removeRendition(videoName), storage.removeRendition(posterName)]);
    try {
      if (!sourceName.test(source)) throw new Error('Invalid cloud video source name.');
      const encoder = typeof ffmpeg === 'string' ? ffmpeg : await ffmpeg();
      directory = await mkdtemp(join(tmpdir(), 'memeify-video-'));
      const input = join(directory, source);
      const video = join(directory, videoName);
      const poster = join(directory, posterName);
      await writeFile(input, await storage.readVideo(source));
      const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-n', '-max_alloc', '67108864',
        '-protocol_whitelist', 'file', '-threads', '1', '-filter_threads', '1'];
      const limits = { maxBuffer: 64 * 1024, windowsHide: true };
      await run(encoder, [...args, '-f', source.endsWith('.webm') ? 'matroska' : 'mov', '-i', input,
        '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
        '-vf', "scale='min(iw,720)':'min(ih,720)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
        '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '26',
        '-maxrate', '1800k', '-bufsize', '3600k', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', video],
      { ...limits, timeout: 70_000 });
      const size = (await stat(video)).size;
      if (!size || size > uploadLimit) throw new Error('Invalid video rendition size.');
      await run(encoder, [...args, '-f', 'mov', '-i', video, '-an', '-frames:v', '1', '-q:v', '4', poster],
        { ...limits, timeout: 10_000 });
      const [videoBytes, posterBytes] = await Promise.all([readFile(video), readFile(poster)]);
      if (!posterBytes.length) throw new Error('Empty video poster.');
      uploading = true;
      const written = await Promise.allSettled([
        storage.saveRendition(videoName, videoBytes, 'video/mp4'), storage.saveRendition(posterName, posterBytes, 'image/jpeg'),
      ]);
      const rejected = written.find(result => result.status === 'rejected');
      if (rejected?.status === 'rejected') throw rejected.reason;
      publicationStarted = true;
      const result = await pool.query(`with completed as (
        update media_jobs j set status='ready',claim=null where j.post=$1 and j.claim=$2 and j.storage='r2' and j.status='processing' returning j.post
      ) update posts p set media=$3,poster=$4,published=true from completed where p.id=completed.post`,
      [post, claim, mediaPrefix + videoName, mediaPrefix + posterName]);
      if (!result.rowCount) await removeOutputs();
      return result.rowCount ? 'published' : 'done';
    } catch (error) {
      if (uploading && !publicationStarted) await removeOutputs();
      logFailure(job, error);
      if (publicationStarted) throw error;
      const retry = attempts < maxAttempts;
      const result = await pool.query(`update media_jobs set status=$3,claim=null,available_at=$4
        where post=$1 and claim=$2 and storage='r2'`, [post, claim, retry ? 'queued' : 'failed', Date.now() + retryMs]);
      return retry && result.rowCount ? 'retry' : 'done';
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function runUpload(post: string) {
    const job = await claimNext(post);
    if (!job) return false;
    const result = await process(job);
    if (result !== 'retry') return result === 'published';
    await sleep(retryMs);
    const retry = await claimNext(post);
    return Boolean(retry && await process(retry) === 'published');
  }

  async function drain() {
    const deadline = Date.now() + 150_000;
    let published = false;
    for (let count = 0; count < 24 && Date.now() < deadline; count++) {
      const job = await claimNext(null);
      if (!job) break;
      const result = await process(job);
      if (result === 'published') published = true;
      if (result === 'retry') await sleep(retryMs);
    }
    return published;
  }

  async function enqueueBackfill() {
    const { rowCount } = await pool.query(`insert into media_jobs (post,owner,source,storage,available_at)
      select p.id,p.author_account,substring(p.media from length($1)+1),'r2',$2 from posts p
      where p.kind='video' and p.published and p.hidden_at is null and p.poster is null
        and p.media ~ '^/api/media/r2/[a-f0-9-]{36}\\.(mp4|webm)$'
      on conflict(post) do nothing`, [mediaPrefix, Date.now()]);
    return rowCount ?? 0;
  }

  return { runUpload, drain, enqueueBackfill };
}
