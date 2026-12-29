import * as fs from 'node:fs';
import { maskLogText } from '@conduit/node-support/home-folder';
import { readLogTail } from '@conduit/node-support/log-file';
import { redact } from '@conduit/protocol/log-record';

const SINCE_MS = 24 * 60 * 60 * 1000;
// Decimal, so that the four logs and the groups above them stay within 5 MB together.
export const MB = 1_000_000;
const MAX_GROUPS = 50;
const MAX_SAMPLE_CHARS = 2000;
const MAX_OPENS = 10;

export type DiagnosticsLog = {
  name: string;
  path: string;
  /** Names of its other files, matched whole. */
  legacy?: RegExp;
  maxBytes: number;
  /** For a log of free text, which can hold an error's text and paths: only when, how bad and who. */
  noWords?: boolean;
  /** Said instead of the log's lines, which then aren't read. */
  note?: string;
};

type Fields = {
  time?: unknown;
  ts?: unknown;
  severity?: unknown;
  event?: unknown;
  level?: unknown;
  scope?: unknown;
  msg?: unknown;
  attributes?: Record<string, unknown>;
  error?: { type?: unknown; code?: unknown; group?: unknown };
};
type Line = { at: number; text: string; fields?: Fields };
type Group = { title: string; count: number; first: number; last: number; sample: string };

/** Null for a record that a crash cut short, which every reader of these files skips. */
function parseRecord(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text);
  } catch {
    // It can end inside a secret, where no pattern would find it.
    return null;
  }
}

/** By field and by text, as a writer does it: the marks of JSON around a secret can hide it. */
const maskRecord = (record: Record<string, unknown>) => redact(record, maskLogText) ?? {};

/** A line of any version as it may be shown, or null for a record cut short. */
export function maskLine(text: string): string | null {
  if (!text.startsWith('{')) return maskLogText(text);
  const record = parseRecord(text);
  return record && JSON.stringify(maskRecord(record));
}

/** Null for a line with no time. */
function readLine(text: string): Line | null {
  if (!text.startsWith('{')) {
    // tray.log: the time, then words.
    const at = Date.parse(text.slice(0, text.indexOf(' ')));
    return Number.isNaN(at) ? null : { at, text };
  }
  const fields: Fields | null = parseRecord(text);
  if (!fields) return null;
  // `ts` is what versions up to 0.84 wrote.
  const at = typeof fields.time === 'string' ? Date.parse(fields.time) : Number(fields.ts);
  return Number.isNaN(at) ? null : { at, text, fields };
}

function show(line: Line, noWords = false): Line {
  if (line.fields) {
    const fields = maskRecord(line.fields);
    return { at: line.at, text: JSON.stringify(fields), fields };
  }
  if (!noWords) return { at: line.at, text: maskLogText(line.text) };
  const [, level = 'unknown', who = 'unknown'] =
    / (info|warn|error) (helper|supervisor) /.exec(line.text) ?? [];
  return {
    at: line.at,
    text: `${new Date(line.at).toISOString()} ${level} ${who} (text left out)`,
  };
}

/** The newest lines of the last 24 hours that fit, masked: earlier versions hid less. */
function recentLines(log: DiagnosticsLog, since: number): Line[] {
  const lines = readLogTail(log, Number.POSITIVE_INFINITY, log.maxBytes).split('\n');
  const kept: Line[] = [];
  let left = log.maxBytes;
  for (let i = lines.length - 1; i >= 0; i--) {
    const read = readLine(lines[i]);
    if (!read || read.at < since) continue;
    const line = show(read, log.noWords);
    left -= Buffer.byteLength(line.text) + 1;
    if (left < 0) break;
    kept.push(line);
  }
  return kept.reverse();
}

