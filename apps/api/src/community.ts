import { randomUUID, timingSafeEqual } from 'node:crypto';
import { cloudVideoJobs } from './cloud-video.js';
import { leaderboard } from './leaderboard.js';
import { checkCommunityPosting, registerCommunities, writeInCommunity } from './communities.js';
import { communityAvatars } from './community-avatars.js';
import type { Mailer } from './mailbox.js';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contentTypes, detectMedia, sendFile } from '../../../site/server/media.mjs';
import { findReactionGif } from '../../../site/shared/media-catalog.mjs';
import { digest, HttpError, identity, parse, uuid } from './identity.js';
import type { managedAuth } from './neon-auth.js';
import { feedFields, moderationFields, moderationFilters, pageSize, postFields, postId, posts, type Pool } from './posts.js';
import { homeFeed, homeInput, impressionInput } from './home-feed.js';
import { r2Storage, uploadExtensions, uploadLimit, uploadTypes } from './r2.js';

const crawler = /bot\b|crawler|spider|headless|lighthouse|^curl\/|^wget\/|^undici/i;
const unconfirmed = 'Page load without a browser check-in';
const uploadName = /^[a-f0-9-]{36}\.(?:jpg|png|gif|webp|mp4|webm)$/;
const params = z.object({ id: postId });

interface Options {
  pool: Pool;
  mailer?: Mailer;
  managed?: ReturnType<typeof managedAuth>;
  dataDir: string;
  secure: boolean;
  processMedia: boolean;
  uploadsAvailable?: boolean;
  r2?: Parameters<typeof r2Storage>[0];
  backgroundVideo?: { ffmpeg: string | (() => Promise<string>); defer: (work: Promise<unknown>) => void; cronSecret?: string };
  adminPassword?: string;
  klipyAppKey?: string | (() => string | null);
  listCategories: () => Promise<{ id: string; name: string; description: string; avatar?: string | null }[]>;
}

