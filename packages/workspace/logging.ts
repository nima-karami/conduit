/**
 * Pure logging core (no I/O). Mirrors packages/workspace/settings.ts / packages/workspace/source-control/git-info.ts: testable
 * primitives that packages/node-support/log-file.ts composes around a file. Nothing here touches
 * the filesystem or process.env.
 */

import type { LogLevel, LogRecord } from '@conduit/protocol/log-record';

// Rank by verbosity. A message passes the gate when its rank ≤ the current level's
// rank (and the current level isn't `off`). `off` is rank 0 so it never admits anything.
const RANK: Record<LogLevel | 'fatal', number> = {
  off: 0,
  fatal: 1,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
  trace: 5,
};

/**
 * Ordering gate run BEFORE any formatting/serialization (so a suppressed firehose
 * `trace` costs ~nothing). `off` admits nothing; otherwise admit `msg` iff it is no
 * more verbose than `current`.
 */
export function levelEnabled(current: LogLevel, msg: LogRecord['level']): boolean {
  if (current === 'off') return false;
  return RANK[msg] <= RANK[current];
}

/** An hc warning can end in the error's text: what stands before it, or nothing. */
export const hcDetail = (line: string) => ({
  detail: line.match(
    /^hc (?:(?:endpoint unavailable|socket): .*|.*?(?: failed| threw| notification)(?=: ))/,
  )?.[0],
});

const DAY_MS = 24 * 60 * 60 * 1000;
/** The active file rolls at this size or age, whichever comes first. */
export const LOG_ROLL_BYTES = 5 * 1024 * 1024;
export const LOG_ROLL_AGE_MS = 7 * DAY_MS;
/** With the two above, a log stays within 25 MB and 30 days. */
export const LOG_KEEP_BYTES = 20 * 1024 * 1024;
export const LOG_KEEP_MS = 23 * DAY_MS;

/** `firstTs` is the first record's time, null when it can't be read. */
export function shouldRoll(size: number, firstTs: number | null, now: number): boolean {
  if (size === 0) return false;
  return size >= LOG_ROLL_BYTES || firstTs === null || now - firstTs >= LOG_ROLL_AGE_MS;
}

export type LogFileInfo = { name: string; size: number; mtimeMs: number };

/** Which rolled files to delete: the ones past their age, then the oldest ones over the total. */
export function logsToDelete(rolled: LogFileInfo[], now: number): string[] {
  const newestFirst = [...rolled].sort(
    (a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name),
  );
  let total = 0;
  return newestFirst
    .filter((file, index) => {
      if (now - file.mtimeMs > LOG_KEEP_MS) return true;
      total += file.size;
      // The newest goes only for its age: after an update it can be larger than the total allows,
      // and it holds today's lines.
      return index > 0 && total > LOG_KEEP_BYTES;
    })
    .map((file) => file.name);
}

/** Version/env facts for a diagnostics bundle header. Caller supplies them (no I/O here). */
export type DiagnosticsInfo = {
  appVersion: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  osRelease: string;
  /** Bundle build time, ms since epoch. */
  ts: number;
};

/**
 * Build the human-readable header that prefixes a diagnostics bundle (Slice B). Deliberately
 * NOT a `process.env` dump — only the explicit version/OS facts the caller passes. Pure +
 * testable; the host (apps/desktop/main/logger.ts) gathers `DiagnosticsInfo` and concatenates the
 * already-redacted log tail beneath this.
 */
export function buildDiagnosticsHeader(info: DiagnosticsInfo): string {
  return [
    '=== Conduit diagnostics ===',
    `generated: ${new Date(info.ts).toISOString()}`,
    `app:       ${info.appVersion}`,
    `electron:  ${info.electron}`,
    `chrome:    ${info.chrome}`,
    `node:      ${info.node}`,
    `os:        ${info.platform} ${info.osRelease}`,
    '===========================',
    '',
  ].join('\n');
}

/**
 * Return the last `n` lines of `text` (bounded tail for the diagnostics bundle + the
 * Settings→About tail). Pure: trims a trailing newline so a file's final empty segment
 * isn't counted as a line. `n <= 0` yields ''. Used over already-redacted disk content.
 */
export function tailLines(text: string, n: number): string {
  if (n <= 0) return '';
  const lines = text.replace(/\n$/, '').split('\n');
  return lines.slice(-n).join('\n');
}
