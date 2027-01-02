import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, parse, uuid, type identity } from './identity.js';
import { postId, type Pool } from './posts.js';
import { avatarBodyLimit, avatarChoice, avatarFields, type communityAvatars } from './community-avatars.js';

const slug = z.string().max(48).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const communityParams = z.object({ community: slug });
const communityPost = communityParams.extend({ post: postId });
const commentAction = z.object({ action: z.enum(['hide', 'restore', 'dismiss']) });
const reason = z.string().trim().min(3).max(300);
const handle = z.string().trim().min(1).max(28);
const rules = z.string().trim().max(2000);
const communityInfo = z.object({ name: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(400) });
const moderatorAccess = z.object({ handle, enabled: z.boolean() });
const moderation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('hide'), reason }),
  z.object({ action: z.enum(['pin', 'unpin', 'restore', 'dismiss']) }),
]);

type Client = Pick<Pool, 'query'>;
type Actor = ReturnType<typeof identity>;

async function transaction<T>(pool: Pool, work: (client: Client) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
}

async function lockCommunity(client: Client, id: string, exclusive: boolean) {
  const { rows: [community] } = await client.query<{ owner_account: string | null }>(
    'select owner_account from categories where id=$1 ' + (exclusive ? 'for update' : 'for share'), [id]);
  if (!community) throw new HttpError(404, 'Community not found.');
  return community.owner_account;
}

export async function checkCommunityPosting(client: Pick<Pool, 'query'>, community: string, account: string | null) {
  const { rows: [access] } = await client.query<{ restricted: boolean }>(
    'select exists(select 1 from community_restrictions where community=c.id and account=$2) as restricted ' +
    'from categories c where c.id=$1', [community, account]);
  if (!access) throw new HttpError(404, 'Community not found.');
  if (access.restricted) throw new HttpError(403, 'Your posting access is restricted in this community.');
}

export function writeInCommunity<T>(pool: Pool, id: string, account: string | null, work: (client: Client) => Promise<T>) {
  return transaction(pool, async client => {
    await lockCommunity(client, id, false);
    await checkCommunityPosting(client, id, account);
    return work(client);
  });
}

