/**
 * Pure logging core (no I/O). Mirrors packages/workspace/settings.ts / packages/workspace/source-control/git-info.ts: testable
 * primitives that packages/node-support/log-file.ts composes around a file. Nothing here touches
 * the filesystem or process.env.
 */

/** Ordered from least to most verbose; `off` silences everything. */
export type LogLevel = 'off' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export type LogRecord = {
  ts: number;
  level: Exclude<LogLevel, 'off'>;
  scope: string;
  msg: string;
  data?: Record<string, unknown>;
};

// Rank by verbosity. A message passes the gate when its rank ≤ the current level's
// rank (and the current level isn't `off`). `off` is rank 0 so it never admits anything.
const RANK: Record<LogLevel, number> = {
  off: 0,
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
export function levelEnabled(current: LogLevel, msg: Exclude<LogLevel, 'off'>): boolean {
  if (current === 'off') return false;
  return RANK[msg] <= RANK[current];
}

/** One JSONL record per line — no trailing newline (the sink owns line termination). */
export function formatRecord(r: LogRecord): string {
  // Redacted here so that no writer can forget to.
  return JSON.stringify(redactRecord(r));
}

const REDACTED = '[redacted]';

const SECRET_PARTS = ['token', 'secret', 'password', 'authorization', 'cookie', 'apikey'];
const WORD_BREAK = /[_-]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/;

function isSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    SECRET_PARTS.some((part) => lower.includes(part)) ||
    /keys?$/.test(lower) ||
    // A whole word only: `environment` is not the environment's values.
    name.split(WORD_BREAK).some((word) => word.toLowerCase() === 'env')
  );
}

// A pattern that opens with a repeatable run also looks behind, so that it is tried once per run:
// without that a long unbroken string takes quadratic time.
const KEY_BLOCK =
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const WEB_ADDRESS = /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^\s"'<>]+)/g;
// A plain word after the scheme is prose ("Basic authentication"), not a credential.
const AUTH_SCHEME =
  /\b([Bb]earer|BEARER|[Bb]asic|BASIC)(\s+)(?![A-Za-z][a-z]*(?![A-Za-z0-9._~+/=-]))[A-Za-z0-9._~+/=-]{8,}/g;
const TOKEN_SHAPES = [
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/g,
  /\bx(?:ox[abeoprs]|app)-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{35}/g,
  /\bya29\.[A-Za-z0-9._-]+/g,
];
// An unclosed quote runs to the end: better to lose text than to show half a secret.
const VALUE = String.raw`("[^"]*"?|'[^']*'?|[^\s"']+)`;
const ASSIGNMENT = new RegExp(`(?<![A-Za-z0-9_-])([A-Za-z0-9_-]+)=${VALUE}`, 'g');
const FLAG = new RegExp(String.raw`(?<![A-Za-z0-9_-])(--[A-Za-z0-9_-]+)(\s+)(?!-)${VALUE}`, 'g');

function redactAddress(_match: string, scheme: string, rest: string): string {
  const pathStart = rest.search(/[/?#]/);
  const authority = pathStart < 0 ? rest : rest.slice(0, pathStart);
  const at = authority.lastIndexOf('@');
  const shown = at < 0 ? rest : `${REDACTED}${rest.slice(at)}`;
  return scheme + shown.replace(/([?#]).+/, `$1${REDACTED}`);
}

/** Masks the secrets that can be told by their shape, and leaves the rest of the string. */
export function redactText(text: string): string {
  let out = text
    .replace(KEY_BLOCK, REDACTED)
    .replace(WEB_ADDRESS, redactAddress)
    .replace(AUTH_SCHEME, `$1$2${REDACTED}`);
  for (const shape of TOKEN_SHAPES) out = out.replace(shape, REDACTED);
  return out
    .replace(ASSIGNMENT, (match, name: string) =>
      isSecretName(name) ? `${name}=${REDACTED}` : match,
    )
    .replace(FLAG, (match, flag: string, gap: string) =>
      isSecretName(flag) ? `${flag}${gap}${REDACTED}` : match,
    );
}

function hasToJson(value: object): value is { toJSON(): unknown } {
  return 'toJSON' in value && typeof value.toJSON === 'function';
}

/** `open` holds the objects being walked, so a value that contains itself ends there. */
function redactValue(value: unknown, open: Set<object>): unknown {
  if (typeof value === 'string') return redactText(value);
  if (!value || typeof value !== 'object') return value;
  if (open.has(value)) return '[circular]';
  open.add(value);
  const out = hasToJson(value)
    ? redactValue(value.toJSON(), open)
    : Array.isArray(value)
      ? value.map((item) => redactValue(item, open))
      : redactObject(value as Record<string, unknown>, open);
  open.delete(value);
  return out;
}

function redactObject(obj: Record<string, unknown>, open: Set<object>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    out[key] = isSecretName(key) ? REDACTED : redactValue(value, open);
  }
  return out;
}

/**
 * Deep-mask values under a secret name, and secret shapes in every string. Recurses through
 * nested objects and arrays. Non-mutating: returns a fresh structure.
 */
export function redact(
  data: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (data === undefined) return undefined;
  return redactObject(data, new Set([data]));
}

export function redactRecord(r: LogRecord): LogRecord {
  const out: LogRecord = { ...r, scope: redactText(r.scope), msg: redactText(r.msg) };
  if (r.data) out.data = redact(r.data);
  return out;
}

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
