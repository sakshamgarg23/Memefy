import { useLayoutEffect, useReducer, useRef } from 'react';
import type { Vote } from './community';

type Value = Vote | boolean;
interface Snapshot {
  value: Value;
  count?: number;
}
interface Change {
  path: string;
  accountId: string;
  baseline?: Value;
  desired: Value;
  write: (value: Value, signal: AbortSignal) => Promise<Snapshot>;
  onConfirmed?: (snapshot: Snapshot) => void;
  onError: (error: unknown, intended: Value) => void;
}
interface Pending extends Change {
  timer?: number;
  inFlight?: AbortController;
}

const tapWindowMs = 250;

export function useOptimisticReactions(accountId: string | undefined) {
  const pending = useRef(new Map<string, Pending>()).current;
  const confirmed = useRef(new Map<string, Snapshot & { accountId: string; revision: number }>()).current;
  const revision = useRef(0);
  const [, render] = useReducer((value: number) => value + 1, 0);

  function cancel(entry: Pending) {
    window.clearTimeout(entry.timer);
    entry.inFlight?.abort();
  }

  useLayoutEffect(() => {
    let changed = false;
    for (const [path, entry] of pending) {
      if (entry.accountId === accountId) continue;
      cancel(entry);
      pending.delete(path);
      changed = true;
    }
    for (const [path, entry] of confirmed) {
      if (entry.accountId !== accountId) confirmed.delete(path);
    }
    if (changed) render();
  }, [accountId, pending, confirmed]);

  useLayoutEffect(() => () => {
    for (const entry of pending.values()) cancel(entry);
    pending.clear();
    confirmed.clear();
  }, [pending, confirmed]);

  function schedule(entry: Pending) {
    if (entry.inFlight) return;
    window.clearTimeout(entry.timer);
    if (entry.baseline === entry.desired) pending.delete(entry.path);
    else entry.timer = window.setTimeout(() => void flush(entry), tapWindowMs);
  }

  async function flush(entry: Pending) {
    if (pending.get(entry.path) !== entry) return;
    const controller = new AbortController();
    const sent = entry.desired;
    entry.inFlight = controller;
    try {
      const result = await entry.write(sent, controller.signal);
      if (controller.signal.aborted) return;
      confirmed.set(entry.path, { ...result, accountId: entry.accountId, revision: ++revision.current });
      entry.onConfirmed?.(result);
      entry.baseline = result.value;
      entry.inFlight = undefined;
      if (entry.desired === sent) pending.delete(entry.path);
      else schedule(entry);
    } catch (error) {
      if (controller.signal.aborted) return;
      pending.delete(entry.path);
      entry.onError(error, entry.desired);
    }
    render();
  }

  function enqueue(change: Change) {
    let entry = pending.get(change.path);
    if (entry && entry.accountId !== change.accountId) {
      cancel(entry);
      entry = undefined;
    }
    if (entry) entry.desired = change.desired;
    else {
      entry = { ...change };
      pending.set(change.path, entry);
    }
    schedule(entry);
    render();
  }

  function optimistic<T extends Value>(path: string, fallback: T): T {
    const entry = pending.get(path);
    return entry && entry.accountId === accountId ? entry.desired as T : fallback;
  }

  function confirmedAfter(path: string, readRevision: number) {
    const entry = confirmed.get(path);
    return entry && entry.accountId === accountId && entry.revision > readRevision ? entry : undefined;
  }

  return { enqueue, optimistic, confirmedAfter, readRevision: () => revision.current };
}

export type OptimisticReactions = ReturnType<typeof useOptimisticReactions>;
