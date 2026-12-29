import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const source = readFileSync(new URL('../src/trending.ts', import.meta.url), 'utf8');
const javascript = stripTypeScriptTypes(source);
const { trendingScore } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);
const now = Date.now();
const sample = { score: 10, commentCount: 0, createdAt: now - 3_600_000 };

test('a recent post can trend above an older post with more Moxies', () => {
  assert.ok(trendingScore(sample, now) > trendingScore({ ...sample, score: 500, createdAt: now - 6 * 86_400_000 }, now));
});

test('comments contribute to trending and future, old, or inactive posts are excluded', () => {
  assert.ok(trendingScore({ ...sample, commentCount: 3 }, now) > trendingScore(sample, now));
  assert.equal(trendingScore({ ...sample, score: 0 }, now), 0);
  assert.equal(trendingScore({ ...sample, createdAt: now + 1 }, now), 0);
  assert.equal(trendingScore({ ...sample, createdAt: now - 7 * 86_400_000 - 1 }, now), 0);
  assert.ok(trendingScore({ ...sample, createdAt: now - 7 * 86_400_000 }, now) > 0);
});
