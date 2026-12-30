import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const source = readFileSync(new URL('../src/profile-avatar.ts', import.meta.url), 'utf8');
const javascript = stripTypeScriptTypes(source);
const { avatarPackSize, profileAvatarStyle } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);

test('automatic avatars use every combination once before adding a series mark', () => {
  const styles = new Set();
  for (let id = 1; id <= avatarPackSize; id++) {
    const style = profileAvatarStyle(String(id));
    assert.equal(style.series, null);
    styles.add(JSON.stringify(style));
  }
  assert.equal(styles.size, avatarPackSize);
  assert.deepEqual(profileAvatarStyle(String(avatarPackSize + 1)), { ...profileAvatarStyle('1'), series: '1' });
  assert.deepEqual(profileAvatarStyle(String(2 * avatarPackSize + 1)), { ...profileAvatarStyle('1'), series: '2' });
});
