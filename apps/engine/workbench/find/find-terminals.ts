import { setImmediate } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import type { WindowsPtyInfo } from '@conduit/workspace/protocol';
import type { ScrollbackRing } from '../../sessions/scrollback-persistence';
import type { TerminalMatch } from './terminal-lines';
import type { FromLinesWorker, ToLinesWorker } from './terminal-lines-worker';

/** What the engine holds of its terminals. */
export interface TerminalHistory {
  /** Null where nothing was ever shown. `at`: when output last came, in this run of the engine. */
  read(
    session: string,
  ): { version: number; at?: number; segments(): ScrollbackRing } | undefined | null;
  live(session: string): boolean;
  /** "Save terminal scrollback": without it an ended session shows no history, so none is searched. */
  saved(): boolean;
  windowsPty(): WindowsPtyInfo | null | undefined;
  onForgotten(listener: (session: string) => void): void;
}

export interface LinesWorker {
  postMessage(message: ToLinesWorker): void;
  on(event: 'message', listener: (message: FromLinesWorker) => void): unknown;
  on(event: 'error' | 'exit', listener: () => void): unknown;
  terminate(): unknown;
}

export type TerminalFound = { matches: TerminalMatch[]; more: boolean } | null;
export interface TerminalSearch {
  /** Null when this terminal could not be searched. */
  search(
    session: string,
    ring: { version: number; segments(): ScrollbackRing },
    query: { term: string; matchCase?: boolean; windowsPty?: WindowsPtyInfo | null },
  ): Promise<TerminalFound>;
  forget(session: string): void;
  close(): void;
}

const IDLE_MS = 60_000;
// Far above a replay; only so that a worker that hangs doesn't stay.
const ANSWER_MS = 10_000;

export function createTerminalSearch(d: {
  /** The bundle beside the engine's own. */
  entry: string;
  start?: (entry: string) => LinesWorker;
  failed(): void;
}): TerminalSearch {
  const start = d.start ?? ((entry) => new Worker(entry) as LinesWorker);
  let worker: LinesWorker | undefined;
  let closed = false;
  let next = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  /** The version of each ring whose lines the worker keeps, so it is copied over only after new output. */
  const sent = new Map<string, number>();
  const waiting = new Map<number, (found: TerminalFound) => void>();

  function stop() {
    clearTimeout(idle);
    const old = worker;
    worker = undefined;
    sent.clear();
    void old?.terminate();
    for (const answer of [...waiting.values()]) answer(null);
  }
  /** The worker's own error can quote the output, so only that it failed is passed on. */
  function broke(of: LinesWorker) {
    if (worker !== of) return;
    d.failed();
    stop();
  }
  function running() {
    if (worker) return worker;
    const made = start(d.entry);
    made.on('message', (message) => {
      if (worker !== made) return;
      waiting.get(message.id)?.('failed' in message ? null : message);
    });
    made.on('error', () => broke(made));
    made.on('exit', () => broke(made));
    worker = made;
    return made;
  }

  return {
    search(session, ring, query) {
      if (closed) return Promise.resolve(null);
      clearTimeout(idle);
      return new Promise((resolve) => {
        const id = ++next;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const answer = (found: TerminalFound) => {
          if (!waiting.delete(id)) return;
          clearTimeout(timer);
          if (!found) sent.delete(session);
          if (!waiting.size && worker) {
            clearTimeout(idle);
            idle = setTimeout(stop, IDLE_MS);
          }
          resolve(found);
        };
        waiting.set(id, answer);
        try {
          const to = running();
          const { version } = ring;
          const fresh = sent.get(session) !== version;
          to.postMessage({
            type: 'search',
            id,
            session,
            ...(fresh ? { ring: ring.segments() } : {}),
            ...query,
          });
          sent.set(session, version);
          timer = setTimeout(() => {
            if (worker === to) broke(to);
          }, ANSWER_MS);
        } catch {
          d.failed();
          answer(null);
        }
      });
    },
    forget(session) {
      if (sent.delete(session)) worker?.postMessage({ type: 'forget', session });
    },
    close() {
      closed = true;
      stop();
    },
  };
}

/**
 * Searches these terminals one after another, the newest output first. One ring is read and handed over at a time, so
 * the engine's loop gets its turn between them.
 */
export async function findTerminals(
  { history, search }: { history: TerminalHistory; search: TerminalSearch },
  sessions: readonly { id: string; lastActiveAt: number }[],
  query: { term: string; matchCase?: boolean },
  cancelled: () => boolean,
  found: (session: string, result: TerminalFound) => void,
): Promise<void> {
  const saved = history.saved();
  const rings: { id: string; newest: number }[] = [];
  for (const { id, lastActiveAt } of sessions) {
    await setImmediate();
    if (cancelled()) return;
    if (!saved && !history.live(id)) continue;
    try {
      const ring = history.read(id);
      if (ring) rings.push({ id, newest: ring.at ?? lastActiveAt });
    } catch {
      // The error can quote the output. The asker counts the terminal as skipped.
      found(id, null);
    }
  }
  rings.sort((a, b) => b.newest - a.newest);
  const windowsPty = history.windowsPty();
  for (const { id } of rings) {
    if (cancelled()) return;
    let ring: ReturnType<TerminalHistory['read']>;
    try {
      // Read again: it can have closed, or had output, while the ones before were searched.
      ring = history.read(id);
    } catch {
      // The error can quote the output. The asker counts the terminal as skipped.
      found(id, null);
      continue;
    }
    if (ring) found(id, await search.search(id, ring, { ...query, windowsPty }));
  }
}
