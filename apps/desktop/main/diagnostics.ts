import * as fs from 'node:fs';
import { readLogTail } from '@conduit/node-support/log-file';
import { redactText } from '@conduit/protocol/log-record';

const SINCE_MS = 24 * 60 * 60 * 1000;
// Decimal, so that the four logs and the groups above them stay within 5 MB together.
export const MB = 1_000_000;
const MAX_GROUPS = 50;
const MAX_SAMPLE_CHARS = 2000;

export type DiagnosticsLog = {
  name: string;
  path: string;
  /** Names of its other files, matched whole. */
  legacy?: RegExp;
  maxBytes: number;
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
  attributes?: { repeats?: unknown };
  error?: { type?: unknown; code?: unknown; group?: unknown };
};
type Line = { at: number; text: string; fields?: Fields };
type Group = { title: string; count: number; first: number; last: number; sample: string };

/** Null for a line with no time, such as one a crash cut short. */
function readLine(text: string): Line | null {
  if (!text.startsWith('{')) {
    // tray.log: the time, then words.
    const at = Date.parse(text.slice(0, text.indexOf(' ')));
    return Number.isNaN(at) ? null : { at, text };
  }
  let fields: Fields;
  try {
    fields = JSON.parse(text);
  } catch {
    // Not JSON: a cut line, which every reader of these files skips.
    return null;
  }
  // `ts` is what versions up to 0.84 wrote.
  const at = typeof fields.time === 'string' ? Date.parse(fields.time) : Number(fields.ts);
  return Number.isNaN(at) ? null : { at, text, fields };
}

/** The newest lines of the last 24 hours that fit, redacted: old lines never were. */
function recentLines(log: DiagnosticsLog, since: number): Line[] {
  const lines = readLogTail(log, Number.POSITIVE_INFINITY, log.maxBytes).split('\n');
  const kept: Line[] = [];
  let left = log.maxBytes;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = readLine(lines[i]);
    if (!line || line.at < since) continue;
    line.text = redactText(line.text);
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
    return `${count}x ${redactText(title)} (${when})\n  ${sample.slice(0, MAX_SAMPLE_CHARS)}`;
  });
  const more = ordered.length - shown.length;
  return [...shown, ...(more ? [`and ${more} more groups`] : [])].join('\n');
}

/** Errors by group, then each log's last 24 hours. */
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
  return [['errors, last 24 hours', errorGroups(all)], ...sections]
    .map(([name, text]) => `\n=== ${name} ===\n${text}\n`)
    .join('');
}
