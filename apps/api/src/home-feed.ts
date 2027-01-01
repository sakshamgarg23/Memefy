import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { postId, type Pool } from './posts.js';

const hour = 3_600_000;
const cooldown = z.coerce.number().min(1).max(8760).catch(72).parse(process.env.MEMEIFY_HOME_COOLDOWN_HOURS) * hour;
const sessionSize = 240;
const weights = { freshness: .25, interests: .25, engagement: .20, discovery: .20, affinity: .10 };

const impression = z.tuple([postId, z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)]);
const history = z.array(impression).max(10_000);
export const homeInput = z.object({ guestViews: history.optional() });
export const impressionInput = z.object({ accountId: z.uuid(), views: history });

type Impression = z.infer<typeof impression>;
type Candidate = {
  id: string; community: string; kind: string; createdAt: number; score: number; comments: number; viewedAt: number | null;
};

const eligible = 'p.published and p.hidden_at is null';
const fields = 'p.id,p.community,p.kind,p.created_at::float8 as "createdAt",p.score,p.comment_count as comments';

export function homeFeed(pool: Pool) {
  async function record(account: string, impressions: Impression[]) {
    if (!impressions.length) return;
    const events = new Map<string, number>();
    const now = Date.now();
    for (const [id, timestamp] of impressions) {
      events.set(id, Math.max(events.get(id) ?? 0, Math.min(timestamp, now)));
    }
    await pool.query(`insert into post_impressions (account, post, viewed_at)
      select $1,p.id,event.viewed_at from unnest($2::varchar[],$3::bigint[]) as event(post,viewed_at)
      join posts p on p.id=event.post where ${eligible} order by p.id
      on conflict (account,post) do update set viewed_at=excluded.viewed_at
      where post_impressions.viewed_at < excluded.viewed_at`, [account, [...events.keys()], [...events.values()]]);
  }

  async function rank(identity: string, account: string | null, impressions: Impression[]) {
    const now = Date.now();
    const seed = createHash('sha256').update(identity).update(':').update(randomUUID()).digest('hex');
    const guestViews = new Map<string, number>();
    for (const [id, time] of impressions) guestViews.set(id, Math.max(guestViews.get(id) ?? 0, Math.min(time, now)));
    const seen = account ? 'post_impressions v' : 'unnest($1::varchar[], $2::bigint[]) as v(post,viewed_at)';
    const viewer = account ? 'v.account=$1 and ' : '';
    const args = account ? [account] : [[...guestViews.keys()], [...guestViews.values()]];
    const limit = '$' + (args.length + 1);
    const exclude = '$' + (args.length + 2);
    const seenRelation = account
      ? 'post_impressions v'
      : 'materialized_guest_views v';
    const guestCte = account ? '' : `with materialized_guest_views as materialized (select * from ${seen})`;

    const [unseen, reactions, memberships] = await Promise.all([
      pool.query<Candidate>(`${guestCte} select ${fields},null as "viewedAt" from posts p
        where ${eligible} and not exists(select 1 from ${seenRelation} where ${viewer}v.post=p.id)
        order by p.created_at desc,p.id desc limit ${limit}`, [...args, sessionSize]),
      account ? pool.query<{ community: string; kind: string; strength: number }>(`
        with signals as (
          select post,1 as strength from votes where visitor=$1 and value=1
          union all select post,2 from bookmarks where account=$1
        ), recent as (
          select p.community,p.kind,s.strength from signals s join posts p on p.id=s.post
          where ${eligible} order by p.created_at desc,p.id,s.strength desc limit 200
        )
        select community,kind,sum(strength)::int as strength from recent group by community,kind`, [account]) : null,
      account ? pool.query<{ community: string }>('select community from community_members where account=$1', [account]) : null,
    ]);
    const remaining = sessionSize - unseen.rows.length;
    const viewed = remaining > 0 && (account || guestViews.size)
      ? await pool.query<Candidate>(`${guestCte} select ${fields},v.viewed_at::float8 as "viewedAt"
        from ${seenRelation} join posts p on p.id=v.post
        where ${viewer}${eligible} and p.id <> all(${exclude}::varchar[])
        order by v.viewed_at,p.id limit ${limit}`, [...args, remaining, unseen.rows.map(post => post.id)])
      : null;

    const affinity = new Set(memberships?.rows.map(row => row.community));
    const communities = new Map<string, number>();
    const kinds = new Map<string, number>();
    let totalStrength = 0;
    for (const { community, kind, strength } of reactions?.rows ?? []) {
      communities.set(community, (communities.get(community) ?? 0) + strength);
      kinds.set(kind, (kinds.get(kind) ?? 0) + strength);
      totalStrength += strength;
    }

    // Normalize the available weights so a guest still gets a full mix of discovery signals.
    const available = weights.freshness + weights.engagement + weights.discovery
      + (totalStrength ? weights.interests : 0) + (affinity.size ? weights.affinity : 0);
    return [...unseen.rows, ...(viewed?.rows ?? [])].map(post => {
      const freshness = 1 / (1 + Math.max(0, now - post.createdAt) / (72 * hour));
      const engagement = Math.min(1, Math.log1p(Math.max(0, post.score) + 2 * post.comments) / Math.log1p(40));
      const interests = totalStrength
        ? (.8 * (communities.get(post.community) ?? 0) + .2 * (kinds.get(post.kind) ?? 0)) / totalStrength
        : 0;
      const discovery = createHash('sha256').update(seed).update(post.id).digest().readUInt32BE() / 0x1_0000_0000;
      const score = (weights.freshness * freshness + weights.engagement * engagement + weights.interests * interests
        + weights.discovery * discovery + weights.affinity * Number(affinity.has(post.community))) / available;
      const priority = post.viewedAt === null ? 0 : post.viewedAt <= now - cooldown ? 1 : 2;
      return { id: post.id, priority, viewedAt: post.viewedAt ?? 0, score };
    }).sort((a, b) => a.priority - b.priority || a.viewedAt - b.viewedAt || b.score - a.score || a.id.localeCompare(b.id))
      .map(post => post.id);
  }

  return { rank, record };
}
