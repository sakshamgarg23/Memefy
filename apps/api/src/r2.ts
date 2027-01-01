import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { detectMedia } from '../../../site/server/media.mjs';
import { HttpError } from './identity.js';

export const uploadLimit = 25 * 1024 * 1024;
export const uploadTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/webm'] as const;
export const uploadExtensions = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/webm': 'webm',
} as const;
type UploadType = typeof uploadTypes[number];

interface R2Settings { accountId: string; bucket: string; accessKeyId: string; secretAccessKey: string }

export function r2Storage(settings: R2Settings) {
  const { accountId, bucket, accessKeyId, secretAccessKey } = settings;
  const client = new S3Client({
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`, region: 'auto', forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 2,
  });
  const pending = (owner: string, name: string) => `pending/${owner}/${name}`;
  const published = (name: string) => `memes/${name}`;
  const io = () => ({ abortSignal: AbortSignal.timeout(10_000) });

  async function upload(owner: string, name: string, type: UploadType, size: number) {
    const key = pending(owner, name);
    const uploadUrl = await getSignedUrl(client, new PutObjectCommand({
      Bucket: bucket, Key: key, ContentType: type, ContentLength: size, IfNoneMatch: '*',
    }), { expiresIn: 300, signableHeaders: new Set(['content-type', 'content-length', 'if-none-match']) });
    return { uploadUrl, headers: { 'Content-Type': type, 'If-None-Match': '*' } };
  }

  async function publish(owner: string, name: string, type: UploadType) {
    const key = pending(owner, name);
    try {
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), io());
      if (!head.ContentLength || head.ContentLength > uploadLimit) throw new HttpError(413, 'Choose a file up to 25 MB.');
      if (!head.ETag || head.ContentType !== type) throw new HttpError(415, 'The upload format does not match the selected file.');
      const sample = await client.send(new GetObjectCommand({
        Bucket: bucket, Key: key, Range: 'bytes=0-255', IfMatch: head.ETag,
      }), io());
      const bytes = await sample.Body?.transformToByteArray();
      const format = bytes && detectMedia(Buffer.from(bytes));
      if (!format || format.ext !== uploadExtensions[type]) throw new HttpError(415, 'Use a supported image or video file.');
      await client.send(new CopyObjectCommand({
        Bucket: bucket, Key: published(name), CopySource: `${bucket}/${key}`, CopySourceIfMatch: head.ETag,
        MetadataDirective: 'REPLACE', ContentType: type, CacheControl: 'private, max-age=60',
      }), io());
      return format.kind;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (error instanceof HttpError) throw error;
      if (status === 404 || status === 412) throw new HttpError(409, 'The upload is unavailable. Upload the file again.');
      throw new HttpError(503, 'Media storage is temporarily unavailable. Try again.');
    }
  }

  async function download(name: string, head: boolean, attachment: boolean) {
    const object = { Bucket: bucket, Key: published(name) };
    const command = head ? new HeadObjectCommand(object) : new GetObjectCommand({
      ...object, ResponseContentDisposition: attachment ? `attachment; filename="${name}"` : undefined,
    });
    const playback = !head && !attachment && /\.(?:mp4|webm)$/.test(name);
    // Keep repeat reads on the same browser cache key without increasing the five-minute lifetime.
    const signingDate = !head && !attachment ? new Date(Math.floor(Date.now() / 60_000) * 60_000) : undefined;
    const url = await getSignedUrl(client, command, { expiresIn: 300, signingDate });
    return { url, playback };
  }

  async function readVideo(name: string) {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: published(name) }), io());
    if (!result.Body || !result.ContentLength || result.ContentLength > uploadLimit) {
      if (result.Body && 'destroy' in result.Body) result.Body.destroy();
      throw new Error('Invalid video source size.');
    }
    const bytes = await result.Body.transformToByteArray();
    if (bytes.byteLength !== result.ContentLength) throw new Error('Incomplete video source.');
    return bytes;
  }

  async function saveRendition(name: string, bytes: Buffer, type: 'video/mp4' | 'image/jpeg' | 'image/webp') {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: published(name), Body: bytes,
      ContentLength: bytes.length, ContentType: type, CacheControl: 'private, max-age=60' }), io());
  }

  async function removeRendition(name: string) {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: published(name) }), io());
  }

  return { upload, publish, download, readVideo, saveRendition, removeRendition };
}
