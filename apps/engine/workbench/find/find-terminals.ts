import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import type { WindowsPtyInfo } from '@conduit/workspace/protocol';
import type { SearchedRing } from '../../sessions/scrollback-persistence';
import type { TerminalMatch } from './terminal-lines';
import type { FromLinesWorker, ToLinesWorker } from './terminal-lines-worker';

/** `launch`: what the current launch wrote, which is all that someone watching the live terminal is sent. */
export type RingPart = 'all' | 'launch';

export interface TerminalRing {
  /** Left out: all of it. */
  part?: RingPart;
  /** The launch that a `launch` part is of. */
  launch?: number;
  /** Changes when the asker clears this terminal. */
  clears?: number;
  /** Changes with what `segments` answers. */
  version: number | string;
  /** Changes with the output only, whoever asks and whatever they cleared. Left out: as `version`. */
  output?: number | string;
  at?: number;
  segments(): SearchedRing;
}

/** What the engine holds of its terminals. */
export interface TerminalHistory {
  /** Null where nothing was ever shown. `at`: when output last came, in this run of the engine. */
  read(session: string, part: RingPart, asker: string): TerminalRing | undefined | null;
  live(session: string): boolean;
  /** "Save terminal scrollback": without it an ended session shows no history, so none is searched. */
  saved(): boolean;
  windowsPty(): WindowsPtyInfo | null | undefined;
  onForgotten(listener: (session: string) => void): void;
  /** `asker` emptied their pane: what it holds now is no longer searched for them. */
  cleared(session: string, asker: string): void;
  /** Drops the asker's Clear marks of the sessions that `keep` says no to. */
  keepCleared(asker: string, keep: (session: string) => boolean): void;
}

export interface LinesWorker {
  postMessage(message: ToLinesWorker): void;
  on(event: 'message', listener: (message: FromLinesWorker) => void): unknown;
  on(event: 'error' | 'exit', listener: () => void): unknown;
  terminate(): unknown;
}

export type TerminalFound = { matches: TerminalMatch[]; more: boolean } | null;
/** Who a terminal is searched for, when their other searches may have to be waited for. */
export interface Asker {
  person: string;
  cancelled(): boolean;
  /** The ring as it is when their turn comes; nothing when they are no longer shown any of it. */
  again(): TerminalRing | null | undefined;
}
export interface TerminalSearch {
  /** Null when this terminal could not be searched. */
  search(
    session: string,
    ring: TerminalRing,
    query: { term: string; matchCase?: boolean; windowsPty?: WindowsPtyInfo | null },
    asker?: Asker,
  ): Promise<TerminalFound>;
  failedDrawing(session: string, part: RingPart): boolean;
  forget(session: string): void;
  close(): void;
}

const IDLE_MS = 60_000;
// Of one terminal, from when the worker begins it, so that none holds up the others for long. A full ring takes under
// 1 s on an idle computer and about 2 s on a loaded one.
const TERMINAL_MS = 2000;
// Of a worker that says nothing, for one that hangs before it begins anything.
const ANSWER_MS = 10_000;
// How long a terminal that failed is left out, though its output hasn't changed: it may only have been the computer.
// Twice as long each time it fails again.
const LEFT_OUT_MS = 60_000;
const LEFT_OUT_MOST_MS = 15 * 60_000;
// The same after new output: one that prints all the time would otherwise take its whole time from every search.
const LEFT_OUT_ANYWAY_MS = 10_000;
// A worker over it ends, and the terminal it was on fails.
const WORKER_LIMITS = { maxOldGenerationSizeMb: 512 };

/** Runs `over` after `ms`, unless what is already waiting for the loop answers first. Returns how to call it off. */
function limit(ms: number, over: () => void): () => void {
  let off = false;
  // A held loop runs its timers before its messages, so an answer that is already there gets one turn.
  const timer = setTimeout(() => setImmediate(() => off || over()), ms);
  return () => {
    off = true;
    clearTimeout(timer);
  };
}

interface Waiting {
  session: string;
  part: RingPart;
  /** The worker is on this one now. */
  begun?: boolean;
  begin(): void;
  answer(found: TerminalFound): void;
  /** Fails this one, and leaves its ring out for a while. */
  giveUp(): void;
  /** Sends it to the worker that now runs. `gone`: that one no longer keeps its lines. */
  send(gone?: boolean): void;
}

