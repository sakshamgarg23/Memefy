import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const source = readFileSync(new URL('../src/surprise.ts', import.meta.url), 'utf8');
const javascript = stripTypeScriptTypes(source);
const { pickSurprise, trackSurprise } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);
const now = Date.now();
const cat = { id: 'cat', community: 'animals', kind: 'image', vote: 0, score: 3, commentCount: 0, createdAt: now };
const dog = { ...cat, id: 'dog' };
const office = { ...cat, id: 'office', community: 'work', score: 6 };

test('a save guides the next pick and removing it removes that preference', () => {
  assert.equal(pickSurprise([dog, office], [], now).id, 'office');
  const saved = trackSurprise([], cat, 'saved', now);
  assert.equal(pickSurprise([dog, office], saved, now).id, 'dog');
  const removed = trackSurprise(saved, cat, 'saved', now + 1, false);
  assert.equal(pickSurprise([dog, office], removed, now + 1).id, 'office');
});

test('surprises prefer posts outside the viewport and put recently shown picks last', () => {
  const posts = [office, dog, cat];
  assert.equal(pickSurprise(posts, [], now, { onScreen: new Set(['office']) }).id, 'dog');
  const shownDogs = trackSurprise([], dog, 'picked', now);
  const shownBoth = trackSurprise(shownDogs, cat, 'opened', now + 10);
  assert.equal(pickSurprise(posts, shownBoth, now + 10).id, 'office');
  const allSeen = trackSurprise(shownBoth, office, 'picked', now + 20);
  assert.equal(pickSurprise(posts, allSeen, now + 20).id, 'dog');
});

test('joining a community boosts relevant picks while keeping unseen posts first', () => {
  const posts = [dog, office];
  const joined = { joined: ['animals'] };
  assert.equal(pickSurprise(posts, [], now).id, 'office');
  assert.equal(pickSurprise(posts, [], now, joined).id, 'dog');
  const seen = trackSurprise([], dog, 'picked', now);
  assert.equal(pickSurprise(posts, seen, now, joined).id, 'office');
});
