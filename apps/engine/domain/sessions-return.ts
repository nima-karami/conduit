import { readFileSync } from 'node:fs';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import {
  judgePersistedVersion,
  SERVER_FILE_VERSION,
} from '@conduit/workspace/contracts/session-identity';
import type { RuntimeEvent } from '@conduit/workspace/contracts/terminal-runtime';

/** A computer that shuts down ends the terminals first: nothing may be started into that. */
export const SETTLE_MS = 5_000;
/** Lost again this soon after it came back, a session waits for a person. */
export const AGAIN_MS = 15 * 60_000;
/**
 * A computer that shuts down asks each program to end, which then looks as if it had quit by itself. An end counts as
 * that only once the engine has outlived it by longer than a shutdown takes (systemd gives a program 90 s).
 */
export const OUTLIVED_MS = 120_000;
/** One session that never answers may not hold up the ones after it. */
export const START_MS = 60_000;

const FILE = 'sessions-return.json';

type Exit = Extract<RuntimeEvent, { type: 'exit' }>;
const LOST = new Set(['lost', 'holder_lost', 'stopped_by_restart', 'host_shutdown', 'server_stop']);
const BY_ITSELF = new Set(['exited', 'signaled']);

interface Stored {
  /** Still to bring back. */
  waiting: string[];
  /** When Conduit last started a session by itself. */
  started: Record<string, number>;
  /** Ended by itself, at this time, and the engine has not outlived it yet. */
  ended: Record<string, number>;
  /** The terminal holder that this engine or the one before it last saw. */
  holder?: string;
}

export interface ReturnDeps {
  file: string;
  enabled(): boolean;
  /** Whether it can be started without running anything again that a person did not ask for. */
  canReturn(id: string): boolean;
  /** The one to start first of those that wait. */
  first(ids: readonly string[]): string;
  /** Resolves once its terminal is up, or was refused. */
  start(id: string): Promise<unknown>;
  /** Nothing starts by itself any more: the engine is stopping. */
  stopping(): boolean;
  /** Sessions that someone stopped together, although the engine may not have seen them end. */
  stopped: Iterable<string>;
  clearStopNote?(): boolean;
  saveFailed(error: unknown): void;
  startFailed(id: string, error: unknown): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const times = (v: unknown): Record<string, number> =>
  isRecord(v)
    ? Object.fromEntries(
        Object.entries(v).filter((e): e is [string, number] => typeof e[1] === 'number'),
      )
    : {};

function load(file: string): Stored & { writable: boolean } {
  const none = { waiting: [], started: {}, ended: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ...none, writable: true };
  }
  if (!isRecord(raw)) return { ...none, writable: true };
  const judged = judgePersistedVersion(FILE, raw.version);
  if (judged !== 'read') return { ...none, writable: judged !== 'newer' };
  return {
    waiting: Array.isArray(raw.waiting)
      ? raw.waiting.filter((id): id is string => typeof id === 'string')
      : [],
    started: times(raw.started),
    ended: times(raw.ended),
    ...(typeof raw.holder === 'string' ? { holder: raw.holder } : {}),
    writable: true,
  };
}

