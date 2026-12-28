/**
 * What makes a log record and what limits it: shared by every program that writes one, Conduit Cloud
 * included. Pure, with no I/O.
 */

/** Ordered from least to most verbose; `off` silences everything. */
export type LogLevel = 'off' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export type LogRecord = {
  ts: number;
  level: Exclude<LogLevel, 'off'> | 'fatal';
  scope: string;
  msg: string;
  data?: Record<string, unknown>;
  traceId?: string;
};

export type LoggedError = {
  type: string;
  code?: string | number;
  cause?: { type: string; code?: string | number };
  frames: string[];
  group?: string;
};

export type LogSource = {
  service: 'conduit-app' | 'conduit-server' | 'conduit-supervisor' | 'conduit-cloud';
  version: string;
  instance: string;
};

const MAX_FRAMES = 8;
// A type or a code that isn't one of these can be text.
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const FRAME = /^\s+at (?:(.*?) \()?(.*):(\d+):(\d+)\)?$/;
const FUNCTION_NAME = /^(?:async |new )*[\w$.<>#]{1,100}(?: \[as [\w$.<>#]{1,100}\])?$/;
const FILE_NAME = /^[\w.@<>+-]{1,100}$/;

/** A getter can throw, and logging an error must not: what can't be read is left out. */
function read(value: unknown, key: string): unknown {
  try {
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function isError(value: unknown): boolean {
  // The second test is for errors from another realm.
  return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
}

const identifier = (value: unknown) =>
  typeof value === 'string' && IDENTIFIER.test(value) ? value : 'unknown';

function typeAndCode(type: unknown, code: unknown): { type: string; code?: string | number } {
  const out: { type: string; code?: string | number } = { type: identifier(type) };
  if (code !== undefined && code !== null)
    out.code = typeof code === 'number' && Number.isFinite(code) ? code : identifier(code);
  return out;
}

function kindOf(value: unknown): { type: string; code?: string | number } {
  if (!isError(value)) return { type: value === null ? 'null' : typeof value };
  return typeAndCode(read(value, 'name'), read(value, 'code'));
}

/** Null for a line that names no place. Folders are dropped. */
function parseFrame(line: string): string | null {
  const found = FRAME.exec(line);
  if (!found) return null;
  const [, fn, path, row, column] = found;
  const name =
    path
      .split(/[\\/]/)
      .pop()
      ?.replace(/[?#].*/, '') ?? '';
  const place = `${FILE_NAME.test(name) ? name : 'unknown'}:${row}:${column}`;
  return fn && FUNCTION_NAME.test(fn) ? `${fn} (${place})` : place;
}

function framesOf(error: unknown): string[] {
  const stack = read(error, 'stack');
  const message = read(error, 'message');
  if (typeof stack !== 'string' || typeof message !== 'string') return [];
  if (identifier(read(error, 'name')) === 'unknown') return [];
  // The text comes first in a stack and can hold lines that look like frames, so it is cut off.
  // A text that isn't there was changed after the stack was taken, and can't be.
  const text = message ? stack.indexOf(message) : 0;
  if (text < 0) return [];
  const lines = stack
    .slice(text + message.length)
    .trimEnd()
    .split('\n');
  let first = lines.length;
  while (first > 0 && /^\s+at /.test(lines[first - 1])) first--;
  return lines
    .slice(first)
    .flatMap((line) => parseFrame(line) ?? [])
    .slice(0, MAX_FRAMES);
}

/** Never the error's text. A value that isn't an Error gives its type only. */
export function describeError(error: unknown): LoggedError {
  if (!isError(error)) return { ...kindOf(error), frames: [] };
  const cause = read(error, 'cause');
  return {
    ...kindOf(error),
    ...(cause === undefined ? {} : { cause: kindOf(cause) }),
    frames: framesOf(error),
  };
}

const SENT_KEYS = new Set(['type', 'code', 'cause', 'frames', 'group']);

/** What the window sends, since an `Error` can't cross to the app. Checked like any input. */
function sentError(value: unknown): LoggedError | undefined {
  // Asked first: nearly every record has no error, and reading a property of nothing is slow.
  if (typeof value !== 'object' || value === null) return undefined;
  const type = read(value, 'type');
  const frames = read(value, 'frames');
  if (typeof type !== 'string' || !Array.isArray(frames)) return undefined;
  if (Object.keys(value as object).some((key) => !SENT_KEYS.has(key))) return undefined;
  const cause = read(value, 'cause');
  return {
    ...typeAndCode(type, read(value, 'code')),
    ...(cause ? { cause: typeAndCode(read(cause, 'type'), read(cause, 'code')) } : {}),
    frames: frames.flatMap((frame) => parseFrame(`  at ${frame}`) ?? []).slice(0, MAX_FRAMES),
  };
}

function splitError(data: LogRecord['data']): { error?: LoggedError; data: LogRecord['data'] } {
  for (const name of ['error', 'err']) {
    const value = data?.[name];
    if (value === undefined) continue;
    // Anything can be thrown: a string there is an error's text as well.
    const error = (!isError(value) && sentError(value)) || describeError(value);
    const { [name]: _moved, ...rest } = data as Record<string, unknown>;
    return { error, data: rest };
  }
  return { data };
}

const slug = (text: string) =>
  text
    .slice(0, 200)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 80);

const eventOf = (scope: string, msg: string) => `${slug(scope)}.${slug(msg)}`;

/** FNV-1a. Not for secrets: it only tells one fault from another. */
function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++)
    value = Math.imul(value ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return value.toString(16).padStart(8, '0');
}

/** Line and column are left out, so that one fault keeps its group from build to build. */
function groupOf(event: string, error: LoggedError): string {
  const places = error.frames.slice(0, 3).map((frame) => frame.replace(/:\d+:\d+(?=\)?$)/, ''));
  return hash(JSON.stringify([event, error.type, error.code, places]));
}

/**
 * One JSONL record per line — no trailing newline (the sink owns line termination). `mask` is for a
 * writer that has more to hide than secrets, and has to hide those too.
 */
export function formatRecord(r: LogRecord, source: LogSource, mask: Mask = redactText): string {
  const found = splitError(r.data);
  // Redacted here so that no writer can forget to.
  const { scope, msg, data } = redactRecord({ ...r, data: found.data }, mask);
  const event = eventOf(scope, msg);
  const error = found.error && (redactValue(found.error, new Set(), mask) as LoggedError);
  return JSON.stringify({
    time: new Date(r.ts).toISOString(),
    severity: r.level.toUpperCase(),
    event,
    message: msg,
    scope,
    trace_id: r.traceId,
    service: source.service,
    version: source.version,
    instance: source.instance,
    attributes: data && Object.keys(data).length > 0 ? data : undefined,
    error: error && { ...error, group: groupOf(event, error) },
  });
}

const WINDOW_MS = 60_000;
const PER_WINDOW = 10;
const MAX_GROUPS = 200;

type Window = { from: number; admitted: number; repeats: number; summary: LogRecord };

// What makes one refusal a repeat of another.
const REFUSAL_KEYS = ['action', 'route', 'method', 'result'];

/** The group of a record's error, as `formatRecord` writes it. */
export function errorGroup(r: LogRecord): string | undefined {
  const { error } = splitError(r.data);
  return error && groupOf(eventOf(r.scope, r.msg), error);
}

/** One window a minute for each group: `PER_WINDOW` records, then a count of the rest. */
function createWindows() {
  // In the order their windows opened.
  const windows = new Map<string, Window>();

  function end(group: string, window: Window, out: LogRecord[]): void {
    windows.delete(group);
    const { summary, repeats } = window;
    if (repeats) out.push({ ...summary, data: { ...summary.data, repeats } });
  }

  function flush(now: number, out: LogRecord[]): void {
    for (const [group, window] of windows) {
      const age = now - window.from;
      // Below zero the clock was set back: waiting for it to catch up could hide a fault for hours.
      if (age >= 0 && age < WINDOW_MS) break;
      end(group, window, out);
    }
  }

  /** `kept` is all that the count repeats of the record it stands for. */
  function admit(group: string, r: LogRecord, kept: LogRecord['data'], out: LogRecord[]): void {
    const open = windows.get(group);
    if (!open) {
      const oldest = windows.size < MAX_GROUPS ? undefined : windows.entries().next().value;
      if (oldest) end(oldest[0], oldest[1], out);
      const { ts, level, scope, msg } = r;
      const summary = { ts, level, scope, msg, data: kept };
      windows.set(group, { from: ts, admitted: 1, repeats: 0, summary });
      out.push(r);
    } else if (open.admitted < PER_WINDOW) {
      open.admitted++;
      out.push(r);
    } else {
      open.repeats++;
      // The count is dated by the last one it stands for.
      open.summary.ts = r.ts;
    }
  }

  return { admit, flush };
}

/**
 * Limits how often one fault or one refusal is written. A refusal is a `warn` record with a
 * `result` and no error; a program that writes them at another level asks with `repeats`. No
 * timer: a count comes out with a later record, or at `flush`.
 */
export function createErrorLimiter() {
  const faults = createWindows();
  // Kept apart, so that a flood of refusals can't push a fault's count out early.
  const refusals = createWindows();

  function flush(now: number): LogRecord[] {
    const out: LogRecord[] = [];
    faults.flush(now, out);
    refusals.flush(now, out);
    return out;
  }

  function admit(r: LogRecord, o: { repeats?: boolean } = {}): LogRecord[] {
    const out = flush(r.ts);
    const { error } = splitError(r.data);
    const event = eventOf(r.scope, r.msg);
    if (error) faults.admit(groupOf(event, error), r, { error }, out);
    else if (r.data?.result !== undefined && (r.level === 'warn' || o.repeats)) {
      const { data } = r;
      const kept = Object.fromEntries(
        REFUSAL_KEYS.flatMap((key) => (data[key] === undefined ? [] : [[key, data[key]]])),
      );
      refusals.admit(JSON.stringify([event, kept]), r, kept, out);
    } else out.push(r);
    return out;
  }

  return { admit, flush };
}

const REDACTED = '[redacted]';

type Mask = (text: string) => string;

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
function redactValue(value: unknown, open: Set<object>, mask: Mask): unknown {
  if (typeof value === 'string') return mask(value);
  if (!value || typeof value !== 'object') return value;
  if (isError(value)) return redactValue(describeError(value), open, mask);
  if (open.has(value)) return '[circular]';
  open.add(value);
  const out = hasToJson(value)
    ? redactValue(value.toJSON(), open, mask)
    : Array.isArray(value)
      ? value.map((item) => redactValue(item, open, mask))
      : redactObject(value as Record<string, unknown>, open, mask);
  open.delete(value);
  return out;
}

function redactObject(
  obj: Record<string, unknown>,
  open: Set<object>,
  mask: Mask,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    // A path or an address can be a name too.
    const name = /[\\/]/.test(key) ? mask(key) : key;
    out[name] = isSecretName(key) ? REDACTED : redactValue(value, open, mask);
  }
  return out;
}

/**
 * Deep-mask values under a secret name, and secret shapes in every string. Recurses through
 * nested objects and arrays. Non-mutating: returns a fresh structure.
 */
export function redact(
  data: Record<string, unknown> | undefined,
  mask: Mask = redactText,
): Record<string, unknown> | undefined {
  if (data === undefined) return undefined;
  return redactObject(data, new Set([data]), mask);
}

export function redactRecord(r: LogRecord, mask: Mask = redactText): LogRecord {
  const out: LogRecord = { ...r, scope: mask(r.scope), msg: mask(r.msg) };
  if (r.data) out.data = redact(r.data, mask);
  return out;
}
