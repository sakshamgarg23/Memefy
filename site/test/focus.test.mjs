import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/focus.ts', import.meta.url), 'utf8');
const outputText = stripTypeScriptTypes(source);
const { readFocus, addFocusTime, localDay, DAILY_LIMIT_MS } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const now = new Date(2026, 11, 26, 14, 0).getTime();
const enabled = () => ({ ...readFocus(null, now), enabled: true });

test('fresh and malformed preferences give a bounded daily counter', () => {
  assert.equal(readFocus(null, now).enabled, false);
  assert.equal(readFocus({ enabled: 'yes', usedMs: -1, day: localDay(now) }, now).usedMs, 0);
  assert.equal(readFocus({ usedMs: Infinity, day: localDay(now) }, now).usedMs, 0);
  assert.equal(readFocus({ usedMs: DAILY_LIMIT_MS * 2, day: localDay(now) }, now).usedMs, DAILY_LIMIT_MS);
});

test('disabled focus preserves the daily total', () => {
  const state = { ...enabled(), enabled: false, usedMs: 40_000 };
  assert.equal(addFocusTime(state, now - 1000, now).usedMs, 40_000);
});

test('overlapping intervals from two tabs count once', () => {
  let state = addFocusTime(enabled(), now - 1000, now);
  state = addFocusTime(state, now - 1000, now);
  assert.equal(state.usedMs, 1000);
  state = addFocusTime(state, now - 500, now + 500);
  assert.equal(state.usedMs, 1500);
});

test('reloading preferences preserves both daily usage and the alert acknowledgement', () => {
  const state = { ...enabled(), usedMs: DAILY_LIMIT_MS, alerted: true };
  assert.deepEqual(readFocus(JSON.parse(JSON.stringify(state)), now), state);
});

test('local midnight resets usage and acknowledgement while preserving opt-in', () => {
  const tomorrow = new Date(2026, 11, 27, 0, 0, 1).getTime();
  const state = { ...enabled(), usedMs: DAILY_LIMIT_MS, alerted: true };
  const next = addFocusTime(state, tomorrow - 2000, tomorrow);
  assert.equal(next.enabled, true);
  assert.equal(next.alerted, false);
  assert.equal(next.usedMs, 1000);
  assert.equal(next.day, localDay(tomorrow));
});

test('the limit caps at two hours and toggling off keeps the total', () => {
  const state = addFocusTime({ ...enabled(), usedMs: DAILY_LIMIT_MS - 200 }, now - 1000, now);
  assert.equal(state.usedMs, DAILY_LIMIT_MS);
  const off = addFocusTime({ ...state, enabled: false }, now, now + 1000);
  assert.equal(off.usedMs, DAILY_LIMIT_MS);
});