export function communityRoutes(app: FastifyInstance, options: Options) {
  const { pool, secure } = options;
  const auth = identity(pool, secure, options.adminPassword, options.mailer, options.managed);
  const store = posts(pool);
  const home = homeFeed(pool);
  const r2 = options.r2 && r2Storage(options.r2);
  const backgroundVideo = options.backgroundVideo;
  const videos = r2 && backgroundVideo && cloudVideoJobs(pool, r2, backgroundVideo.ffmpeg, (job, error) => {
    app.log.warn({ post: job.post, attempt: job.attempts, failure: (error as { code?: string })?.code }, 'Video processing attempt failed');
  });
  const uploads = join(options.dataDir, 'uploads');
  const gifAppKey = () => typeof options.klipyAppKey === 'function' ? options.klipyAppKey() : options.klipyAppKey;
  let uploading = 0;
  let lastPrune = 0;
  type Feed = z.infer<typeof feedFields>;
  const loadFeed = async (input: Feed, viewer: string | null) => {
    const [communities, page, clips] = await Promise.all([
      options.listCategories(), store.feed(input, viewer), input.cursor ? [] : store.clips(viewer),
    ]);
    return { communities, ...page, clips };
  };
  const publicFeed = new Map<string, { expiresAt: number; page: ReturnType<typeof loadFeed> }>();

  function scheduleVideo(work: Promise<boolean>) {
    backgroundVideo?.defer(work.then(published => {
      if (published) publicFeed.clear();
    }, () => app.log.error('Video processing could not update its queue')));
  }

  async function writeGuard(request: FastifyRequest) {
    const { headers } = request;
    if (headers['x-memeify-request'] !== '1' || (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin')
      || (headers.origin && headers.origin !== `${secure ? 'https' : 'http'}://${headers.host}`)) {
      throw new HttpError(403, 'Open Moxio to make this request.');
    }
  }

  app.addHook('onRequest', async (request) => {
    if (['POST', 'PUT', 'DELETE'].includes(request.method)) await writeGuard(request);
  });

  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, async (request: FastifyRequest, body: Buffer) => {
    try {
      return await new Response(new Uint8Array(body), {
        headers: { 'Content-Type': request.headers['content-type'] ?? '' },
      }).formData();
    } catch { throw new HttpError(400, 'Could not read the upload.'); }
  });

  app.get('/api/account', async (request) => ({
    account: await auth.session(request),
    ...(options.managed ? { authenticationProvider: 'neon' } : {}),
  }));
  app.get('/api/klipy/config', async () => ({ appKey: gifAppKey() || null }));
  app.get('/api/uploads/config', async () => ({
    mode: r2 ? 'r2' : options.uploadsAvailable === false ? 'disabled' : 'local',
  }));
  if (options.managed) {
    const { proxy } = options.managed;
    app.route({
      method: ['GET', 'POST'],
      url: '/api/neon-auth/*',
      bodyLimit: 8192,
      handler: async (request, reply) => {
        await writeGuard(request);
        if (request.method === 'POST') await auth.limit(reply, 'neon:ip:' + digest(request.ip), 30, 600_000);
        return proxy(request, reply, (key, lifetime) => auth.pace(reply, key, lifetime, 1), auth.syncGoogle);
      },
    });
    app.post('/api/account/neon/sync', auth.syncManaged);
    app.post('/api/account/google/logout', async (request, reply) => {
      const signedOut = await auth.logoutGoogle(request, reply);
      return { account: null, signedOut };
    });
  } else {
    app.post('/api/account/mailbox/code', auth.requestCode);
    app.post('/api/account/mailbox/verify', auth.verifyExisting);
    app.post('/api/account/register', (request, reply) => auth.authenticate(request, reply, true));
    app.post('/api/account/login', (request, reply) => auth.authenticate(request, reply, false));
    app.post('/api/account/logout', async (request, reply) => {
      await auth.logout(request, reply);
      return { account: null };
    });
  }
  let guestBoard: { expires: number; data: ReturnType<typeof leaderboard> } | undefined;
  registerCommunities(app, pool, auth, communityAvatars(options.dataDir, r2, options.uploadsAvailable !== false),
    () => { publicFeed.clear(); guestBoard = undefined; });
  app.get('/api/leaderboard', async (request, reply) => {
    const viewer = await auth.session(request);
    if (viewer?.id) {
      await auth.limit(reply, 'board:read:' + viewer.id, 40, 60000);
      return leaderboard(pool, viewer.id);
    }
    if (guestBoard && guestBoard.expires > Date.now()) return guestBoard.data;
    const data = leaderboard(pool, null);
    guestBoard = { expires: Date.now() + 2000, data };
    try { return await data; }
    catch (error) { if (guestBoard?.data === data) guestBoard = undefined; throw error; }
  });
  app.get('/api/account/username', async (request, reply) => {
    const account = await auth.requireAccount(request);
    await auth.limit(reply, `username-check:${account.id}`, 40, 60_000);
    const { handle } = parse(z.object({ handle: z.string().trim().max(100) }), request.query);
    return auth.availability(account.id, handle);
  });
  app.put('/api/account/username', async (request, reply) => {
    const account = await auth.requireAccount(request);
    await auth.limit(reply, `username-change:${account.id}`, 5, 3600_000);
    const { handle } = parse(z.object({ handle: z.string().trim().max(100) }), request.body);
    const result = await auth.rename(account.id, handle);
    publicFeed.clear();
    return result;
  });

  app.get('/api/profiles/:id', async (request) => {
    const { id } = parse(z.object({ id: uuid }), request.params);
    const [viewer, { rows: [record] }] = await Promise.all([
      auth.session(request),
      pool.query<{ id: string; handle: string; avatarId: string; board_unlocked: boolean }>(
        'select id,handle,avatar_id::text as "avatarId",board_unlocked from accounts where id=$1', [id]),
    ]);
    if (!record) throw new HttpError(404, 'This profile is unavailable.');
    const { board_unlocked, ...profile } = record;
    const owner = viewer?.id === id;
    const [recentPosts, recentComments, totals, removals, uploads] = await Promise.all([
      pool.query(`select id,title,kind,(case when kind='image' then media else poster end) as preview,alt,score,
        created_at::float8 as "createdAt" from posts where author_account=$1 and published and hidden_at is null
        order by created_at desc,id desc limit 24`, [id]),
      pool.query(`select c.id,c.post,p.title,c.body,c.gif_slug is not null as "hasGif",c.created_at::float8 as "createdAt"
        from comments c join posts p on p.id=c.post and p.published and p.hidden_at is null where c.author_account=$1 and c.removed_scope is null
        order by c.created_at desc,c.id desc limit 24`, [id]),
      pool.query<{ posts: number; moxies: number; comments: number; weeklyRank: number | null }>(`
        select count(*)::int as posts,coalesce(sum(score),0)::int as moxies,
        (select count(*)::int from comments c join posts p on p.id=c.post and p.published and p.hidden_at is null
          where c.author_account=$1 and c.removed_scope is null) as comments,
        case when $2::boolean then (
          select r.rank from (select date_trunc('week',now() at time zone 'Asia/Kolkata') as start) week
          cross join lateral board_ranks(week.start at time zone 'Asia/Kolkata',
            (week.start+interval '1 week') at time zone 'Asia/Kolkata') r where r.id=$1
        ) end as "weeklyRank"
        from posts where author_account=$1 and published and hidden_at is null`, [id, owner && board_unlocked]),
      owner ? pool.query<{ id: string; title: string }>(
        'select id,title from posts where author_account=$1 and hidden_at is not null ' +
        'and community_removal_reason is not null order by hidden_at desc limit 24', [id]) : undefined,
      owner && videos ? pool.query<{ id: string; title: string; status: string; available_at: string }>(`
        select p.id,p.title,j.status,j.available_at from posts p join media_jobs j on j.post=p.id
        where j.owner=$1 and j.storage='r2' and not p.published and p.hidden_at is null and j.status<>'ready'
        order by p.created_at desc,p.id desc limit 12`, [id]) : undefined,
    ]);
    const { weeklyRank, ...stats } = totals.rows[0]!;
    const pending = uploads?.rows.find(job => job.status !== 'failed' && Number(job.available_at) <= Date.now());
    if (videos && pending) scheduleVideo(videos.runUpload(pending.id));
    return { ...profile, posts: recentPosts.rows, comments: recentComments.rows, stats,
      ...(owner ? { weeklyRank, communityRemovals: removals?.rows ?? [],
        videoUploads: uploads?.rows.map(({ id, title, status }) => ({ id, title, status })) } : {}) };
  });

  app.post('/api/home', { bodyLimit: 1_250_000 }, async (request, reply) => {
    const started = performance.now();
    const { guestViews = [] } = parse(homeInput, request.body);
    const account = await auth.session(request);
    const viewer = account?.id ?? null;
    const id = viewer ?? auth.visitor(request, reply);
    const [communities, ids, clips] = await Promise.all([
      options.listCategories(), home.rank((viewer ? 'account:' : 'guest:') + id, viewer, viewer ? [] : guestViews), store.clips(viewer),
    ]);
    const page = await store.byIds(ids.slice(0, pageSize), viewer);
    reply.header('Server-Timing', `home;dur=${(performance.now() - started).toFixed(1)}`);
    return { communities, clips, posts: page, remainingIds: ids.slice(pageSize) };
  });

  app.post('/api/home/page', { bodyLimit: 4_096 }, async (request, reply) => {
    const started = performance.now();
    const { ids } = parse(z.object({ ids: z.array(postId).min(1).max(pageSize) }), request.body);
    const account = await auth.session(request);
    const page = await store.byIds([...new Set(ids)], account?.id ?? null);
    reply.header('Server-Timing', `page;dur=${(performance.now() - started).toFixed(1)}`);
    return { posts: page };
  });

  app.post('/api/home/visibility', { bodyLimit: 32_768 }, async request => {
    const { ids } = parse(z.object({ ids: z.array(postId).max(240) }), request.body);
    const { rows } = await pool.query<{ id: string }>(
      'select id from posts where id=any($1::varchar[]) and published and hidden_at is null', [ids]);
    return { ids: rows.map(row => row.id) };
  });

  app.post('/api/home/impressions', { bodyLimit: 1_250_000 }, async (request, reply) => {
    const account = await auth.requireAccount(request);
    const { accountId, views } = parse(impressionInput, request.body);
    if (account.id !== accountId) throw new HttpError(403, 'The signed-in account has changed.');
    await auth.limit(reply, `home-impressions:${account.id}`, 24, 60_000);
    await home.record(account.id, views);
    return { recorded: true };
  });

  app.get('/api/posts', async (request) => {
    const account = await auth.session(request);
    const input = parse(feedFields, request.query);
    if ((input.saved || input.joined) && !account?.id) return { communities: await options.listCategories(), posts: [], nextCursor: null, totalPosts: 0, clips: [] };
    if (account || input.q || input.cursor) return loadFeed(input, account?.id ?? null);
    const key = JSON.stringify(input);
    const cached = publicFeed.get(key);
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.page;
    const page = loadFeed(input, null);
    if (publicFeed.size >= 48) publicFeed.delete(publicFeed.keys().next().value!);
    publicFeed.set(key, { expiresAt: now + 10_000, page });
    try { return await page; }
    catch (error) {
      if (publicFeed.get(key)?.page === page) publicFeed.delete(key);
      throw error;
    }
  });

  app.get('/api/posts/:id', async (request) => {
    const account = await auth.session(request);
    const [post, communities] = await Promise.all([
      store.find(parse(params, request.params).id, account?.id ?? null), options.listCategories(),
    ]);
    return { ...post, communities };
  });

  app.put('/api/posts/:id/vote', async (request, reply) => {
    const account = await auth.requireVerified(request);
    await auth.limit(reply, `vote:${account.id}`, 90, 60_000);
    const { value } = parse(z.object({ value: z.union([z.literal(-1), z.literal(0), z.literal(1)]) }), request.body);
    const post = await store.engage(parse(params, request.params).id, account.id, { vote: value });
    publicFeed.clear();
    return post;
  });

  app.put('/api/posts/:id/bookmark', async (request, reply) => {
    const user = await auth.requireVerified(request);
    await auth.limit(reply, `bookmark:${user.id}`, 90, 60_000);
    const { id } = parse(params, request.params);
    const { saved } = parse(z.object({ saved: z.boolean() }), request.body);
    return store.engage(id, user.id, { saved });
  });

  app.get('/api/posts/:id/comments', async (request) => {
    const { id } = parse(params, request.params);
    const viewer = await auth.session(request);
    await store.find(id, viewer?.id ?? null);
    const before = parse(z.object({ before: z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER) }), request.query).before;
    const { rows } = await pool.query(`select c.id,c.removed_scope is not null as removed,
      case when c.removed_scope is null then coalesce(a.handle,c.author) else 'Removed comment' end as author,
      case when c.removed_scope is null then c.author_account end as "authorId",
      case when c.removed_scope is null then a.avatar_id::text end as "authorAvatarId",
      case when c.removed_scope is null then c.body else '' end as body,
      case when c.removed_scope is null then c.gif_slug end as "gifSlug",c.parent_id as "parentId",
      case when p.removed_scope is null then coalesce(pa.handle,p.author) end as "parentAuthor",c.created_at::float8 as "createdAt",
      case when c.removed_scope is null then (select count(*)::int from comment_likes l where l.comment=c.id) else 0 end as likes,
      c.removed_scope is null and exists(select 1 from comment_likes l where l.comment=c.id and l.account=$3) as liked
      from comments c left join accounts a on a.id=c.author_account left join comments p on p.id=c.parent_id
      left join accounts pa on pa.id=p.author_account where c.post=$1 and c.created_at<$2 order by c.created_at desc,c.id desc limit 100`,
    [id, before, viewer?.id ?? null]);
    return rows.reverse();
  });

  app.post('/api/posts/:id/comments', async (request, reply) => {
    const account = await auth.requireAccount(request);
    await auth.limit(reply, `comment:${account.id}`, 15, 60_000);
    const { body, gifSlug, parentId } = parse(z.object({
      body: z.string().trim().max(700).default(''),
      gifSlug: z.string().regex(/^[a-z0-9_-]{1,180}$/i).optional(),
      parentId: uuid.optional(),
    }).refine((comment) => Boolean(comment.body || comment.gifSlug)), request.body);
    if (gifSlug?.toLowerCase().startsWith('memeify-') && !findReactionGif(gifSlug)) throw new HttpError(400, 'Choose a GIF from the picker.');
    if (gifSlug && !findReactionGif(gifSlug) && !gifAppKey()) throw new HttpError(503, 'This GIF source is unavailable.');
    const { id } = parse(params, request.params);
    const { rows: [post] } = await pool.query<{ community: string }>(
      'select community from posts where id=$1 and published and hidden_at is null', [id]);
    if (!post) throw new HttpError(404, 'This post is unavailable.');
    const comment = await writeInCommunity(pool, post.community, account.id,
      client => store.comment(id, account.id, account.handle, body, gifSlug ?? null, parentId ?? null, client));
    publicFeed.clear();
    return comment;
  });

  app.put('/api/posts/:id/comments/:commentId/like', async (request, reply) => {
    const account = await auth.requireAccount(request);
    await auth.limit(reply, `comment-like:${account.id}`, 90, 60_000);
    const { id, commentId } = parse(z.object({ id: postId, commentId: uuid }), request.params);
    const { liked } = parse(z.object({ liked: z.boolean() }), request.body);
    const visibleComment = `select c.id from comments c join posts p on p.id=c.post
      where c.id=$1 and c.post=$3 and c.removed_scope is null and p.published and p.hidden_at is null`;
    if (liked) await pool.query(`insert into comment_likes(comment,account) select target.id,$2 from (${visibleComment}) target
      on conflict do nothing`, [commentId, account.id, id]);
    else await pool.query(`delete from comment_likes where comment in (${visibleComment}) and account=$2`, [commentId, account.id, id]);
    const { rows: [result] } = await pool.query(`select
      (select count(*)::int from comment_likes where comment=target.id) as likes,
      exists(select 1 from comment_likes where comment=target.id and account=$2) as liked from (${visibleComment}) target`,
    [commentId, account.id, id]);
    if (!result) throw new HttpError(404, 'This comment is unavailable.');
    return result;
  });

  app.post('/api/posts/:id/report', async (request, reply) => {
    const account = await auth.requireAccount(request);
    await auth.limit(reply, `report:${account.id}`, 8, 600_000);
    const { id } = parse(params, request.params);
    const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), request.body);
    const { rows: [result] } = await pool.query<{ available: boolean; submitted: boolean }>(`
      with visible as (
        select id from posts where id=$1 and published and hidden_at is null for share
      ), submitted as (
        insert into reports(post,account,reason,created_at)
        select id,$2,$3,$4 from visible
        on conflict (post,account) do nothing
        returning post
      )
      select exists(select 1 from visible) as available, exists(select 1 from submitted) as submitted`,
    [id, account.id, reason, Date.now()]);
    if (!result?.available) throw new HttpError(404, 'This post is unavailable.');
    return { ok: true, alreadyReported: !result.submitted };
  });

  app.get('/api/uploads/:id', async (request, reply) => {
    const account = await auth.session(request);
    const admin = await auth.session(request, true);
    const { id } = parse(params, request.params);
    const { rows: [job] } = await pool.query<{ status: string; storage: string; available_at: string }>(
      'select status,storage,available_at from media_jobs where post=$1 and (owner=$2 or (owner is null and $3))',
      [id, account?.id ?? null, Boolean(admin)]);
    if (!job) throw new HttpError(404, 'Upload not found.');
    if (videos && job.storage === 'r2' && (job.status === 'queued' || job.status === 'processing') && Number(job.available_at) <= Date.now()) {
      scheduleVideo(videos.runUpload(id));
    }
    const post = job.status === 'ready' ? await store.find(id, account?.id ?? auth.visitor(request, reply)) : undefined;
    return { status: job.status, post };
  });

  if (videos) {
    app.post('/api/admin/videos/backfill', async (request, reply) => {
      await auth.requireAdmin(request);
      await auth.limit(reply, 'operator-video-backfill', 12, 60_000);
      const queued = await videos.enqueueBackfill();
      scheduleVideo(videos.drain());
      return reply.code(202).send({ queued });
    });

    app.get('/api/internal/video-recovery', async (request, reply) => {
      const secret = backgroundVideo?.cronSecret;
      const header = request.headers.authorization;
      if (!secret || !header || !timingSafeEqual(Buffer.from(digest(header), 'hex'), Buffer.from(digest(`Bearer ${secret}`), 'hex'))) {
        throw new HttpError(401, 'Unauthorized.');
      }
      backgroundVideo?.defer(auth.pruneLimits().catch(() => app.log.error('Expired request limits could not be pruned')));
      scheduleVideo(videos.drain());
      return reply.code(202).send({ ok: true });
    });
  }

  async function uploadAuthor(request: FastifyRequest, asAdmin: boolean) {
    if (asAdmin) {
      await auth.requireAdmin(request);
      return { id: null, handle: 'Moxio', key: 'operator' };
    }
    const account = await auth.requireVerified(request, 'Verify your email to publish a post.');
    return { id: account.id, handle: account.handle, key: account.id };
  }

  async function limitMediaUploads(request: FastifyRequest, reply: FastifyReply, authorKey: string) {
    await auth.pace(reply, 'upload:ip:' + digest(request.ip), 90_000, 10);
    await auth.pace(reply, 'upload:' + authorKey, 450_000, 3);
  }

  app.post('/api/posts/text', { bodyLimit: 8_192 }, async (request, reply) => {
    const { id, title, community, body, asAdmin } = parse(postFields.pick({ title: true, community: true })
      .extend({ id: uuid, body: postFields.shape.body.default(''), asAdmin: z.boolean().default(false) }), request.body);
    const author = await uploadAuthor(request, asAdmin);
    const replay = async () => (await pool.query(
      "select 1 from posts where id=$1 and author_account is not distinct from $2 and kind='text' and published and hidden_at is null",
      [id, author.id])).rowCount;
    if (await replay()) return store.find(id, author.id);
    await auth.pace(reply, 'publish:text:ip:' + digest(request.ip), 60_000, 12);
    await auth.pace(reply, 'publish:text:' + author.key, 300_000, 3);
    const inserted = await writeInCommunity(pool, community, author.id, client => client.query(`
      insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at,published,author_account)
      values($1,$2,$3,$4,$5,'text','','','',$6,true,$7) on conflict(id) do nothing returning id`,
      [id, title, community, author.handle, body, Date.now(), author.id]));
    if (!inserted.rowCount && !await replay()) throw new HttpError(409, 'This post could not be published.');
    publicFeed.clear();
    return reply.code(inserted.rowCount ? 201 : 200).send(await store.find(id, author.id));
  });

  if (r2) {
    const cloudFile = z.object({ type: z.enum(uploadTypes), asAdmin: z.boolean().default(false) });

    app.post('/api/uploads/r2/start', async (request, reply) => {
      const { type, size, asAdmin, community } = parse(cloudFile.extend({
        size: z.number().int().min(13), community: postId.optional(),
      }), request.body);
      if (size > uploadLimit) throw new HttpError(413, 'Choose a file up to 25 MB.');
      const author = await uploadAuthor(request, asAdmin);
      await limitMediaUploads(request, reply, author.key);
      if (community) await checkCommunityPosting(pool, community, author.id);
      const id = randomUUID();
      return { id, ...await r2.upload(author.key, `${id}.${uploadExtensions[type]}`, type, size) };
    });

    app.post('/api/uploads/r2/:id/finish', async (request, reply) => {
      const { id } = parse(z.object({ id: uuid }), request.params);
      const { type, asAdmin, title, community, body, alt } = parse(postFields.extend(cloudFile.shape), request.body);
      const author = await uploadAuthor(request, asAdmin);
      const name = `${id}.${uploadExtensions[type]}`;
      const media = '/api/media/r2/' + name;
      await auth.pace(reply, 'upload:finish:' + author.key, 25_000, 6);
      const existing = async () => (await pool.query<{ published: boolean }>(
        `select p.published from posts p left join media_jobs j on j.post=p.id and j.storage='r2' and j.source=$4
          where p.id=$1 and p.author_account is not distinct from $2 and (p.media=$3 or j.post is not null)`,
        [id, author.id, media, name])).rows[0];
      async function respond(published: boolean, created = false) {
        if (!published) {
          if (videos) scheduleVideo(videos.runUpload(id));
          return reply.code(202).send({ id, status: 'queued' });
        }
        publicFeed.clear();
        return reply.code(created ? 201 : 200).send(await store.find(id, author.id));
      }
      const prior = await existing();
      if (prior) {
        if (videos) scheduleVideo(videos.runUpload(id));
        return respond(prior.published);
      }
      await checkCommunityPosting(pool, community, author.id);
      const kind = await r2.publish(author.key, name, type);
      const queued = kind === 'video' && Boolean(videos);
      try {
        const inserted = await writeInCommunity(pool, community, author.id, client => client.query(`
          with inserted as (
          insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at,published,author_account)
          values($1,$2,$3,$4,$5,$6,$7,$8,'',$9,not $11::boolean,$10) on conflict(id) do nothing returning id
          ), job as (
            insert into media_jobs(post,owner,source,available_at,storage)
              select id,$10,$12,$9,'r2' from inserted where $13::boolean
          ) select id from inserted`,
        [id, title, community, author.handle, body, kind, media, alt || title, Date.now(), author.id, queued, name, Boolean(videos)]));
        if (inserted.rowCount) {
          if (videos && !queued) scheduleVideo(videos.runUpload(id));
          return respond(!queued, true);
        }
        const duplicate = await existing();
        if (!duplicate) throw new HttpError(409, 'This upload is unavailable.');
        return respond(duplicate.published);
      } catch (error) {
        if ((error as { code?: string })?.code === '23503') throw new HttpError(400, 'Choose a community.');
        throw error;
      }
    });

    app.get('/api/media/r2/:name', { exposeHeadRoute: true }, async (request, reply) => {
      const { name } = parse(z.object({ name: z.string().regex(uploadName) }), request.params);
      const { download } = parse(z.object({ download: z.literal('1').optional() }), request.query);
      const { rows: [target] } = await pool.query<{ name: string }>(`select
        case when p.media=$1 or p.poster=$1 or p.media_variants @> $3::jsonb then $2::text else substring(p.media from length('/api/media/r2/')+1) end as name
        from posts p where p.hidden_at is null and p.published and (p.media=$1 or p.poster=$1 or p.media_variants @> $3::jsonb or exists (
          select 1 from media_jobs j where j.post=p.id and j.storage='r2' and j.status='ready' and j.source=$2
        )) limit 1`, ['/api/media/r2/' + name, name, JSON.stringify([{ src: '/api/media/r2/' + name }])]);
      if (!target || !uploadName.test(target.name)) throw new HttpError(404, 'Media not found.');
      const delivery = await r2.download(target.name, request.method === 'HEAD', download === '1');
      // A short TTL bounds how long a newly moderated video's redirect remains in the edge cache.
      if (delivery.playback) reply.header('Vercel-CDN-Cache-Control', 'public, s-maxage=20');
      return reply.header('Referrer-Policy', 'no-referrer').redirect(delivery.url);
    });
  }

  function upload(admin: boolean) {
    const authors = new WeakMap<FastifyRequest, Awaited<ReturnType<typeof uploadAuthor>>>();
    return {
      bodyLimit: uploadLimit + 16_384,
      async preParsing(request: FastifyRequest, reply: FastifyReply, payload: NodeJS.ReadableStream) {
        if (options.uploadsAvailable === false) throw new HttpError(503, 'Uploads are unavailable on this deployment.');
        const author = await uploadAuthor(request, admin);
        if (uploading >= 3) throw new HttpError(503, 'Uploads are busy. Try again shortly.');
        await limitMediaUploads(request, reply, author.key);
        if (uploading >= 3) throw new HttpError(503, 'Uploads are busy. Try again shortly.');
        uploading++;
        reply.raw.once('close', () => { uploading--; });
        authors.set(request, author);
        return payload;
      },
      async handler(request: FastifyRequest, reply: FastifyReply) {
        const author = authors.get(request)!;
        const form = request.body;
        if (!(form instanceof FormData)) throw new HttpError(415, 'Upload a meme file.');
        const meta = parse(postFields, Object.fromEntries(form));
        const file = form.get('media');
        if (!(file instanceof File) || !file.size) throw new HttpError(400, 'Choose an image or video.');
        if (file.size > uploadLimit) throw new HttpError(413, 'Upload a file up to 25 MB.');
        const bytes = Buffer.from(await file.arrayBuffer());
        const format = detectMedia(bytes);
        if (!format) throw new HttpError(415, 'Use a supported image or video file.');
        await checkCommunityPosting(pool, meta.community, author.id);
        const id = randomUUID();
        const name = `${id}.${format.ext}`;
        const path = join(uploads, name);
        const temporary = `${path}.pending`;
        await mkdir(uploads, { recursive: true });
        try {
          await writeFile(temporary, bytes, { flag: 'wx' });
          await rename(temporary, path);
          const values = [id, meta.title, meta.community, author.handle, meta.body, format.kind, `/media/${name}`, meta.alt || meta.title, Date.now()];
          const insert = `insert into posts(id,title,community,author,body,kind,media,alt,tags,created_at,published,author_account)
            values($1,$2,$3,$4,$5,$6,$7,$8,'',$9,$10,$11) returning id`;
          const owner = author.id;
          await writeInCommunity(pool, meta.community, owner, async client => {
            if (options.processMedia) {
              await client.query(`with pending as (${insert})
                insert into media_jobs(post,owner,source,available_at) select id,$11,$12,$9 from pending`,
              [...values, false, owner, name]);
            } else await client.query(insert, [...values, true, owner]);
          });
        } catch (error) {
          await rm(temporary, { force: true });
          await rm(path, { force: true });
          if (typeof error === 'object' && error && 'code' in error && error.code === '23503') {
            throw new HttpError(400, 'Choose a community.');
          }
          throw error;
        }
        publicFeed.clear();
        return options.processMedia ? reply.code(202).send({ id, status: 'queued' })
          : reply.code(201).send(await store.find(id, author.id));
      },
    };
  }

  app.route({ method: 'POST', url: '/api/posts', ...upload(false) });
  app.route({ method: 'POST', url: '/api/admin/posts', ...upload(true) });
  app.get('/media/:name', { exposeHeadRoute: true }, async (request, reply) => {
    const { name } = parse(z.object({ name: z.string().regex(uploadName) }), request.params);
    const { rowCount } = await pool.query('select 1 from posts where (media=$1 or poster=$1) and hidden_at is null and published',
      [`/media/${name}`]);
    if (!rowCount) throw new HttpError(404, 'Media not found.');
    reply.hijack();
    if (!sendFile(request.raw, reply.raw, join(uploads, name), contentTypes[name.split('.')[1]!]!, 'public, max-age=60')) {
      reply.raw.writeHead(404).end();
    }
  });

  async function recordPresence(request: FastifyRequest, reply: FastifyReply, checkedIn: boolean, automated = false) {
    if (await auth.session(request, true)) return;
    const visitor = auth.visitor(request, reply);
    const agent = request.headers['user-agent'] ?? '';
    const reason = crawler.test(agent) ? 'Crawler or scripted user agent'
      : automated ? 'Browser automation signal' : checkedIn ? null : unconfirmed;
    const now = Date.now();
    if (now - lastPrune > 600_000) {
      lastPrune = now;
      await pool.query('delete from presence where seen_at<$1', [now - 86_400_000]);
    }
    await pool.query(`insert into presence values ($1,$2,$3) on conflict(id) do update
      set seen_at=excluded.seen_at, reason=case when excluded.reason=$5 and presence.seen_at>$6 then presence.reason else excluded.reason end
      where presence.seen_at<$4 or ($7 and presence.reason=$5)`,
    [visitor, now, reason, now - 10_000, unconfirmed, now - 120_000, checkedIn]);
  }

  app.post('/api/presence', async (request, reply) => {
    const { automated } = parse(z.object({ automated: z.boolean() }), request.body);
    await recordPresence(request, reply, true, automated);
    return { ok: true };
  });

  app.post('/api/admin/login', (request, reply) => auth.adminLogin(request, reply));
  app.post('/api/admin/logout', async (request, reply) => {
    await auth.requireAdmin(request);
    await auth.logout(request, reply, true);
    return { signedIn: false };
  });
  app.get('/api/admin/stats', async (request) => {
    await auth.requireAdmin(request);
    const asOf = Date.now();
    const [{ rows }, communities, accountCount, content, media, jobs] = await Promise.all([
      pool.query<{ reason: string | null; total: number; online: number }>(`select reason,count(*)::int as total,
        count(*) filter(where seen_at >= $1)::int as online from presence where seen_at >= $2 group by reason`,
      [asOf - 120_000, asOf - 86_400_000]),
      options.listCategories(),
      pool.query<{ total: number }>('select count(*)::float8 as total from accounts'),
      pool.query(`select count(*) filter(where published and hidden_at is null)::int as published,
        count(*) filter(where published and hidden_at is not null)::int as hidden,
        count(*) filter(where published and hidden_at is null and exists(select 1 from reports r where r.post=posts.id))::int as reported
        from posts`),
      pool.query(`select count(*) filter(where status='queued')::int as queued,
        count(*) filter(where status='processing')::int as processing,
        count(*) filter(where status='failed')::int as failed,
        count(*) filter(where status='ready')::int as ready from media_jobs`),
      pool.query(`select j.post,p.title,p.kind,j.status,j.storage,j.attempts,j.available_at::float8 as "availableAt"
        from media_jobs j join posts p on p.id=j.post where j.status<>'ready'
        order by (j.status='failed') desc,j.available_at desc,j.post limit 12`),
    ]);
    const online = { visitor: 0, suspected: 0, unconfirmed: 0 };
    const lastDay = { ...online };
    for (const row of rows) {
      const type = row.reason === unconfirmed ? 'unconfirmed' : row.reason ? 'suspected' : 'visitor';
      online[type] += row.online;
      lastDay[type] += row.total;
    }
    return { asOf, registeredUsers: accountCount.rows[0]!.total, online, lastDay, communities, processesUploads: options.processMedia,
      cloudVideoUploads: Boolean(videos),
      content: content.rows[0], media: { ...media.rows[0], jobs: jobs.rows },
      signals: rows.filter((row) => row.reason && row.reason !== unconfirmed) };
  });
  app.post('/api/admin/media/:id/retry', async (request, reply) => {
    await auth.requireAdmin(request);
    if (!videos) throw new HttpError(503, 'Background media processing is unavailable.');
    const { id } = parse(params, request.params);
    await auth.limit(reply, 'admin:media-retry:' + request.ip, 12, 60_000);
    const { rowCount } = await pool.query(`update media_jobs set status='queued',attempts=0,claim=null,available_at=$2
      where post=$1 and status='failed' and storage='r2'`, [id, Date.now()]);
    if (!rowCount) throw new HttpError(409, 'This job is no longer failed. Refresh the media queue.');
    scheduleVideo(videos.runUpload(id));
    return { queued: true };
  });
  app.get('/api/admin/reports', async (request) => {
    await auth.requireAdmin(request);
    const { rows } = await pool.query(`select p.id,p.title,count(*)::int as count,string_agg(r.reason, ' · ' order by r.created_at) as reasons
      from reports r join posts p on p.id=r.post where p.hidden_at is null group by p.id,p.title order by count desc,p.id limit 30`);
    return rows;
  });
  app.get('/api/admin/posts', async (request) => {
    await auth.requireAdmin(request);
    return store.moderationList(parse(moderationFilters, request.query));
  });
  app.put('/api/admin/posts/:id/moderation', async (request) => {
    await auth.requireAdmin(request);
    const { id } = parse(params, request.params);
    const { action } = parse(moderationFields, request.body);
    const result = await store.moderate(id, action);
    publicFeed.clear();
    guestBoard = undefined;
    return result;
  });
  app.post('/api/admin/hide/:id', async (request) => {
    await auth.requireAdmin(request);
    await store.moderate(parse(params, request.params).id, 'hide');
    publicFeed.clear();
    guestBoard = undefined;
    return { ok: true };
  });
  return (request: FastifyRequest, reply: FastifyReply) => recordPresence(request, reply, false);
}
