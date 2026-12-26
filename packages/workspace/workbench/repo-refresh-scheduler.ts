import type { DirtyKind } from './repo-path-map';

// Per-repo refresh pacing: settle, cooldown with a guaranteed trailing run, single-flight per key,
// a host-wide cap and visibility parking. Semantics: docs/plans/2026-10-16-multi-repo-tracking.plan.md
// (Contracts, repo-refresh-scheduler); the tuning is locked by docs/specs/2026-10-16-multi-repo-tracking.md §3.

export const REFRESH_SETTLE_MS = 300;
// Not 1000: lag under continuous writes is ~U(0, cooldown) + status time (spec §13).
export const REFRESH_COOLDOWN_MS = 800;
export const BACKGROUND_COOLDOWN_MS = 10_000;
export const REFRESH_CONCURRENCY = 4;

export interface PendingKinds {
  meta: boolean;
  tree: boolean;
}

export interface RefreshSchedulerDeps {
  run(key: string, kinds: PendingKinds): Promise<void>;
  /** Some visible session contains this repo (union rule). */
  eligible(key: string): boolean;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface MarkOptions {
  /** Skip settle+cooldown (explicit action, line-demand upgrade, first fill). */
  immediate?: boolean;
  /** Lower runs first among ready jobs; default 0. First fill passes its rank. */
  priority?: number;
  /** Runs while ineligible; while ineligible its cooldown is BACKGROUND_COOLDOWN_MS (spec 2026-11-03-demand-driven-resources §3.4). */
  background?: boolean;
}

export interface BackgroundRefreshState {
  eligibleAt: number | null;
  pending: boolean;
  running: boolean;
}

export interface RefreshScheduler {
  mark(key: string, kind: DirtyKind, opts?: MarkOptions): void;
  backgroundState(key: string): BackgroundRefreshState;
  /** Eligibility may have changed; parked-dirty keys that are now eligible get armed. */
  reconsider(): void;
  forget(key: string): void;
  stop(): void;
}

interface Entry {
  pending: PendingKinds | undefined;
  background: boolean;
  immediate: boolean;
  priority: number;
  timer: unknown;
  armed: boolean;
  parked: boolean;
  queued: number | undefined;
  /** Kept after the run so a later mark still honours the cooldown. */
  lastStart: number;
}

export function createRefreshScheduler(deps: RefreshSchedulerDeps): RefreshScheduler {
  const entries = new Map<string, Entry>();
  const queue = new Set<string>();
  // By key, not entry: a run outlives forget(), and a re-marked key must still wait for it.
  const running = new Set<string>();
  let inFlight = 0;
  let backgroundInFlight = 0;
  let enqueueSeq = 0;
  let stopped = false;

  const disarm = (e: Entry) => {
    if (!e.armed) return;
    deps.clearTimer(e.timer);
    e.armed = false;
    e.timer = undefined;
  };

  const arm = (key: string, e: Entry, delay: number) => {
    e.armed = true;
    e.timer = deps.setTimer(() => {
      e.armed = false;
      e.timer = undefined;
      fire(key, e);
    }, delay);
  };

  const cooldownFor = (key: string, e: Entry) =>
    e.background && !deps.eligible(key) ? BACKGROUND_COOLDOWN_MS : REFRESH_COOLDOWN_MS;

  const armAfterSettle = (key: string, e: Entry) => {
    const now = deps.now();
    const at = e.immediate
      ? now
      : Math.max(now + REFRESH_SETTLE_MS, e.lastStart + cooldownFor(key, e));
    arm(key, e, at - now);
  };

  // Visibility can change after a timer was armed or a slot was queued (spec §3.4).
  const deferCooldown = (key: string, e: Entry) => {
    const remaining = e.immediate ? 0 : e.lastStart + cooldownFor(key, e) - deps.now();
    if (remaining <= 0) return false;
    arm(key, e, remaining);
    return true;
  };

  const fire = (key: string, e: Entry) => {
    if (entries.get(key) !== e || !e.pending) return;
    if (!deps.eligible(key) && !e.background) {
      e.parked = true;
      e.immediate = false;
      return;
    }
    if (deferCooldown(key, e)) return;
    e.queued = enqueueSeq++;
    queue.add(key);
    drain();
  };

  const nextReady = (): string | undefined => {
    let best: string | undefined;
    let bestEntry: Entry | undefined;
    for (const key of queue) {
      const e = entries.get(key);
      if (!e || e.queued === undefined) continue;
      // Keep shown work responsive while hidden git calls are in flight.
      if (e.background && !deps.eligible(key) && backgroundInFlight >= REFRESH_CONCURRENCY - 1)
        continue;
      if (
        !bestEntry ||
        e.priority < bestEntry.priority ||
        (e.priority === bestEntry.priority && e.queued < (bestEntry.queued ?? 0))
      ) {
        best = key;
        bestEntry = e;
      }
    }
    return best;
  };

  const drain = () => {
    while (!stopped && inFlight < REFRESH_CONCURRENCY) {
      const key = nextReady();
      if (key === undefined) return;
      queue.delete(key);
      const e = entries.get(key);
      if (!e?.pending) continue;
      e.queued = undefined;
      if (!deps.eligible(key) && !e.background) {
        e.parked = true;
        e.immediate = false;
        continue;
      }
      if (deferCooldown(key, e)) continue;
      start(key, e, e.pending);
    }
  };

  const start = (key: string, e: Entry, kinds: PendingKinds) => {
    const background = e.background && !deps.eligible(key);
    e.pending = undefined;
    e.background = false;
    e.immediate = false;
    e.priority = Number.POSITIVE_INFINITY;
    e.lastStart = deps.now();
    running.add(key);
    inFlight++;
    if (background) backgroundInFlight++;
    const done = () => {
      inFlight--;
      if (background) backgroundInFlight--;
      running.delete(key);
      const cur = entries.get(key);
      if (!stopped && cur?.pending && !cur.armed && cur.queued === undefined)
        armAfterSettle(key, cur);
      drain();
    };
    // A rejection is the caller's to log (plan Contracts: "logged by the caller"); here it only
    // has to free the key and the slot.
    deps.run(key, kinds).then(done, done);
  };

  return {
    backgroundState(key) {
      const entry = entries.get(key);
      const lastStart = entry?.lastStart ?? Number.NEGATIVE_INFINITY;
      return {
        eligibleAt: Number.isFinite(lastStart) ? lastStart + BACKGROUND_COOLDOWN_MS : null,
        // Parked work cannot start on its own while the repo is hidden.
        pending: entry?.pending !== undefined && !entry.parked,
        running: running.has(key),
      };
    },
    mark(key, kind, opts = {}) {
      if (stopped) return;
      let e = entries.get(key);
      if (!e) {
        e = {
          pending: undefined,
          background: false,
          immediate: false,
          priority: Number.POSITIVE_INFINITY,
          timer: undefined,
          armed: false,
          parked: false,
          queued: undefined,
          lastStart: Number.NEGATIVE_INFINITY,
        };
        entries.set(key, e);
      }
      e.pending = { meta: false, tree: false, ...e.pending, [kind]: true };
      e.priority = Math.min(e.priority, opts.priority ?? 0);
      if (opts.immediate) e.immediate = true;
      if (opts.background) e.background = true;
      if (running.has(key) || e.queued !== undefined) return;
      if (e.armed) {
        if (!opts.immediate) return;
        disarm(e);
      }
      e.parked = false;
      armAfterSettle(key, e);
    },
    reconsider() {
      if (stopped) return;
      for (const [key, e] of entries) {
        if (!e.pending || !deps.eligible(key)) continue;
        if (e.armed && e.background) disarm(e);
        else if (!e.parked) continue;
        e.parked = false;
        // Shown demand must not retain the background cooldown (spec §3.4), and the show catch-up's
        // immediate mark must not wait out even the normal one (spec §3.5 freshness target).
        arm(key, e, e.immediate ? 0 : Math.max(0, e.lastStart + REFRESH_COOLDOWN_MS - deps.now()));
      }
      drain();
    },
    forget(key) {
      const e = entries.get(key);
      if (!e) return;
      disarm(e);
      queue.delete(key);
      entries.delete(key);
    },
    stop() {
      stopped = true;
      for (const e of entries.values()) disarm(e);
      entries.clear();
      queue.clear();
    },
  };
}
