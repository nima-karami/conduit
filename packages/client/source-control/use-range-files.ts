import { type RefEndpoint, rangeKey } from '@conduit/workspace/git-range';
import type { DiffTruncation, FileDiffDTO, HostToWebview } from '@conduit/workspace/protocol';
import { useCallback, useSyncExternalStore } from 'react';
import { post, subscribe } from '../bridge';
import { evictOldest } from '../content-cache';

/**
 * Shared loader for a two-ref comparison's per-file diffs (spec 2026-06-29-review-changes-polish
 * item 4), keyed by `${sessionId}\0${rangeKey(base,head)}`. Mirrors {@link useCommitFiles} (one
 * settling message, cache by key, global subscription) and adds an error channel: a comparison
 * can fail on a bad/deleted ref, which the host reports as `{ error }` (distinct from a valid
 * empty comparison). `requestId` (monotonic, latest-wins) lets a Retry re-issue without a stale
 * earlier reply clobbering it.
 */

export type RangeFilesStatus = 'loading' | 'ready' | 'error';
export interface RangeFiles {
  status: RangeFilesStatus;
  files: FileDiffDTO[];
  truncated?: DiffTruncation;
  error?: string;
}

// A range's entry is every changed file's head+work text (up to 1000 files, plus image data URLs):
// ~100 MB for one vendor commit. Eight keeps back/forward browsing instant without holding a
// whole history's worth; entries a mounted view subscribes to are never evicted.
const CACHE_MAX = 8;

const LOADING: RangeFiles = { status: 'loading', files: [] };

const cache = new Map<string, RangeFiles>();
const listeners = new Map<string, Set<() => void>>();
const latestReq = new Map<string, number>();
let reqCounter = 0;
let wired = false;

const trim = () => evictOldest(cache, CACHE_MAX, (k) => (listeners.get(k)?.size ?? 0) > 0);

const keyFor = (sessionId: string, rk: string, repoRoot: string | undefined) =>
  `${sessionId}\0${rk}\0${repoRoot ?? ''}`;

function emit(key: string) {
  for (const l of listeners.get(key) ?? []) l();
}

function ensureWired() {
  if (wired) return;
  wired = true;
  subscribe((msg: HostToWebview) => {
    if (msg.type !== 'git:rangeDiffResult') return;
    const key = keyFor(msg.sessionId, msg.key, msg.repoRoot);
    // Latest-wins: drop a reply older than the newest request issued for this key.
    if ((latestReq.get(key) ?? 0) > msg.requestId) return;
    cache.delete(key);
    cache.set(
      key,
      msg.error
        ? { status: 'error', files: [], error: msg.error }
        : { status: 'ready', files: msg.files, truncated: msg.truncated },
    );
    trim();
    emit(key);
  });
}

function send(
  sessionId: string,
  base: RefEndpoint,
  head: RefEndpoint,
  key: string,
  repoRoot: string | undefined,
) {
  ensureWired();
  reqCounter += 1;
  latestReq.set(key, reqCounter);
  cache.delete(key);
  cache.set(key, LOADING);
  trim();
  post({
    type: 'git:rangeDiff',
    sessionId,
    base,
    head,
    requestId: reqCounter,
    ...(repoRoot ? { repoRoot } : {}),
  });
}

/** Re-issue a comparison (clears any error/ready entry); used by the Review error state's Retry. */
export function retryRangeDiff(
  sessionId: string,
  base: RefEndpoint,
  head: RefEndpoint,
  repoRoot?: string,
) {
  const key = keyFor(sessionId, rangeKey(base, head), repoRoot);
  send(sessionId, base, head, key, repoRoot);
  emit(key);
}

export function useRangeFiles(
  sessionId: string | undefined,
  base: RefEndpoint | undefined,
  head: RefEndpoint | undefined,
  repoRoot?: string,
): RangeFiles {
  const active = sessionId && base && head;
  const key = active ? keyFor(sessionId, rangeKey(base, head), repoRoot) : '';
  const subscribeFn = useCallback(
    (cb: () => void) => {
      if (!active) return () => {};
      if (!cache.has(key)) send(sessionId, base, head, key, repoRoot);
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
    [active, key, sessionId, base, head, repoRoot],
  );
  const getSnapshot = () => (key ? (cache.get(key) ?? LOADING) : LOADING);
  return useSyncExternalStore(subscribeFn, getSnapshot, getSnapshot);
}
