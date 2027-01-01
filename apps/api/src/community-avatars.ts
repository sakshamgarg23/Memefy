import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { FastifyReply } from 'fastify';
import { communityStickers } from '../../../site/shared/media-catalog.mjs';
import { detectMedia } from '../../../site/server/media.mjs';
import { z } from 'zod';
import { HttpError } from './identity.js';
import type { r2Storage } from './r2.js';

const photoLimit = 2 * 1024 * 1024;
export const avatarBodyLimit = photoLimit + 32_768;
export const avatarChoice = z.string().refine(value => communityStickers.some(({ id }) => value === 'sticker:' + id)).nullable().optional();

export function avatarFields(body: unknown) {
  if (!(body instanceof FormData)) return { body, photo: undefined };
  const { photo, ...fields } = Object.fromEntries(body);
  if (!(photo instanceof File)) throw new HttpError(400, 'Choose an image for the community.');
  return { body: fields, photo };
}

export function communityAvatars(dataDir: string, r2: ReturnType<typeof r2Storage> | undefined, localUploads: boolean) {
  const directory = join(dataDir, 'community-avatars');
  async function upload(file: File) {
    if (!r2 && !localUploads) throw new HttpError(503, 'Community photo uploads are unavailable.');
    if (!file.size || file.size > photoLimit) throw new HttpError(413, 'Choose an image up to 2 MB.');
    const source = Buffer.from(await file.arrayBuffer());
    const format = detectMedia(source)?.ext;
    if (format !== 'jpg' && format !== 'png' && format !== 'webp') throw new HttpError(415, 'Choose a JPG, PNG or WebP image.');
    let encoded: Buffer;
    try {
      encoded = await sharp(source, { limitInputPixels: 20_000_000, failOn: 'error' }).rotate()
        .resize(192, 192, { fit: 'cover' }).webp({ quality: 82 }).timeout({ seconds: 4 }).toBuffer();
    } catch { throw new HttpError(415, 'Could not read this image. Try another JPG, PNG or WebP.'); }
    const id = randomUUID();
    const name = id + '.webp';
    if (r2) await r2.saveRendition(name, encoded, 'image/webp');
    else {
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, name), encoded, { flag: 'wx' });
    }
    return 'photo:' + id;
  }

  async function remove(avatar: string | null | undefined) {
    if (!avatar?.startsWith('photo:')) return;
    const name = avatar.slice(6) + '.webp';
    if (r2) await r2.removeRendition(name);
    else await rm(join(directory, name), { force: true });
  }

  async function serve(id: string, head: boolean, reply: FastifyReply) {
    const name = id + '.webp';
    if (r2) {
      const delivery = await r2.download(name, head, false);
      return reply.header('Vercel-CDN-Cache-Control', 'public, s-maxage=20')
        .header('Referrer-Policy', 'no-referrer').redirect(delivery.url);
    }
    const file = await readFile(join(directory, name)).catch(() => null);
    if (!file) throw new HttpError(404, 'Community image not found.');
    return reply.header('Cache-Control', 'public, max-age=60').header('X-Content-Type-Options', 'nosniff')
      .type('image/webp').send(file);
  }

  return { upload, remove, serve };
}