/** Starts the sessions again, one after another, that ran when their terminals were lost. */
export function createSessionsReturn(deps: ReturnDeps) {
  const { writable, ...state }: Stored & { writable: boolean } = load(deps.file);
  const stopped = new Set(deps.stopped);
  const waitingBeforeStop = state.waiting.length;
  state.waiting = state.waiting.filter((id) => !stopped.has(id));
  let stoppedCleanupPending =
    state.waiting.length !== waitingBeforeStop || [...stopped].some((id) => id in state.ended);
  for (const id of stopped) delete state.ended[id];
  const starting = new Set<string>();
  const outlived = new Map<string, ReturnType<typeof setTimeout>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let known = false;
  let disposed = false;
  let clearStopNote = deps.clearStopNote;

  function clearSavedStopNote() {
    if (known && clearStopNote?.()) clearStopNote = undefined;
  }

  function save() {
    if (!writable) {
      clearSavedStopNote();
      return;
    }
    const now = Date.now();
    for (const [id, at] of Object.entries(state.started))
      if (now - at >= AGAIN_MS) delete state.started[id];
    try {
      atomicWriteFileSync(
        deps.file,
        `${JSON.stringify({ version: SERVER_FILE_VERSION[FILE], ...state })}\n`,
      );
    } catch (error) {
      deps.saveFailed(error);
      return;
    }
    stoppedCleanupPending = false;
    clearSavedStopNote();
  }

  function dropEnded(id: string) {
    clearTimeout(outlived.get(id));
    outlived.delete(id);
    if (!(id in state.ended)) return false;
    delete state.ended[id];
    return true;
  }

  function dropWaiting(id: string) {
    const at = state.waiting.indexOf(id);
    if (at >= 0) state.waiting.splice(at, 1);
    return at >= 0;
  }

  function lose(id: string): boolean {
    dropEnded(id);
    if (state.waiting.includes(id)) return true;
    const last = state.started[id];
    const again = last !== undefined && Date.now() - last < AGAIN_MS;
    if (again || stopped.has(id) || !deps.enabled() || !deps.canReturn(id)) return false;
    state.waiting.push(id);
    return true;
  }

  function soon() {
    if (!known || disposed || running || timer || !state.waiting.length) return;
    timer = setTimeout(() => {
      timer = undefined;
      void bringBack();
    }, SETTLE_MS);
    timer.unref();
  }

  async function bringBack() {
    running = true;
    while (state.waiting.length && !disposed && !deps.stopping()) {
      if (!deps.enabled()) {
        state.waiting = [];
        save();
        break;
      }
      const id = deps.first(state.waiting);
      dropWaiting(id);
      const can = deps.canReturn(id);
      // Before the start: one that takes everything down with it must not be started again.
      if (can) state.started[id] = Date.now();
      save();
      if (!can) continue;
      starting.add(id);
      let late: ReturnType<typeof setTimeout> | undefined;
      const started = deps
        .start(id)
        .catch((error: unknown) => deps.startFailed(id, error))
        .finally(() => starting.delete(id));
      await Promise.race([
        started,
        new Promise((resolve) => {
          late = setTimeout(resolve, START_MS);
          late.unref();
        }),
      ]);
      clearTimeout(late);
    }
    running = false;
    soon();
  }

  return {
    /** Whether this one comes back by itself. */
    exit(id: string, e: Pick<Exit, 'reason' | 'cause'>): boolean {
      const word = e.cause ?? e.reason;
      if (e.reason === 'lost' || LOST.has(word)) {
        const back = lose(id);
        save();
        soon();
        return back;
      }
      const waited = dropWaiting(id);
      const before = dropEnded(id);
      if (BY_ITSELF.has(word) && !stopped.has(id)) {
        state.ended[id] = Date.now();
        const over = setTimeout(() => {
          if (dropEnded(id)) save();
        }, OUTLIVED_MS);
        over.unref();
        outlived.set(id, over);
        save();
      } else if (waited || before) save();
      return false;
    },
    /** It has a terminal. `resumed`: the one it had before this engine started. */
    running(id: string, resumed: boolean) {
      stopped.delete(id);
      const changed = [dropWaiting(id), dropEnded(id)].includes(true);
      const byPerson = !resumed && !starting.has(id) && id in state.started;
      if (byPerson) delete state.started[id];
      if (changed || byPerson || clearStopNote) save();
    },
    closed(id: string) {
      const had = [dropWaiting(id), dropEnded(id), id in state.started].includes(true);
      delete state.started[id];
      if (had) save();
    },
    /** With another holder every terminal of the one before is gone, also those that seemed to quit by themselves. */
    holder(instance: string | undefined) {
      const before = state.holder;
      const another = before !== undefined && before !== instance;
      // Without another one, an engine that starts has outlived what ended under the one before it.
      const old = Object.keys(state.ended).filter((id) => another || !outlived.has(id));
      for (const id of old) {
        if (another) lose(id);
        else dropEnded(id);
      }
      if (instance !== undefined) state.holder = instance;
      if (old.length || state.holder !== before) save();
      soon();
    },
    /** It is known which terminals of the last run still live. */
    ready() {
      known = true;
      if (state.waiting.length && !deps.enabled()) {
        state.waiting = [];
        save();
      } else if (stoppedCleanupPending) {
        save();
      } else {
        clearSavedStopNote();
      }
      soon();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const over of outlived.values()) clearTimeout(over);
    },
  };
}
