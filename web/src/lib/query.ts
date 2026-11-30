import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, describeError } from "@/lib/api";
import { toast } from "@/lib/toast";

const DEFAULT_STALE_MS = 15_000;
const MAX_ENTRIES = 64;

interface Entry<T = unknown> {
  value?: T;
  error?: string;
  signedOut: boolean;
  refreshing: boolean;
  updatedAt: number;
  seq: number;
  inflight?: Promise<void>;
  loader?: () => Promise<unknown>;
  staleMs?: number;
  listeners: Set<() => void>;
}

const cache = new Map<string, Entry>();
const EMPTY: Readonly<Entry> = { signedOut: false, refreshing: false, updatedAt: 0, seq: 0, listeners: new Set() };

function evictIfNeeded() {
  if (cache.size <= MAX_ENTRIES) return;
  for (const [key, entry] of cache) {
    if (entry.listeners.size === 0 && !entry.inflight) {
      cache.delete(key);
      if (cache.size <= MAX_ENTRIES) return;
    }
  }
}

function getOrCreate(key: string): Entry {
  let entry = cache.get(key);
  if (entry) {
    // Refresh LRU order on access
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }
  entry = { signedOut: false, refreshing: false, updatedAt: 0, seq: 0, listeners: new Set() };
  cache.set(key, entry);
  evictIfNeeded();
  return entry;
}

function notify(entry: Entry) {
  for (const listener of entry.listeners) listener();
}

function commit(key: string, entry: Entry) {
  if (cache.get(key) !== entry) return;
  // Clone snapshot fields into a new object reference so useSyncExternalStore sees changes
  const next: Entry = { ...entry };
  cache.set(key, next);
  notify(next);
}

function runFetch<T>(key: string, loader: () => Promise<T>, force: boolean, staleMs: number): Promise<void> {
  const entry = getOrCreate(key);
  entry.loader = loader;
  entry.staleMs = staleMs;
  if (!force && entry.inflight) return entry.inflight;
  if (!force && entry.value !== undefined && Date.now() - entry.updatedAt < staleMs) return Promise.resolve();

  const id = ++entry.seq;
  entry.refreshing = true;
  commit(key, entry);

  const promise = loader().then(
    (value) => {
      const current = cache.get(key);
      if (!current || current.seq !== id) return;
      current.value = value;
      current.error = undefined;
      current.signedOut = false;
      current.updatedAt = Date.now();
      current.refreshing = false;
      current.inflight = undefined;
      commit(key, current);
    },
    (cause: unknown) => {
      const current = cache.get(key);
      if (!current || current.seq !== id) return;
      current.signedOut = cause instanceof ApiError && cause.status === 401;
      if (cause instanceof ApiError && cause.status === 404) {
        current.value = undefined;
      }
      current.error = describeError(cause);
      current.refreshing = false;
      current.inflight = undefined;
      commit(key, current);
    },
  );

  const live = cache.get(key);
  if (live && live.seq === id) live.inflight = promise;
  return promise;
}

/** Prefetches a query into the shared SWR cache (e.g. on link hover/focus) without throwing. */
export function prefetchQuery<T>(key: string, loader: () => Promise<T>, staleMs = DEFAULT_STALE_MS): void {
  void runFetch(key, loader, false, staleMs);
}

/** Updates cached data in place for a key (e.g. after an optimistic or server-returned write). */
export function setQueryData<T>(key: string, next: T | ((prev: T | undefined) => T)): void {
  const entry = getOrCreate(key);
  entry.seq += 1;
  entry.inflight = undefined;
  entry.value = typeof next === "function" ? (next as (prev: T | undefined) => T)(entry.value as T | undefined) : next;
  entry.error = undefined;
  entry.signedOut = false;
  entry.updatedAt = Date.now();
  entry.refreshing = false;
  commit(key, entry);
}

/**
 * Marks cached queries matching `prefix` (or all queries when omitted) as stale.
 * Actively mounted subscribers immediately revalidate in the background.
 */
export function invalidateQuery(prefix?: string): void {
  const active: [string, () => Promise<unknown>, number][] = [];
  for (const [key, entry] of cache) {
    if (prefix && !key.startsWith(prefix)) continue;
    entry.updatedAt = 0;
    if (entry.listeners.size > 0 && entry.loader) {
      active.push([key, entry.loader, entry.staleMs ?? DEFAULT_STALE_MS]);
    }
  }
  for (const [key, loader, staleMs] of active) {
    void runFetch(key, loader, true, staleMs);
  }
}

