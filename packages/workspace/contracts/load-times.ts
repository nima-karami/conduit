import { pdfKindForPath } from '../files/media-kind';
import type { FileContentDTO, HostToWebview } from '../protocol';

// see docs/specs/2026-12-26-observability.md §12

/** What the machine that answers measured of its own work, on its own clock. */
export interface LoadTimes {
  /** Its trace id for the request, so that the logs of both machines can be joined. */
  trace?: string;
  accessMs: number;
  readMs: number;
  /** To another machine only: how long the answer waited for its turn, and behind how many messages to the same window. */
  queueMs?: number;
  ahead?: number;
}

/** First guesses, in ms. `here`: on this computer, and for its own part on a machine that answers another one. */
export const SLOW_MS = {
  folder: { here: 500, other: 1500 },
  text: { here: 500, other: 1500 },
  markdown: { here: 500, other: 1500 },
  html: { here: 500, other: 1500 },
  diff: { here: 1000, other: 2000 },
  changes: { here: 1000, other: 2000 },
  terminal: { here: 1000, other: 2000 },
  session: { here: 1000, other: 2000 },
  image: { here: 1000, other: 3000 },
  pdf: { here: 1000, other: 3000 },
} as const satisfies Record<string, { here: number; other: number }>;
export type LoadKind = keyof typeof SLOW_MS;

/** Longer than this isn't a wait any more: a computer slept, or the answer is lost. */
export const LONGEST_MS = 120_000;
const MOST_AHEAD = 100_000;
const TRACE = /^[0-9a-f]{32}$/;
const duration = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= LONGEST_MS;
const count = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 0 && Number(value) <= MOST_AHEAD;

/** Another machine sent it, so it is checked like any input. Null drops the times and never the answer. */
export function parseLoadTimes(value: unknown): LoadTimes | null {
  if (typeof value !== 'object' || value === null) return null;
  const { trace, accessMs, readMs, queueMs, ahead } = value as Record<string, unknown>;
  if (!duration(accessMs) || !duration(readMs)) return null;
  const times: LoadTimes = { accessMs, readMs };
  if (queueMs !== undefined || ahead !== undefined) {
    if (!duration(queueMs) || !count(ahead)) return null;
    Object.assign(times, { queueMs, ahead });
  }
  if (trace === undefined) return times;
  return typeof trace === 'string' && TRACE.test(trace) ? { trace, ...times } : null;
}

export type TimedAnswer = Extract<
  HostToWebview,
  { type: 'fileContent' | 'dirEntries' | 'fileDiff' | 'repoDelta' }
>;
const TIMED = new Set<string>(['fileContent', 'dirEntries', 'fileDiff', 'repoDelta']);
export const isTimed = (message: HostToWebview): message is TimedAnswer => TIMED.has(message.type);

const utf8 = new TextEncoder();
const bytesOf = (text: string) => utf8.encode(text).length;

function kindOfFile(doc: FileContentDTO): LoadKind {
  if (doc.image) return 'image';
  if (doc.pdf) return 'pdf';
  return doc.language === 'markdown' || doc.language === 'html' ? doc.language : 'text';
}

/** Only what may be logged of an answer: never a name, a path or a word of it. */
export function aboutAnswer(message: TimedAnswer): {
  kind: LoadKind;
  bytes?: number;
  failed: boolean;
} {
  switch (message.type) {
    case 'fileContent': {
      const { doc, first } = message;
      if (first)
        return {
          kind: pdfKindForPath(doc.path) ? 'pdf' : 'image',
          bytes: first.size,
          failed: false,
        };
      const bytes = doc.image?.bytes ?? doc.pdf?.bytes ?? bytesOf(doc.content);
      return { kind: kindOfFile(doc), bytes, failed: doc.error !== undefined };
    }
    case 'dirEntries':
      return { kind: 'folder', failed: message.error !== undefined || message.unread === true };
    case 'fileDiff': {
      const { head, work, oversize, error } = message.doc;
      const bytes = oversize?.bytes ?? bytesOf(head) + bytesOf(work);
      return { kind: 'diff', bytes, failed: error !== undefined };
    }
    case 'repoDelta':
      return { kind: 'changes', failed: false };
  }
}

const SUM_MS = 10 * 60_000;
/** Fast loads get one line for all of them, or the log would fill up with what went well. */
export function createLoadSums(
  write: (sum: { kind: LoadKind; count: number; medianMs: number; longestMs: number }) => void,
) {
  const held = new Map<LoadKind, number[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    for (const [kind, all] of held) {
      all.sort((a, b) => a - b);
      const medianMs = all[Math.floor((all.length - 1) / 2)];
      write({ kind, count: all.length, medianMs, longestMs: all[all.length - 1] });
    }
    held.clear();
  }
  return {
    add(kind: LoadKind, ms: number) {
      const all = held.get(kind);
      if (all) all.push(ms);
      else held.set(kind, [ms]);
      timer ??= setTimeout(flush, SUM_MS);
      // Under Node it would keep a process that is done from ending.
      if (typeof timer === 'object') timer.unref();
    },
    flush,
  };
}
