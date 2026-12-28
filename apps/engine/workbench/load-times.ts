import { AsyncLocalStorage } from 'node:async_hooks';
import { currentTrace } from '@conduit/node-support/trace';
import {
  aboutAnswer,
  createLoadSums,
  isTimed,
  LONGEST_MS,
  type LoadTimes,
  SLOW_MS,
} from '@conduit/workspace/contracts/load-times';
import type { HostToWebview } from '@conduit/workspace/protocol';
import type { Reach } from './reach';

export interface LoadLog {
  info(scope: string, message: string, data: Record<string, unknown>): void;
  warn?(scope: string, message: string, data: Record<string, unknown>): void;
}

/** Null when the computer slept in between: some clocks go on then and others don't. */
export function stopwatch(): () => number | null {
  const since = performance.now();
  const wall = Date.now();
  return () => {
    const ms = performance.now() - since;
    return ms > LONGEST_MS || Math.abs(Date.now() - wall - ms) > 1000 ? null : ms;
  };
}

interface Work {
  elapsed: () => number | null;
  /** The app reads by itself, and nobody waits. */
  auto: boolean;
  accessMs: number;
  /** Checks run side by side, and that time counts once. */
  checking: number;
  since: number;
  over: boolean;
}
const works = new AsyncLocalStorage<Work>();

function check<T>(run: () => Promise<T>): Promise<T> {
  const work = works.getStore();
  if (!work) return run();
  enter(work);
  return run().finally(() => leave(work));
}
function enter(work: Work) {
  if (work.checking++ === 0) work.since = performance.now();
}
function leave(work: Work) {
  if (--work.checking === 0) work.accessMs += performance.now() - work.since;
}

/** The same reach, with the time its checks take. */
export function timedReach(reach: Reach): Reach {
  return {
    ...reach,
    opens: (path) => check(() => reach.opens(path)),
    opensAll: (paths) => check(() => reach.opensAll(paths)),
    open: (...args) => check(() => reach.open(...args)),
    reads: (folder, read) =>
      check(() =>
        reach.reads(folder, async (real) => {
          const work = works.getStore();
          if (!work) return read(real);
          leave(work);
          try {
            return await read(real);
          } finally {
            enter(work);
          }
        }),
      ),
  };
}

export function createLoadTimes(log: LoadLog) {
  const sums = createLoadSums((sum) => log.info('load', 'answers summed up', sum));
  return {
    /** One request. What it starts and leaves running, like a watch, is no part of it. */
    async request<T>(message: unknown, run: () => Promise<T>): Promise<T> {
      const auto = !!message && typeof message === 'object' && 'auto' in message;
      const work: Work = {
        elapsed: stopwatch(),
        auto,
        accessMs: 0,
        checking: 0,
        since: 0,
        over: false,
      };
      return works.run(work, async () => {
        try {
          return await run();
        } finally {
          work.over = true;
        }
      });
    },
    /** The answer with what it took, and a line for a slow one. */
    answered(message: HostToWebview): HostToWebview {
      const work = works.getStore();
      if (!work || work.over || !isTimed(message) || message.times) return message;
      const total = work.elapsed();
      if (total === null) return message;
      const accessMs = Math.round(work.accessMs);
      const readMs = Math.max(0, Math.round(total) - accessMs);
      const trace = currentTrace();
      const times: LoadTimes = { ...(trace && { trace }), accessMs, readMs };
      const { kind, bytes, failed } = aboutAnswer(message);
      if (!work.auto && message.type !== 'repoDelta') {
        if (total > SLOW_MS[kind].here)
          log.warn?.('load', 'answered slowly', { kind, bytes, failed, accessMs, readMs });
        else sums.add(kind, Math.round(total));
      }
      // How long a refusal took could tell a guest whether the file is there.
      return failed ? message : { ...message, times };
    },
    close: sums.flush,
  };
}
