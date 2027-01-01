import { useCallback, useEffect, useRef } from 'react';
import { request } from './community';

type View = [string, number];
const guestKey = 'memeify:home-views:guest';
const accountKey = (id: string) => 'memeify:home-views:' + id;
const maxHistory = 10_000;
const memory = new Map<string, View[]>();
const syncing = new Map<string, Promise<void>>();

function read(key: string): View[] {
  if (memory.has(key)) return memory.get(key)!;
  try {
    const records: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(records) ? records.filter((event): event is View => Array.isArray(event)
      && event.length === 2 && /^[a-z0-9-]{1,96}$/.test(event[0])
      && Number.isSafeInteger(event[1]) && event[1] > 0).slice(-maxHistory) : [];
  } catch { return []; }
}

function write(key: string, events: View[]) {
  try {
    if (events.length) localStorage.setItem(key, JSON.stringify(events));
    else localStorage.removeItem(key);
    memory.delete(key);
  } catch { memory.set(key, events); }
}

export const guestViews = () => read(guestKey);

export function syncHomeViews(id?: string): Promise<void> {
  if (!id) return Promise.resolve();
  const current = syncing.get(id);
  if (current) return current;
  const key = accountKey(id);
  const pending = new Map<string, number>();
  for (const [post, time] of [...guestViews(), ...read(key)]) pending.set(post, Math.max(time, pending.get(post) ?? 0));
  if (!pending.size) return Promise.resolve();
  const views = [...pending].slice(0, maxHistory);
  const sent = new Map(views);
  const body = JSON.stringify({ accountId: id, views });
  const sync = request('/api/home/impressions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Memeify-Request': '1' },
    body,
    keepalive: body.length < 48_000,
  }).then(() => {
    for (const source of [guestKey, key]) {
      write(source, read(source).filter(([post, time]) => time > (sent.get(post) ?? 0)));
    }
  }).finally(() => syncing.delete(id));
  syncing.set(id, sync);
  return sync;
}

export function useHomeImpressions(ready: boolean, id?: string) {
  const targets = useRef(new Set<HTMLElement>());
  const tracking = useRef<{ observe: (node: HTMLElement) => void; remove: (node: HTMLElement) => void } | undefined>(undefined);
  const accountViews = useRef<{ id?: string; last: Map<string, number> }>({ last: new Map() });

  const ref = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    targets.current.add(node);
    tracking.current?.observe(node);
    return () => {
      tracking.current?.remove(node);
      targets.current.delete(node);
    };
  }, []);

  useEffect(() => {
    if (!ready || !('IntersectionObserver' in window)) return;
    if (accountViews.current.id !== id) accountViews.current = { id, last: new Map() };
    const timers = new Map<Element, number>();
    let batch: number | undefined;
    const flush = () => {
      window.clearTimeout(batch);
      batch = undefined;
      void syncHomeViews(id).catch(() => {});
    };
    const cancel = (target: Element) => {
      window.clearTimeout(timers.get(target));
      timers.delete(target);
    };

    function update(entries: IntersectionObserverEntry[]) {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (document.hidden || !targets.current.has(target) || entry.intersectionRatio < .5) {
          cancel(target);
          continue;
        }
        if (timers.has(target)) continue;
        const since = performance.now() - entry.time;
        const timer = window.setTimeout(() => {
          update(observer.takeRecords());
          if (timers.get(target) !== timer) return;
          timers.delete(target);
          const post = target.dataset.postImpression;
          if (!post || document.hidden || !target.isConnected) return;
          const now = Date.now();
          const { last } = accountViews.current;
          if (now - (last.get(post) ?? 0) < 60_000) return;
          last.set(post, now);
          const key = id ? accountKey(id) : guestKey;
          const event: View = [post, now];
          write(key, [...read(key).filter(([previous]) => previous !== post), event].slice(-maxHistory));
          if (id && batch === undefined) batch = window.setTimeout(flush, 3_000);
        }, Math.max(0, 1000 - since));
        timers.set(target, timer);
      }
    }

    const observer = new IntersectionObserver(update, { threshold: .5 });
    const visibility = () => {
      observer.disconnect();
      observer.takeRecords();
      for (const target of timers.keys()) cancel(target);
      if (document.hidden) flush();
      else targets.current.forEach(target => observer.observe(target));
    };
    tracking.current = { observe: node => observer.observe(node), remove: node => {
      observer.unobserve(node);
      cancel(node);
    } };
    visibility();
    flush();
    const retry = id ? window.setInterval(flush, 15_000) : undefined;
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', flush);
    window.addEventListener('online', flush);
    return () => {
      tracking.current = undefined;
      observer.disconnect();
      for (const target of timers.keys()) cancel(target);
      flush();
      window.clearInterval(retry);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('online', flush);
    };
  }, [id, ready]);

  return ref;
}