/** Which group a line is counted in; null when it isn't about an error. */
function faultOf({ fields }: Line): { key: string; title: string } | null {
  if (!fields) return null;
  const { event, severity, error } = fields;
  if (typeof event === 'string') {
    const group = typeof error?.group === 'string' ? error.group : undefined;
    if (!group && severity !== 'ERROR' && severity !== 'FATAL') return null;
    const what = [event, error?.type, error?.code].filter((part) => part !== undefined).join(' ');
    return { key: group ?? event, title: group ? `${what}, group ${group}` : what };
  }
  if (fields.level !== 'error') return null;
  const title = `${fields.scope} ${fields.msg}`;
  return { key: title, title };
}

function errorGroups(lines: Line[]): string {
  const groups = new Map<string, Group>();
  for (const line of lines) {
    const fault = faultOf(line);
    if (!fault) continue;
    const { key, title } = fault;
    const repeats = line.fields?.attributes?.repeats;
    const count = typeof repeats === 'number' ? repeats : 1;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { title, count, first: line.at, last: line.at, sample: line.text });
      continue;
    }
    group.count += count;
    group.first = Math.min(group.first, line.at);
    if (line.at >= group.last) {
      group.last = line.at;
      group.sample = line.text;
    }
  }
  if (!groups.size) return '(none)';
  const ordered = [...groups.values()].sort((a, b) => b.count - a.count || b.last - a.last);
  const shown = ordered.slice(0, MAX_GROUPS).map(({ title, count, first, last, sample }) => {
    const when = `first ${new Date(first).toISOString()}, last ${new Date(last).toISOString()}`;
    return `${count}x ${title} (${when})\n  ${sample.slice(0, MAX_SAMPLE_CHARS)}`;
  });
  const more = ordered.length - shown.length;
  return [...shown, ...(more ? [`and ${more} more groups`] : [])].join('\n');
}

// Named one by one, so that nothing else of a record can come along.
const STEPS = [
  'arriveMs',
  'connectMs',
  'attachMs',
  'waitMs',
  'accessMs',
  'readMs',
  'queueMs',
  'ahead',
  'restMs',
  'drawMs',
  'bytes',
];
const word = (value: unknown) =>
  typeof value === 'string' && /^[a-z-]{1,20}$/.test(value) ? value : 'unknown';

/** see docs/specs/2026-12-26-observability.md §12 */
function slowestOpens(lines: Line[]): string {
  const opens = lines.flatMap(({ at, fields }) => {
    const data = fields?.event === 'load.opened' ? fields.attributes : undefined;
    return typeof data?.durationMs === 'number' ? [{ at, ms: data.durationMs, data }] : [];
  });
  if (!opens.length) return '(none)';
  const shown = opens
    .sort((a, b) => b.ms - a.ms || b.at - a.at)
    .slice(0, MAX_OPENS)
    .map(({ at, ms, data }) => {
      const steps = STEPS.flatMap((name) =>
        typeof data[name] === 'number' ? [`${name} ${data[name]}`] : [],
      );
      const where = data.where === 'other' ? 'another machine' : 'this machine';
      const failed = data.result === 'failed' ? ', failed' : '';
      return `${ms} ms  ${word(data.kind)}, ${where}${failed} (${steps.join(', ')}) ${new Date(at).toISOString()}`;
    });
  return [
    ...shown,
    'restMs is what is left of the wait: the network, any wait on the other machine before it starts, and what queueMs leaves out there.',
  ].join('\n');
}

/** Errors by group and the slowest opens, then each log's last 24 hours. */
export function diagnosticsBody(logs: DiagnosticsLog[], now: number): string {
  const all: Line[] = [];
  const sections = logs.map((log): [string, string] => {
    if (log.note) return [log.name, log.note];
    const lines = recentLines(log, now - SINCE_MS);
    for (const line of lines) all.push(line);
    if (lines.length) return [log.name, lines.map((line) => line.text).join('\n')];
    const there = fs.existsSync(log.path);
    return [log.name, there ? '(nothing in the last 24 hours)' : '(missing)'];
  });
  return [
    ['errors, last 24 hours', errorGroups(all)],
    ['slowest opens, last 24 hours', slowestOpens(all)],
    ...sections,
  ]
    .map(([name, text]) => `\n=== ${name} ===\n${text}\n`)
    .join('');
}