export function createTerminalSearch(d: {
  /** The bundle beside the engine's own. */
  entry: string;
  start?: (entry: string) => LinesWorker;
  failed(): void;
}): TerminalSearch {
  const start =
    d.start ?? ((entry) => new Worker(entry, { resourceLimits: WORKER_LIMITS }) as LinesWorker);
  let worker: LinesWorker | undefined;
  let closed = false;
  let next = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  /** The version of each ring whose lines the worker keeps, so it is copied over only after new output. */
  const sent = new Map<string, TerminalRing['version']>();
  const keyOf = (session: string, part: RingPart) => `${part}\0${session}`;
  const waiting = new Map<number, Waiting>();
  const failedDrawing = new Set<string>();
  /** The output of each ring that ran out of time or ended the worker: it is left out until then, or for a
   * shorter time once there is more. */
  const failing = new Map<
    string,
    { output: TerminalRing['version']; times: number; until: number; anyway: number }
  >();
  /** Runs while the worker has something to begin and says nothing. */
  let unheard: (() => void) | undefined;
  /** The last search of each person that the worker has or will get. One at a time, so nobody fills it alone. */
  const turns = new Map<string, Promise<TerminalFound>>();
  const nothing = { matches: [], more: false };

  function hear() {
    unheard?.();
    unheard = undefined;
  }
  /** One limit for the worker, so that a terminal's time never counts what it waits behind the others. */
  function listen() {
    const of = worker;
    if (unheard || !of || !waiting.size || [...waiting.values()].some((job) => job.begun)) return;
    unheard = limit(ANSWER_MS, () => broke(of));
  }
  function leaveOut(key: string, output: TerminalRing['version']) {
    const before = failing.get(key);
    const times = before?.output === output ? before.times + 1 : 1;
    const ms = Math.min(LEFT_OUT_MS * 2 ** (times - 1), LEFT_OUT_MOST_MS);
    const now = Date.now();
    failing.set(key, { output, times, until: now + ms, anyway: now + LEFT_OUT_ANYWAY_MS });
  }
  function end() {
    clearTimeout(idle);
    hear();
    const old = worker;
    worker = undefined;
    sent.clear();
    void old?.terminate();
  }
  function stop() {
    end();
    for (const { answer } of [...waiting.values()]) answer(null);
  }
  /** The worker's own error can quote the output, so only that it failed is passed on. */
  function broke(of: LinesWorker) {
    if (worker !== of) return;
    d.failed();
    const at = [...waiting.values()].find((job) => job.begun);
    if (at) replace(at);
    else stop();
  }
  /** Only the terminal the worker was on fails: the others that wait go to a new worker. */
  function replace(on: Waiting) {
    end();
    on.giveUp();
    for (const other of [...waiting.values()]) {
      // All of a ring holds its launch, so it fails with it. The launch alone can still do where all of it did not.
      if (other.session === on.session && (on.part === 'launch' || other.part === 'all'))
        other.answer(null);
      else other.send();
    }
  }
  function running() {
    if (worker) return worker;
    const made = start(d.entry);
    made.on('message', (message) => {
      if (worker !== made) return;
      hear();
      const to = waiting.get(message.id);
      if ('begun' in message) to?.begin();
      else if ('missing' in message) to?.send(true);
      else if ('failed' in message) {
        if (to) failedDrawing.add(keyOf(to.session, to.part));
        to?.answer(null);
      } else to?.answer(message);
      listen();
    });
    // An error can overtake the messages sent before it, such as which terminal had begun. Exit follows
    // every error and comes after them all.
    made.on('error', () => {});
    made.on('exit', () => broke(made));
    worker = made;
    return made;
  }

  function post(
    session: string,
    first: TerminalRing,
    query: Parameters<TerminalSearch['search']>[2],
    asker?: Asker,
  ): Promise<TerminalFound> {
    if (closed) return Promise.resolve(null);
    const of = (ring: TerminalRing) => {
      const { part = 'all', version, output = version } = ring;
      return { ring, part, version, output, key: keyOf(session, part) };
    };
    let now = of(first);
    const failed = failing.get(now.key);
    if (failed && Date.now() < (failed.output === now.output ? failed.until : failed.anyway))
      return Promise.resolve(null);
    clearTimeout(idle);
    return new Promise((resolve) => {
      const id = ++next;
      let callOff: (() => void) | undefined;
      let posted = false;
      const answer = (found: TerminalFound) => {
        if (!waiting.delete(id)) return;
        callOff?.();
        if (!waiting.size) hear();
        if (!found) sent.delete(now.key);
        else {
          failing.delete(now.key);
          failedDrawing.delete(now.key);
        }
        if (!waiting.size && worker) {
          clearTimeout(idle);
          idle = setTimeout(stop, IDLE_MS);
        }
        resolve(found);
      };
      const send = (gone = false) => {
        job.begun = false;
        callOff?.();
        if (gone) sent.delete(now.key);
        try {
          // Sent once more, it can have had output, or be hidden from them, since the first time.
          if (posted && asker) {
            const ring = asker.cancelled() ? null : asker.again();
            if (!ring) return answer(nothing);
            now = of(ring);
            job.part = now.part;
          }
          const fresh = sent.get(now.key) !== now.version;
          posted = true;
          const to = running();
          to.postMessage({
            type: 'search',
            id,
            session,
            part: now.part,
            ...(fresh ? { ring: now.ring.segments() } : {}),
            ...query,
          });
          sent.set(now.key, now.version);
          listen();
        } catch {
          d.failed();
          answer(null);
        }
      };
      const job: Waiting = {
        session,
        part: now.part,
        begin: () => {
          job.begun = true;
          callOff = limit(TERMINAL_MS, () => {
            d.failed();
            replace(job);
          });
        },
        answer,
        giveUp: () => {
          leaveOut(now.key, now.output);
          if (now.part === 'launch') leaveOut(keyOf(session, 'all'), now.output);
          answer(null);
        },
        send,
      };
      waiting.set(id, job);
      send();
    });
  }

  return {
    search(session, ring, query, asker) {
      if (!asker) return post(session, ring, query);
      const { person, cancelled, again } = asker;
      const before = turns.get(person);
      const found = !before
        ? post(session, ring, query, asker)
        : before.then(() => {
            if (cancelled()) return nothing;
            try {
              const now = again();
              return now ? post(session, now, query, asker) : nothing;
            } catch {
              // The error can quote the output. The asker counts the terminal as skipped.
              return null;
            }
          });
      turns.set(person, found);
      void found.then(() => {
        if (turns.get(person) === found) turns.delete(person);
      });
      return found;
    },
    failedDrawing(session, part) {
      const key = keyOf(session, part);
      return failedDrawing.has(key) || failing.has(key);
    },
    forget(session) {
      for (const part of ['all', 'launch'] as const) {
        const key = keyOf(session, part);
        failing.delete(key);
        failedDrawing.delete(key);
      }
      const kept = (['all', 'launch'] as const).filter((part) => sent.delete(keyOf(session, part)));
      if (kept.length) worker?.postMessage({ type: 'forget', session });
    },
    close() {
      closed = true;
      failedDrawing.clear();
      stop();
    },
  };
}

