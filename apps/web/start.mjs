import { fileURLToPath } from 'node:url';

process.env.MEMEIFY_BUILD_DIR ??= fileURLToPath(new URL('./dist/', import.meta.url));
await import('../../site/server/start.mjs');
