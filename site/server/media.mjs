import { createReadStream, statSync } from 'node:fs';

const signatures = [
  { ext: 'jpg', kind: 'image', valid: (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  { ext: 'png', kind: 'image', valid: (bytes) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  { ext: 'gif', kind: 'image', valid: (bytes) => /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6)) },
  { ext: 'webp', kind: 'image', valid: (bytes) => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' },
  { ext: 'mp4', kind: 'video', valid: (bytes) => bytes.toString('ascii', 4, 8) === 'ftyp' && !['avif', 'avis', 'heic', 'heix', 'mif1', 'qt  '].includes(bytes.toString('ascii', 8, 12)) },
  { ext: 'webm', kind: 'video', valid: (bytes) => bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && bytes.subarray(0, 256).includes('webm') },
];

export const contentTypes = {
  jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm', html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8', xml: 'application/xml; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
};

export function detectMedia(bytes) {
  return bytes.length > 12 ? signatures.find(({ valid }) => valid(bytes)) : undefined;
}

function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end };
}

export function sendFile(request, response, path, type, cache = 'no-cache') {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return false;

  const size = stat.size;
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
  };
  const range = request.headers.range ? byteRange(request.headers.range, size) : undefined;
  if (range === null) {
    response.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` }).end();
    return true;
  }
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
  headers['Content-Length'] = range ? range.end - range.start + 1 : size;
  response.writeHead(range ? 206 : 200, headers);
  if (request.method === 'HEAD') response.end();
  else {
    const stream = createReadStream(path, range ?? {});
    stream.on('error', () => response.destroy());
    response.once('close', () => stream.destroy());
    stream.pipe(response);
  }
  return true;
}
