import type { createPool } from '@memeify/database';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from './identity.js';
import { recordEngagement } from './leaderboard.js';

export type Pool = ReturnType<typeof createPool>;
export const postId = z.string().regex(/^[a-z0-9-]{1,96}$/);
export const postFields = z.object({
  title: z.string().trim().min(1).max(120),
  community: postId,
  body: z.string().trim().max(600),
  alt: z.string().trim().max(180),
});
export const feedFields = z.object({
  order: z.enum(['top', 'new', 'trending']).default('top'),
  category: postId.optional(),
  kind: z.enum(['image', 'video', 'text']).optional(),
  saved: z.literal('1').optional(),
  joined: z.literal('1').optional(),
  q: z.string().trim().max(120).optional(),
  cursor: z.string().max(400).optional(),
});
export const moderationFilters = z.object({
  view: z.enum(['all', 'trending', 'reported', 'hidden']).default('reported'),
  q: z.string().trim().max(120).default(''),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const moderationFields = z.object({
  action: z.enum(['hide', 'restore', 'exclude-trending', 'allow-trending']),
});

type Feed = z.infer<typeof feedFields>;
interface PostRow {
  id: string;
  score: number;
  createdAt: number;
  trendRank: number;
  totalPosts?: number;
}
export const pageSize = 20;
const cursorFields = z.tuple([z.number().int(), z.number().int().nonnegative(), postId]);
const trendCursorFields = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative(), postId, z.number().int().nonnegative()]);
const searchVector = "to_tsvector('simple', p.title || ' ' || p.body || ' ' || p.alt || ' ' || p.tags || ' ' || p.author)";
const trendingRank = (reference: string) => `floor((greatest(p.score,0)::float8 + 2.0*p.comment_count)*1000 /
  power(2 + greatest(0, (${reference}::float8-p.created_at)/3600000), 1.3))`;
const trendingCondition = (reference: string, earliest: string) => `p.trending_excluded_at is null and
  p.created_at between ${earliest} and ${reference} and (p.score > 0 or p.comment_count > 0)`;
const projection = `p.id,p.title,p.community,
  coalesce(a.handle,case when p.author_account is null and p.author='Memeify' then 'Moxio' else p.author end) as author,
  p.author_account as "authorId",a.avatar_id::text as "authorAvatarId",
  p.body,p.kind,p.media,p.poster,p.media_width as "mediaWidth",p.media_height as "mediaHeight",
  p.media_variants as "mediaVariants",p.alt,p.tags,p.score,
  p.created_at::float8 as "createdAt",p.comment_count as "commentCount",coalesce(v.value,0) as vote,
  (b.account is not null) as saved`;
const joins = `left join votes v on v.post=p.id and v.visitor=$1
  left join bookmarks b on b.post=p.id and b.account=$1 left join accounts a on a.id=p.author_account`;

