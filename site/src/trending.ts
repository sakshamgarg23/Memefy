import type { Post } from './community';

export function trendingScore(post: Post, now: number) {
  const age = now - post.createdAt;
  if (age < 0 || age > 7 * 86_400_000 || (post.score <= 0 && post.commentCount <= 0)) return 0;
  const engagement = Math.max(0, post.score) + 2 * post.commentCount;
  return Math.floor(engagement * 1000 / (2 + age / 3_600_000) ** 1.3);
}
