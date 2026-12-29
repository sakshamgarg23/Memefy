import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const localEnv = new URL('../../.env', import.meta.url);

export function readKlipyAppKey() {
  if (process.env.KLIPY_APP_KEY !== undefined) return process.env.KLIPY_APP_KEY.trim() || null;
  try {
    return parseEnv(readFileSync(localEnv, 'utf8')).KLIPY_APP_KEY?.trim() || null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