export function posts(pool: Pool) {
  async function byIds(ids: string[], viewer: string | null) {
    if (!ids.length) return [];
    const { rows } = await pool.query(`select ${projection}
      from unnest($2::varchar[]) with ordinality as requested(id,position)
      join posts p on p.id=requested.id ${joins}
      where p.hidden_at is null and p.published order by requested.position`, [viewer, ids]);
    return rows;
  }

  async function find(id: string, viewer: string | null, reader: Pick<Pool, 'query'> = pool) {
    const { rows } = await reader.query(`select ${projection} from posts p ${joins} where p.id=$2 and p.hidden_at is null and p.published`, [viewer, id]);
    if (!rows[0]) throw new HttpError(404, 'This post is unavailable.');
    return rows[0];
  }

  async function feed(input: Feed, viewer: string | null) {
    const values: unknown[] = [viewer];
    const bind = (value: unknown) => `$${values.push(value)}`;
    const clauses = ['p.hidden_at is null', 'p.published'];
    let cursor: [number, number, string, number?] | undefined;
    if (input.cursor) {
      try {
        const schema = input.order === 'trending' ? trendCursorFields : cursorFields;
        cursor = schema.parse(JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')));
      } catch { throw new HttpError(400, 'Invalid feed cursor.'); }
    }
    const anchor = cursor?.[3] ?? Date.now();
    let rank = 'p.score';
    if (input.order === 'trending') {
      // Keep age fixed across pages so elapsed time alone cannot reorder the feed.
      const reference = bind(anchor);
      clauses.push(trendingCondition(reference, bind(anchor - 7 * 86_400_000)));
      rank = trendingRank(reference);
    }
    if (input.category) clauses.push(`p.community=${bind(input.category)}`);
    if (input.kind) clauses.push(`p.kind=${bind(input.kind)}`);
    if (input.saved) clauses.push('b.account is not null');
    if (input.joined) clauses.push('exists (select 1 from community_members m where m.community=p.community and m.account=$1)');
    if (input.q) clauses.push(`${searchVector} @@ plainto_tsquery('simple', ${bind(input.q)})`);
    const total = cursor ? '' : `, (select count(*)::int from posts p
      ${input.saved ? 'join bookmarks b on b.post=p.id and b.account=$1' : ''} where ${clauses.join(' and ')}) as "totalPosts"`;
    if (cursor) {
      const [score, time, id] = cursor;
      clauses.push(input.order !== 'new'
        ? `(${rank},p.created_at,p.id)<(${bind(score)},${bind(time)},${bind(id)})`
        : `(p.created_at,p.id)<(${bind(time)},${bind(id)})`);
    }
    const ordering = input.order !== 'new' ? `${rank} desc nulls last, ` : '';
    const { rows } = await pool.query<PostRow>(
      `select ${projection},${rank} as "trendRank"${total} from posts p ${joins} where ${clauses.join(' and ')}
       order by ${ordering}p.created_at desc nulls last,p.id desc nulls last limit ${pageSize + 1}`, values);
    const page = rows.slice(0, pageSize).map(({ totalPosts, ...post }) => post);
    const last = page.at(-1);
    const nextCursor = rows.length > pageSize && last
      ? Buffer.from(JSON.stringify(input.order === 'trending'
        ? [last.trendRank, last.createdAt, last.id, anchor] : [last.score, last.createdAt, last.id])).toString('base64url') : null;
    return cursor ? { posts: page, nextCursor } : { posts: page, nextCursor, totalPosts: rows[0]?.totalPosts ?? 0 };
  }

  async function clips(viewer: string | null) {
    const { rows } = await pool.query(`select ${projection} from posts p ${joins}
      where p.hidden_at is null and p.published and p.kind='video'
      order by p.created_at desc nulls last,p.id desc nulls last limit 3`, [viewer]);
    return rows;
  }

  async function moderationList({ view, q, offset }: z.infer<typeof moderationFilters>) {
    const values: unknown[] = [];
    const bind = (value: unknown) => `$${values.push(value)}`;
    const conditions = ['p.published'];
    let firstOrder = '';
    if (q) {
      const query = bind(q);
      conditions.push(`(p.id=${query} or ${searchVector} @@ plainto_tsquery('simple', ${query}))`);
    }
    if (view === 'trending') {
      const now = Date.now();
      const reference = bind(now);
      conditions.push('p.hidden_at is null', trendingCondition(reference, bind(now - 7 * 86_400_000)));
      firstOrder = trendingRank(reference) + ' desc, ';
    }
    if (view === 'reported') {
      conditions.push('p.hidden_at is null', 'report_summary.count > 0');
      firstOrder = 'report_summary.count desc, ';
    }
    if (view === 'hidden') conditions.push('p.hidden_at is not null');
    const { rows } = await pool.query(`select p.id,p.title,p.community,p.score,p.comment_count as "commentCount",
      p.kind,p.created_at::float8 as "createdAt",
      case when p.hidden_at is null then case when p.kind='video' then p.poster
        when p.kind='image' then coalesce(p.media_variants->0->>'src',p.media) end end as preview,
      p.hidden_at is not null as hidden,p.trending_excluded_at is not null as "excludedFromTrending",
      report_summary.count as "reportCount",
      array(select r.reason from reports r where r.post=p.id order by r.created_at desc,r.account limit 3) as reasons
      from posts p cross join lateral (select count(*)::int as count from reports r where r.post=p.id) report_summary
      where ${conditions.join(' and ')}
      order by ${firstOrder}p.created_at desc,p.id desc limit ${pageSize + 1} offset ${bind(offset)}`, values);
    return {
      posts: rows.slice(0, pageSize),
      previousOffset: offset > 0 ? Math.max(0, offset - pageSize) : null,
      nextOffset: rows.length > pageSize ? offset + pageSize : null,
    };
  }

  async function moderate(id: string, action: z.infer<typeof moderationFields>['action']) {
    const column = action === 'hide' || action === 'restore' ? 'hidden_at' : 'trending_excluded_at';
    const exclusions = action === 'hide' || action === 'exclude-trending';
    const { rows: [result] } = await pool.query(`update posts
      set ${column}=${exclusions ? `coalesce(${column},$2)` : 'null'}
        ${column === 'hidden_at' ? ', community_removal_reason=null' : ''}
      where id=$1 and published
      returning hidden_at is not null as hidden,trending_excluded_at is not null as "excludedFromTrending"`,
    exclusions ? [id, Date.now()] : [id]);
    if (!result) throw new HttpError(404, 'This post is unavailable.');
    return result;
  }

  async function engage(post: string, actor: string, action: { vote: number } | { saved: boolean }) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const locked = await client.query('select author_account from posts where id=$1 and hidden_at is null and published for update', [post]);
      if (!locked.rowCount) throw new HttpError(404, 'This post is unavailable.');
      const owner = locked.rows[0].author_account;
      if ('vote' in action) {
        const value = action.vote;
        const { rows: [old] } = await client.query('select value from votes where post=$1 and visitor=$2', [post, actor]);
        const previous = old?.value ?? 0;
        if (previous !== value) {
          if (value) {
            await client.query('insert into votes values ($1,$2,$3) on conflict(post,visitor) do update set value=excluded.value', [post,actor,value]);
          } else await client.query('delete from votes where post=$1 and visitor=$2', [post,actor]);
          await client.query('update posts set score=score+$2 where id=$1', [post,value-previous]);
          if (previous === 1 || value === 1) await recordEngagement(client,post,owner,actor,'moxie',value === 1);
        }
      } else {
        const change = action.saved
          ? await client.query('insert into bookmarks(account,post) values ($1,$2) on conflict do nothing', [actor,post])
          : await client.query('delete from bookmarks where account=$1 and post=$2', [actor,post]);
        if (change.rowCount) await recordEngagement(client,post,owner,actor,'save',action.saved);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally { client.release(); }
    return find(post, actor);
  }

  async function comment(post: string, viewer: string, author: string, body: string, gifSlug: string | null, parentId: string | null,
    writer: Pick<Pool, 'query'> = pool) {
    const comment = { id: randomUUID(), author, authorId: viewer, body, createdAt: Date.now(), gifSlug, parentId, likes: 0, liked: false };
    const { rows: [inserted] } = await writer.query<{ parentAuthor: string | null; authorAvatarId: string | null }>(`
      with parent as (select coalesce(a.handle,c.author) as author from comments c left join accounts a on a.id=c.author_account
        where c.id=$7 and c.post=$1 and c.removed_scope is null for share of c),
      updated as (update posts set comment_count=comment_count+1 where id=$1 and hidden_at is null and published
        and ($7::uuid is null or exists (select 1 from parent)) returning id),
      inserted as (insert into comments(id,post,author,body,created_at,gif_slug,parent_id,author_account)
        select $2,id,$3,$4,$5,$6,$7,$8 from updated returning author_account)
      select (select author from parent) as "parentAuthor",a.avatar_id::text as "authorAvatarId"
      from inserted left join accounts a on a.id=inserted.author_account`,
    [post, comment.id, author, body, comment.createdAt, gifSlug, parentId, viewer]);
    if (!inserted) throw new HttpError(404, parentId ? 'This reply target is unavailable.' : 'This post is unavailable.');
    return { comment: { ...comment, ...inserted }, post: await find(post, viewer, writer) };
  }

  return { find, byIds, feed, clips, moderationList, moderate, engage, comment };
}
