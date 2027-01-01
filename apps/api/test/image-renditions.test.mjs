import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import { imageRenditions } from '../dist/image-renditions.js';

test('responsive images preserve proportions, cap resolution and retain a high-quality source', async () => {
  const original = await sharp({ create: { width: 1800, height: 1200, channels: 3, background: '#fff' } })
    .composite([{ input: Buffer.from('<svg width="1800" height="1200"><text x="60" y="120" font-size="90">Readable meme text</text></svg>') }]).png().toBuffer();
  const result = await imageRenditions(original);
  assert.equal(result.width, 1800);
  assert.equal(result.height, 1200);
  assert.deepEqual(result.variants.map(image => image.width), [480, 800, 1200]);
  for (const image of result.variants) {
    const metadata = await sharp(image.bytes).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.width, image.width);
    assert.equal(metadata.height, image.height);
    assert.ok(Math.abs(image.width / image.height - 1.5) < .01);
  }
  const small = await imageRenditions(await sharp({ create: { width: 200, height: 100, channels: 3, background: '#fff' } }).png().toBuffer());
  assert.deepEqual(small.variants.map(image => image.width), [200]);
});

test('already compact originals are kept when re-encoding would increase download size', async () => {
  const original = await sharp(randomBytes(240 * 160 * 3), { raw: { width: 240, height: 160, channels: 3 } }).jpeg({ quality: 20 }).toBuffer();
  const result = await imageRenditions(original);
  assert.deepEqual(result.variants, []);
});

test('animated sources are detected and never flattened into static responsive images', async () => {
  const animated = Buffer.from('47494638396101000100800000000000ffffff'
    + '21f904000a0000002c0000000001000100000202440100'
    + '21f904000a0000002c00000000010001000002024c01003b', 'hex');
  const result = await imageRenditions(animated);
  assert.equal(result.animated, true);
  assert.equal(result.height, 1);
  assert.deepEqual(result.variants, []);
});