/** Whose Clear marks, turns and one search at a time these are. Everyone at this computer is one. */
export const askerKey = (local: boolean | undefined, person: string | undefined) =>
  local ? 'local' : `from:${person ?? ''}`;

/** As much of a terminal as this asker is shown when they look at it; nothing where that is none. */
function shownRing(history: TerminalHistory, session: string, local: boolean, asker: string) {
  const saved = history.saved();
  const live = history.live(session);
  if (!saved && !live) return null;
  return history.read(session, live && !(local && saved) ? 'launch' : 'all', asker);
}

/**
 * A search of `now` would still find what one of `then` did: all of it, or the same launch, and no Clear since. New
 * output changes neither.
 */
const covers = (now: TerminalRing, then: TerminalRing) =>
  now.clears === then.clears &&
  ((now.part ?? 'all') === 'all' || (then.part === 'launch' && now.launch === then.launch));

/**
 * Searches these terminals one after another, the newest output first among terminals of the same priority. One ring is read and handed over at a time, so
 * the engine's loop gets its turn between them.
 */
export async function findTerminals(
  { history, search }: { history: TerminalHistory; search: TerminalSearch },
  sessions: readonly { id: string; lastActiveAt: number }[],
  /** `local`: the asker is at this computer. `person`: who they are elsewhere. */
  {
    local = false,
    person,
    ...query
  }: { term: string; matchCase?: boolean; local?: boolean; person?: string },
  cancelled: () => boolean,
  /** `covered`: whether a search made now would still find these matches. */
  found: (session: string, result: TerminalFound, covered: () => boolean) => void,
): Promise<void> {
  const asker = askerKey(local, person);
  const read = (session: string) => shownRing(history, session, local, asker);
  const nothing = () => false;
  const rings: { id: string; newest: number; failed: boolean }[] = [];
  for (const { id, lastActiveAt } of sessions) {
    await nextTurn();
    if (cancelled()) return;
    try {
      const ring = read(id);
      if (ring)
        rings.push({
          id,
          newest: ring.at ?? lastActiveAt,
          failed: search.failedDrawing(id, ring.part ?? 'all'),
        });
    } catch {
      // The error can quote the output. The asker counts the terminal as skipped.
      found(id, null, nothing);
    }
  }
  rings.sort((a, b) => Number(a.failed) - Number(b.failed) || b.newest - a.newest);
  const windowsPty = history.windowsPty();
  for (const { id } of rings) {
    if (cancelled()) return;
    let ring: ReturnType<typeof read>;
    try {
      // Read again: it can have closed, ended, or had output, while the ones before were searched.
      ring = read(id);
    } catch {
      // The error can quote the output. The asker counts the terminal as skipped.
      found(id, null, nothing);
      continue;
    }
    if (!ring) continue;
    let searched = ring;
    const again = () => {
      const now = read(id);
      if (now) searched = now;
      return now;
    };
    const result = await search.search(
      id,
      ring,
      { ...query, windowsPty },
      { person: asker, cancelled, again },
    );
    const covered = () => {
      try {
        const now = read(id);
        return !!now && covers(now, searched);
      } catch {
        return false;
      }
    };
    // A terminal that never showed anything is only seen to be empty once its file is read.
    if (!result || result.matches.length || result.more) found(id, result, covered);
  }
}
