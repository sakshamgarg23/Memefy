import { performance } from 'node:perf_hooks';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:8080');
const clients = Number(process.argv[3] ?? 50);
const seconds = Number(process.argv[4] ?? 10);
if (!['http:', 'https:'].includes(base.protocol) || !Number.isInteger(clients) || clients < 1 || clients > 100
  || !Number.isInteger(seconds) || seconds < 1 || seconds > 60) {
  throw new Error('Usage: node scripts/load-feed.mjs <site URL> <clients 1–100> <seconds 1–60>');
}

const paths = ['/api/posts', '/api/posts?order=new', '/api/posts?category=animals', '/api/posts?kind=video', '/api/posts?q=school'];
const samples = [];
const errors = new Map();
const start = performance.now();
const end = start + seconds * 1000;

async function client(id) {
  let step = id;
  let cursor;
  while (performance.now() < end) {
    const path = step % 6 === 5 && cursor
      ? `${paths[1]}&cursor=${encodeURIComponent(cursor)}` : paths[step % paths.length];
    const requestStart = performance.now();
    try {
      const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(5000) });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.posts) || data.posts.length > 20) throw new Error(`HTTP ${response.status} or invalid page`);
      if (path === paths[1]) cursor = data.nextCursor;
      samples.push(performance.now() - requestStart);
    } catch (error) {
      errors.set(error.message, (errors.get(error.message) ?? 0) + 1);
    }
    step++;
  }
}

await Promise.all(Array.from({ length: clients }, (_, id) => client(id)));
const elapsed = (performance.now() - start) / 1000;
const percentile = (rank) => samples.length ? Math.round(samples[Math.ceil(rank * samples.length) - 1]) : null;
samples.sort((a, b) => a - b);
const failures = [...errors.values()].reduce((total, count) => total + count, 0);
const total = samples.length + failures;
const p95 = percentile(0.95);
console.log(JSON.stringify({ clients, total, failures, errors: Object.fromEntries(errors), requestsPerSecond: Math.round(total / elapsed),
  p50Ms: percentile(0.5), p95Ms: p95, p99Ms: percentile(0.99) }));
if (total === 0 || failures / total > 0.01 || p95 === null || p95 > 300) process.exitCode = 1;