/** Removes cached entries matching `prefix` (optionally sparing `exceptKey`) so deleted or suppressed records never render from cache. */
export function removeQuery(prefix: string, exceptKey?: string): void {
  const removed: Entry[] = [];
  const active: [string, () => Promise<unknown>, number][] = [];
  for (const [key, entry] of cache) {
    if (!key.startsWith(prefix) || key === exceptKey) continue;
    if (entry.listeners.size > 0 && entry.loader) {
      entry.value = undefined;
      entry.updatedAt = 0;
      entry.seq += 1;
      entry.inflight = undefined;
      commit(key, entry);
      active.push([key, entry.loader, entry.staleMs ?? DEFAULT_STALE_MS]);
    } else {
      cache.delete(key);
      removed.push(entry);
    }
  }
  for (const entry of removed) notify(entry);
  for (const [key, loader, staleMs] of active) {
    void runFetch(key, loader, true, staleMs);
  }
}

/** Clears the entire client query cache (call on sign-out or session reset). */
export function clearQueryCache(): void {
  const entries = [...cache.values()];
  cache.clear();
  for (const entry of entries) notify(entry);
}

/**
 * Stale-while-revalidate query hook with in-flight deduplication, out-of-order response protection,
 * bounded LRU eviction, and 401 session-expiry detection.
 */
export function useQuery<T>(key: string, loader: () => Promise<T>, options?: { staleMs?: number; keepPreviousData?: boolean }) {
  const staleMs = options?.staleMs ?? DEFAULT_STALE_MS;
  const keepPreviousData = options?.keepPreviousData ?? false;
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const previousRef = useRef<T | undefined>(undefined);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const entry = getOrCreate(key);
      entry.listeners.add(onStoreChange);
      return () => {
        cache.get(key)?.listeners.delete(onStoreChange);
      };
    },
    [key],
  );

  const getSnapshot = useCallback(() => cache.get(key) ?? EMPTY, [key]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (snapshot.value !== undefined) previousRef.current = snapshot.value as T;

  useEffect(() => {
    void runFetch(key, () => loaderRef.current(), false, staleMs);
  }, [key, staleMs]);

  const reload = useCallback(() => runFetch(key, () => loaderRef.current(), true, staleMs), [key, staleMs]);

  const setValue = useCallback(
    (next: T | ((prev: T | undefined) => T)) => {
      setQueryData(key, next);
    },
    [key],
  );

  return {
    value: snapshot.value !== undefined ? (snapshot.value as T) : keepPreviousData ? previousRef.current : undefined,
    error: snapshot.error,
    signedOut: snapshot.signedOut,
    refreshing: snapshot.refreshing,
    reload,
    setValue,
  };
}

export interface ActionOptions<R> {
  toastId?: string;
  success?: string | ((result: R) => string | undefined);
  invalidate?: string[];
  onSuccess?: (result: R) => void | Promise<void>;
}

/** Standardizes async UI mutations: tracks busy/error state, emits subtle toasts, and invalidates affected cache keys. */
export function useAction<Args extends unknown[], R>(fn: (...args: Args) => Promise<R>, options: ActionOptions<R> = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const optRef = useRef(options);
  optRef.current = options;

  const run = useCallback(async (...args: Args): Promise<R | undefined> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await fnRef.current(...args);
      const opts = optRef.current;
      if (opts.invalidate) {
        for (const prefix of opts.invalidate) invalidateQuery(prefix);
      }
      if (opts.onSuccess) await opts.onSuccess(result);
      const msg = typeof opts.success === "function" ? opts.success(result) : opts.success;
      if (msg) toast.success(msg, opts.toastId ? { id: opts.toastId } : undefined);
      return result;
    } catch (cause) {
      const msg = describeError(cause);
      setError(msg);
      toast.error(msg, optRef.current.toastId ? { id: optRef.current.toastId } : undefined);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);

  return { run, busy, error, setError };
}

/** Internal hooks for pure-Node invariant tests (not used by application code). */
export const __testing = {
  runFetch,
  snapshot: (key: string) => cache.get(key),
  size: () => cache.size,
};
