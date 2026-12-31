import type { Post } from './community';

const MAX_ACTIVITY = 80;
const DAY_MS = 86_400_000;

interface Activity {
  id: string;
  community: string;
  kind: Post['kind'];
  touchedAt: number;
  seenAt?: number;
  opened?: boolean;
  liked?: boolean;
  saved?: boolean;
}

export type SurpriseActivity = Activity[];
export type SurpriseSignal = 'opened' | 'picked' | 'liked' | 'saved';

export function readSurpriseActivity(value: unknown): SurpriseActivity {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Activity => item != null &&
    typeof item.id === 'string' && typeof item.community === 'string' &&
    (item.kind === 'image' || item.kind === 'video') && Number.isFinite(item.touchedAt)).slice(0, MAX_ACTIVITY);
}

export function trackSurprise(activity: SurpriseActivity, post: Post, signal: SurpriseSignal, now: number, active = true): SurpriseActivity {
  const previous = activity.find(item => item.id === post.id);
  const entry: Activity = {
    ...previous, id: post.id, community: post.community, kind: post.kind,
    touchedAt: signal === 'picked' ? previous?.touchedAt ?? now : now,
  };
  if (signal === 'opened' || signal === 'picked') entry.seenAt = now;
  if (signal !== 'picked') entry[signal] = active;
  return [entry, ...activity.filter(item => item.id !== post.id)].slice(0, MAX_ACTIVITY);
}

export function pickSurprise(posts: Post[], activity: SurpriseActivity, now: number, {
  accountId, onScreen, joined = [],
}: { accountId?: string; onScreen?: ReadonlySet<string>; joined?: readonly string[] } = {}): Post | undefined {
  const byId = new Map(activity.map(item => [item.id, item]));
  const communities = new Map<string, number>();
  const formats = new Map<Post['kind'], number>();

  // The feed also supplies reactions made before this browser started keeping recommendations.
  for (const post of posts) {
    if (post.vote !== 1 && !post.saved) continue;
    const item = byId.get(post.id);
    byId.set(post.id, {
      id: post.id, community: post.community, kind: post.kind, touchedAt: now,
      ...item, liked: item?.liked ?? (post.vote === 1), saved: item?.saved ?? post.saved,
    });
  }
  for (const item of byId.values()) {
    const ageInDays = Math.max(0, now - item.touchedAt) / DAY_MS;
    const preference = (Number(item.opened === true) + 3 * Number(item.liked === true) +
      5 * Number(item.saved === true)) / (1 + ageInDays / 7);
    communities.set(item.community, (communities.get(item.community) ?? 0) + preference);
    formats.set(item.kind, (formats.get(item.kind) ?? 0) + preference);
  }

  function rank(post: Post) {
    const ageInDays = Math.max(0, now - post.createdAt) / DAY_MS;
    const engagement = Math.log1p(Math.max(0, post.score) + post.commentCount);
    const onScreenPenalty = onScreen?.has(post.id) ? 1.2 : 0;
    const membership = joined.includes(post.community) ? 0.7 : 0;
    return engagement + 1.5 / (1 + ageInDays / 3) - onScreenPenalty + membership +
      1.5 * Math.log1p(communities.get(post.community) ?? 0) +
      0.35 * Math.log1p(formats.get(post.kind) ?? 0);
  }

  const others = accountId ? posts.filter(post => post.authorId !== accountId) : posts;
  const candidates = others.length ? others : posts;
  return candidates.map(post => ({ post, seenAt: byId.get(post.id)?.seenAt ?? 0, score: rank(post) }))
    .sort((a, b) => a.seenAt - b.seenAt || b.score - a.score || b.post.createdAt - a.post.createdAt)[0]?.post;
}