export function registerCommunities(app: FastifyInstance, pool: Pool, auth: Actor, avatars: ReturnType<typeof communityAvatars>, invalidate: () => void) {
  async function checkModerator(client: Pick<Pool, 'query'>, community: string, account: string) {
    const { rowCount } = await client.query(
      'select 1 from community_moderators where community=$1 and account=$2', [community, account]);
    if (!rowCount) throw new HttpError(403, 'Only moderators of this community can do that.');
  }

  function asModerator<T>(community: string, actor: string, work: (client: Client) => Promise<T>, write = true) {
    return transaction(pool, async client => {
      const owner = await lockCommunity(client, community, write);
      if (owner !== actor) await checkModerator(client, community, actor);
      return work(client);
    });
  }

  async function requireOwner(client: Client, community: string, actor: string, write: boolean) {
    if (await lockCommunity(client, community, write) !== actor) {
      throw new HttpError(403, 'Only the community owner can do that.');
    }
  }

  async function releaseAvatar(avatar: string | null | undefined) {
    await avatars.remove(avatar).catch(() => app.log.warn('Could not remove a replaced community photo'));
  }

  async function setModerator(client: Client, community: string, owner: string | null, input: z.infer<typeof moderatorAccess>) {
    const { rows: [target] } = await client.query<{ id: string }>(
      'select id from accounts where lower(handle)=lower($1) and mailbox_key is not null', [input.handle]);
    if (!target) throw new HttpError(404, 'Verified account not found.');
    if (target.id === owner) throw new HttpError(409, 'The owner already has moderator access.');
    if (input.enabled) {
      await client.query('delete from community_restrictions where community=$1 and account=$2', [community, target.id]);
      await client.query('insert into community_moderators values ($1,$2) on conflict do nothing', [community, target.id]);
    } else await client.query('delete from community_moderators where community=$1 and account=$2', [community, target.id]);
  }

  async function moderateComment(client: Client, comment: string, action: z.infer<typeof commentAction>['action'], community?: string) {
    const { rows: [target] } = await client.query<{ removed_scope: string | null }>(
      'select c.removed_scope from comments c join posts p on p.id=c.post and p.published ' +
      'where c.id=$1 and ($2::text is null or p.community=$2 and p.hidden_at is null) for update of c',
      [comment, community ?? null]);
    if (!target) throw new HttpError(404, 'Comment unavailable.');
    if (community && target.removed_scope === 'site') throw new HttpError(409, 'This comment was removed by the site team.');
    if (action !== 'dismiss') await client.query('update comments set removed_scope=$2 where id=$1',
      [comment, action === 'restore' ? null : community ? 'community' : 'site']);
    if (action !== 'restore') await client.query(
      'update community_comment_reports set resolved_at=$2 where comment=$1 and resolved_at is null', [comment, Date.now()]);
  }

  app.post('/api/posts/:post/comments/:comment/report', async (request, reply) => {
    const actor = await auth.requireAccount(request);
    const { post, comment } = parse(z.object({ post: postId, comment: uuid }), request.params);
    const input = parse(z.object({ reason }), request.body);
    await auth.limit(reply, 'report:' + actor.id, 8, 600_000);
    const { rows: [result] } = await pool.query<{ visible: boolean; submitted: boolean }>(
      'with target as (select c.id from comments c join posts p on p.id=c.post ' +
      'where c.id=$1 and p.id=$2 and p.published and p.hidden_at is null and c.removed_scope is null for share of p,c), ' +
      'added as (insert into community_comment_reports(comment,account,reason,created_at) ' +
      'select id,$3,$4,$5 from target on conflict do nothing returning comment) ' +
      'select exists(select 1 from target) as visible,exists(select 1 from added) as submitted',
    [comment, post, actor.id, input.reason, Date.now()]);
    if (!result?.visible) throw new HttpError(404, 'Comment unavailable.');
    return { alreadyReported: !result.submitted };
  });

  app.get('/api/communities/:community/comments/moderation', async request => {
    const actor = await auth.requireVerified(request);
    const { community } = parse(communityParams, request.params);
    const { offset } = parse(z.object({ offset: z.coerce.number().int().min(0).max(100_000).default(0) }), request.query);
    return asModerator(community, actor.id, async client => {
      const { rows } = await client.query(
        'select c.id,c.post,c.body,c.removed_scope is not null as removed,p.title, ' +
        'array(select reason from community_comment_reports where comment=c.id and resolved_at is null ' +
        'order by created_at desc limit 5) as reports from comments c join posts p on p.id=c.post ' +
        'where p.community=$1 and p.published and p.hidden_at is null and ' +
        "(c.removed_scope='community' or (c.removed_scope is null and exists(" +
        'select 1 from community_comment_reports where comment=c.id and resolved_at is null))) ' +
        'order by c.created_at desc,c.id desc limit 21 offset $2', [community, offset]);
      return { comments: rows.slice(0, 20), nextOffset: rows.length > 20 ? offset + 20 : null };
    }, false);
  });

  app.put('/api/communities/:community/comments/:comment/moderation', async (request, reply) => {
    const actor = await auth.requireVerified(request);
    const { community, comment } = parse(communityParams.extend({ comment: uuid }), request.params);
    const { action } = parse(commentAction, request.body);
    await auth.limit(reply, 'community-mod:' + actor.id, 60, 60_000);
    await asModerator(community, actor.id, client => moderateComment(client, comment, action, community));
    invalidate();
    return { ok: true };
  });

  app.get('/api/account/communities', async request => {
    const viewer = await auth.session(request);
    if (!viewer?.id) return { joined: [] };
    const { rows } = await pool.query<{ community: string }>(
      'select community from community_members where account=$1 order by community', [viewer.id]);
    return { joined: rows.map(row => row.community) };
  });

  app.get('/api/communities/:community', async request => {
    const { community } = parse(communityParams, request.params);
    const viewer = await auth.session(request);
    const { rows: [result] } = await pool.query(
      'select c.id,c.name,c.description,c.rules,c.avatar, ' +
      '(select count(*)::int from community_members where community=c.id) as members, ' +
      'exists(select 1 from community_members where community=c.id and account=$2) as joined, ' +
      '(c.owner_account=$2) is true as owner, ' +
      '((c.owner_account=$2) is true or exists(select 1 from community_moderators where community=c.id and account=$2)) as moderator, ' +
      'exists(select 1 from community_restrictions where community=c.id and account=$2) as restricted, ' +
      "case when p.id is not null then jsonb_build_object('id',p.id,'title',p.title) end as pinned " +
      'from categories c left join community_pins pin on pin.community=c.id ' +
      'left join posts p on p.id=pin.post and p.community=c.id and p.published and p.hidden_at is null where c.id=$1',
    [community, viewer?.id ?? null]);
    if (!result) throw new HttpError(404, 'Community not found.');
    return result;
  });

  app.get('/api/community-avatars/:image', { exposeHeadRoute: true }, async (request, reply) => {
    const { image } = parse(z.object({ image: uuid }), request.params);
    const result = await pool.query("select 1 from categories where avatar like 'photo:%' and avatar=$1", ['photo:' + image]);
    if (!result.rowCount) throw new HttpError(404, 'Community image not found.');
    return avatars.serve(image, request.method === 'HEAD', reply);
  });

  app.post('/api/communities', { bodyLimit: avatarBodyLimit }, async (request, reply) => {
    const actor = await auth.requireVerified(request, 'Verify your email on your profile to create a community.');
    const { body, photo } = avatarFields(request.body);
    const input = parse(communityInfo.extend({ id: slug, rules: rules.default(''), avatar: avatarChoice }), body);
    await auth.limit(reply, 'community-create:' + actor.id, 5, 3600_000);
    const avatar = photo ? await avatars.upload(photo) : input.avatar ?? null;
    try {
      await transaction(pool, async client => {
        const inserted = await client.query(
          'insert into categories(id,name,description,rules,owner_account,avatar) values ($1,$2,$3,$4,$5,$6) on conflict(id) do nothing',
          [input.id, input.name, input.description, input.rules, actor.id, avatar]);
        if (!inserted.rowCount) throw new HttpError(409, 'This community address is already in use.');
        await client.query('insert into community_members(community,account) values ($1,$2)', [input.id, actor.id]);
      });
    } catch (error) {
      if (error instanceof HttpError) await releaseAvatar(avatar);
      throw error;
    }
    invalidate();
    return reply.code(201).send({ ...input, avatar });
  });

  app.put('/api/communities/:community/settings', { bodyLimit: avatarBodyLimit }, async (request, reply) => {
    const actor = await auth.requireVerified(request);
    const { community } = parse(communityParams, request.params);
    const { body, photo } = avatarFields(request.body);
    const input = parse(communityInfo.extend({ avatar: avatarChoice }), body);
    await auth.limit(reply, 'community-mod:' + actor.id, 60, 60_000);
    if (photo) {
      await requireOwner(pool, community, actor.id, false);
      await auth.limit(reply, 'community-photo:' + actor.id, 10, 600_000);
    }
    const avatar = photo ? await avatars.upload(photo) : input.avatar;
    try {
      const previous = await transaction(pool, async client => {
        await requireOwner(client, community, actor.id, true);
        const { rows: [current] } = await client.query<{ avatar: string | null }>('select avatar from categories where id=$1', [community]);
        if (!current) throw new HttpError(404, 'Community not found.');
        await client.query('update categories set name=$2,description=$3,avatar=$4 where id=$1',
          [community, input.name, input.description, avatar === undefined ? current.avatar : avatar]);
        return current.avatar;
      });
      if (avatar !== undefined && avatar !== previous) await releaseAvatar(previous);
    } catch (error) {
      if (error instanceof HttpError) await releaseAvatar(avatar);
      throw error;
    }
    invalidate();
    return { ok: true };
  });

  app.get('/api/communities/:community/moderators', async request => {
    const actor = await auth.requireVerified(request);
    const { community } = parse(communityParams, request.params);
    return transaction(pool, async client => {
      await requireOwner(client, community, actor.id, false);
      const { rows } = await client.query<{ handle: string }>(
        'select a.handle from community_moderators m join accounts a on a.id=m.account where m.community=$1 order by a.handle', [community]);
      return { moderators: rows.map(row => row.handle) };
    });
  });

  app.put('/api/communities/:community/moderators', async (request, reply) => {
    const actor = await auth.requireVerified(request);
    const { community } = parse(communityParams, request.params);
    const input = parse(moderatorAccess, request.body);
    await auth.limit(reply, 'community-mod:' + actor.id, 60, 60_000);
    await transaction(pool, async client => {
      await requireOwner(client, community, actor.id, true);
      await setModerator(client, community, actor.id, input);
    });
    return { ok: true };
  });

  app.put('/api/communities/:community/membership', async (request, reply) => {
    const actor = await auth.requireAccount(request);
    const { community } = parse(communityParams, request.params);
    const { joined } = parse(z.object({ joined: z.boolean() }), request.body);
    await auth.limit(reply, 'community-membership:' + actor.id, 30, 60_000);
    return transaction(pool, async client => {
      await lockCommunity(client, community, false);
      if (joined) await client.query('insert into community_members values ($1,$2) on conflict do nothing', [community, actor.id]);
      else await client.query('delete from community_members where community=$1 and account=$2', [community, actor.id]);
      return { joined };
    });
  });

  let lastPrune = 0;
  app.post('/api/communities/visit', async (request, reply) => {
    const visit = parse(z.union([z.object({ community: slug }), z.object({ post: postId, shared: z.boolean() })]), request.body);
    await auth.limit(reply, 'community-visit:' + request.ip, 120, 60_000);
    const visitor = auth.visitor(request, reply);
    const now = Date.now();
    if (now - lastPrune > 86_400_000) {
      await pool.query("delete from community_visits where day < timezone('UTC', now())::date - 30");
      lastPrune = now;
    }
    const source = 'post' in visit
      ? 'select community from posts where id=$1 and published and hidden_at is null'
      : 'select id from categories where id=$1';
    await pool.query("insert into community_visits(community,visitor,day,shared) " +
      "select source.community,$2,timezone('UTC', now())::date,$3 from (" + source + ") source(community) " +
      'on conflict(community,visitor,day) do update set shared=true where excluded.shared and not community_visits.shared',
    ['post' in visit ? visit.post : visit.community, visitor, 'post' in visit && visit.shared]);
    return { ok: true };
  });

  app.get('/api/communities/:community/moderation', async request => {
    const actor = await auth.requireVerified(request);
    const { community } = parse(communityParams, request.params);
    const { view, offset } = parse(z.object({
      view: z.enum(['reported','removed','posts']).default('reported'),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
    }), request.query);
    return asModerator(community, actor.id, async client => {
      const { rows } = await client.query(
        'select p.id,p.title,a.handle as author,p.community_removal_reason as reason, ' +
        'exists(select 1 from community_pins where community=$1 and post=p.id) as pinned, ' +
        'array(select r.reason from reports r where r.post=p.id and resolved_at is null order by created_at desc limit 5) as reports ' +
        'from posts p left join accounts a on a.id=p.author_account where p.community=$1 and p.published and ' +
        (view === 'removed' ? 'p.hidden_at is not null and p.community_removal_reason is not null' : 'p.hidden_at is null') +
        (view === 'reported' ? ' and exists(select 1 from reports where post=p.id and resolved_at is null)' : '') +
        ' order by p.created_at desc,p.id desc limit 21 offset $2', [community, offset]);
      const { rows: restrictions } = await client.query(
        'select a.handle,r.reason from community_restrictions r join accounts a on a.id=r.account ' +
        'where r.community=$1 order by a.handle limit 100', [community]);
      return { posts: rows.slice(0, 20), nextOffset: rows.length > 20 ? offset + 20 : null, restrictions };
    }, false);
  });

  app.put('/api/communities/:community/rules', async (request, reply) => {
    const actor = await auth.requireVerified(request);
    const { community } = parse(communityParams, request.params);
    const input = parse(z.object({ rules }), request.body);
    await auth.limit(reply, 'community-mod:' + actor.id, 60, 60_000);
    await asModerator(community, actor.id, client => client.query('update categories set rules=$2 where id=$1', [community, input.rules]));
    return input;
  });

  app.put('/api/communities/:community/posts/:post/moderation', async (request, reply) => {
    const actor = await auth.requireVerified(request);
    const { community, post } = parse(communityPost, request.params);
    const input = parse(moderation, request.body);
    await auth.limit(reply, 'community-mod:' + actor.id, 60, 60_000);
    await asModerator(community, actor.id, async client => {
      const { rows: [target] } = await client.query<{ hidden_at: string | null; community_removal_reason: string | null }>(
        'select hidden_at,community_removal_reason from posts where id=$1 and community=$2 and published for update', [post, community]);
      if (!target) throw new HttpError(404, 'Post not found in this community.');
      const now = Date.now();
      if (input.action === 'restore') {
        if (!target.community_removal_reason) throw new HttpError(409, 'Only community removals can be restored here.');
        await client.query('update posts set hidden_at=null,community_removal_reason=null where id=$1', [post]);
        await client.query("update community_appeals set decision='closed' where post=$1 and decision is null", [post]);
      } else if (input.action === 'unpin') {
        await client.query('delete from community_pins where community=$1 and post=$2', [community, post]);
      } else {
        if (target.hidden_at != null) throw new HttpError(409, 'This post is already removed.');
        if (input.action === 'pin') {
          await client.query('insert into community_pins values ($1,$2) on conflict(community) do update set post=excluded.post', [community, post]);
        } else {
          if (input.action === 'hide') {
            await client.query('update posts set hidden_at=$2,community_removal_reason=$3 where id=$1', [post, now, input.reason]);
            await client.query('delete from community_pins where community=$1 and post=$2', [community, post]);
          }
          await client.query('update reports set resolved_at=$2 where post=$1 and resolved_at is null', [post, now]);
        }
      }
    });
    invalidate();
    return { ok: true };
  });

  app.put('/api/communities/:community/restrictions', async (request, reply) => {
    const actor = await auth.requireVerified(request);
    const { community } = parse(communityParams, request.params);
    const input = parse(z.discriminatedUnion('restricted', [
      z.object({ handle, restricted: z.literal(true), reason }),
      z.object({ handle, restricted: z.literal(false) }),
    ]), request.body);
    await auth.limit(reply, 'community-mod:' + actor.id, 60, 60_000);
    await asModerator(community, actor.id, async client => {
      const { rows: [target] } = await client.query<{ id: string; moderator: boolean }>(
        'select a.id,(exists(select 1 from community_moderators where community=$2 and account=a.id) or ' +
        'exists(select 1 from categories where id=$2 and owner_account=a.id)) as moderator ' +
        'from accounts a where lower(a.handle)=lower($1)', [input.handle, community]);
      if (!target) throw new HttpError(404, 'Account not found.');
      if (input.restricted) {
        if (target.moderator) throw new HttpError(409, 'A community moderator cannot be restricted here.');
        await client.query('insert into community_restrictions values ($1,$2,$3) ' +
          'on conflict(community,account) do update set reason=excluded.reason', [community, target.id, input.reason]);
      } else await client.query('delete from community_restrictions where community=$1 and account=$2', [community, target.id]);
    });
    return { ok: true };
  });

  app.get('/api/posts/:post/community-appeal', async request => {
    const viewer = await auth.requireAccount(request);
    const { post } = parse(z.object({ post: postId }), request.params);
    const { rows: [result] } = await pool.query(
      "select p.community_removal_reason as reason, coalesce(a.decision,case when a.post is not null then 'pending' end) as status " +
      'from posts p left join community_appeals a on a.post=p.id and a.removed_at=p.hidden_at ' +
      'where p.id=$1 and p.author_account=$2 and p.hidden_at is not null and p.community_removal_reason is not null', [post, viewer.id]);
    if (!result) throw new HttpError(404, 'Appeal unavailable.');
    return result;
  });

  app.put('/api/posts/:post/community-appeal', async (request, reply) => {
    const viewer = await auth.requireVerified(request);
    const { post } = parse(z.object({ post: postId }), request.params);
    const { body } = parse(z.object({ body: z.string().trim().min(3).max(1000) }), request.body);
    await auth.limit(reply, 'community-appeal:' + viewer.id, 10, 3600_000);
    await transaction(pool, async client => {
      const { rows: [target] } = await client.query<{ hidden_at: string }>(
        'select hidden_at from posts where id=$1 and author_account=$2 and hidden_at is not null ' +
        'and community_removal_reason is not null for update', [post, viewer.id]);
      if (!target) throw new HttpError(404, 'Appeal unavailable.');
      const added = await client.query(
        'insert into community_appeals(post,removed_at,body,created_at) values ($1,$2,$3,$4) on conflict do nothing',
        [post, target.hidden_at, body, Date.now()]);
      if (!added.rowCount) throw new HttpError(409, 'An appeal has already been submitted for this removal.');
    });
    return { status: 'pending' };
  });

  app.get('/api/admin/communities', async request => {
    await auth.requireAdmin(request);
    const { rows: communities } = await pool.query(
      "with visits as (select community,visitor,min(day) filter(where shared) as shared_day,max(day) as last_day " +
      "from community_visits where day>=timezone('UTC',now())::date-6 group by community,visitor), " +
      "participation as (select community,author_account from posts where published and hidden_at is null and created_at>$1 union " +
      "select p.community,c.author_account from comments c join posts p on p.id=c.post " +
      "where p.published and p.hidden_at is null and c.removed_scope is null and c.created_at>$1) " +
      "select c.id,c.name,c.description,c.rules,c.avatar,coalesce((select jsonb_agg(a.handle order by a.handle) from community_moderators m " +
      "join accounts a on a.id=m.account where m.community=c.id),'[]'::jsonb) as moderators, " +
      '(select count(*)::int from visits where community=c.id and shared_day is not null) as "sharedVisitors", ' +
      '(select count(*)::int from visits where community=c.id and last_day>shared_day) as "returnedVisitors", ' +
      '(select count(*)::int from participation p join community_members m on m.community=p.community and m.account=p.author_account ' +
      'where p.community=c.id) as contributors from categories c order by c.display_order,c.id', [Date.now() - 7 * 86_400_000]);
    const { rows: appeals } = await pool.query(
      'select a.post,p.title,p.community,p.community_removal_reason as reason,a.body ' +
      'from community_appeals a join posts p on p.id=a.post and p.hidden_at=a.removed_at ' +
      'where a.decision is null and p.community_removal_reason is not null order by a.created_at limit 100');
    const { rows: comments } = await pool.query(
      'select c.id,c.post,c.body,c.removed_scope as scope,p.community,p.title, ' +
      'array(select reason from community_comment_reports where comment=c.id order by created_at desc limit 5) as reports ' +
      'from comments c join posts p on p.id=c.post where p.published and ' +
      '(c.removed_scope is not null or exists(select 1 from community_comment_reports r where r.comment=c.id and r.resolved_at is null)) ' +
      'order by c.created_at desc,c.id desc limit 100');
    return { communities, appeals, comments };
  });

  app.put('/api/admin/communities/:community/avatar', { bodyLimit: avatarBodyLimit }, async (request, reply) => {
    await auth.requireAdmin(request);
    const { community } = parse(communityParams, request.params);
    const { body, photo } = avatarFields(request.body);
    const input = parse(z.object({ avatar: avatarChoice }), body);
    if (!photo && input.avatar === undefined) throw new HttpError(400, 'Choose a community picture or use its initial.');
    await auth.limit(reply, 'admin:community-photo:' + request.ip, 20, 600_000);
    // Check existence before processing or storing an uploaded image.
    const existing = await pool.query('select 1 from categories where id=$1', [community]);
    if (!existing.rowCount) throw new HttpError(404, 'Community not found.');
    const avatar = photo ? await avatars.upload(photo) : input.avatar!;
    let previous: string | null;
    try {
      previous = await transaction(pool, async client => {
        const { rows: [current] } = await client.query<{ avatar: string | null }>(
          'select avatar from categories where id=$1 for update', [community]);
        if (!current) throw new HttpError(404, 'Community not found.');
        await client.query('update categories set avatar=$2 where id=$1', [community, avatar]);
        return current.avatar;
      });
    } catch (error) {
      if (photo) await releaseAvatar(avatar);
      throw error;
    }
    invalidate();
    if (previous !== avatar) await releaseAvatar(previous);
    return { avatar };
  });

  app.put('/api/admin/communities/:community/moderators', async request => {
    await auth.requireAdmin(request);
    const { community } = parse(communityParams, request.params);
    const input = parse(moderatorAccess, request.body);
    await transaction(pool, async client => {
      const owner = await lockCommunity(client, community, true);
      await setModerator(client, community, owner, input);
    });
    return { ok: true };
  });

  app.put('/api/admin/community-appeals/:post', async request => {
    await auth.requireAdmin(request);
    const { post } = parse(z.object({ post: postId }), request.params);
    const { decision } = parse(z.object({ decision: z.enum(['uphold','restore']) }), request.body);
    await transaction(pool, async client => {
      const { rows: [target] } = await client.query<{ hidden_at: string }>(
        'select hidden_at from posts where id=$1 and hidden_at is not null and community_removal_reason is not null for update', [post]);
      if (!target) throw new HttpError(404, 'Appeal unavailable.');
      const updated = await client.query(
        'update community_appeals set decision=$3 where post=$1 and removed_at=$2 and decision is null', [post, target.hidden_at, decision]);
      if (!updated.rowCount) throw new HttpError(409, 'This appeal is no longer pending.');
      if (decision === 'restore') await client.query('update posts set hidden_at=null,community_removal_reason=null where id=$1', [post]);
    });
    invalidate();
    return { ok: true };
  });

  app.put('/api/admin/community-comments/:comment', async request => {
    await auth.requireAdmin(request);
    const { comment } = parse(z.object({ comment: uuid }), request.params);
    const { action } = parse(commentAction, request.body);
    await transaction(pool, client => moderateComment(client, comment, action));
    invalidate();
    return { ok: true };
  });
}
