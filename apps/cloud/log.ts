import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import { currentTrace } from '@conduit/node-support/trace';
import {
  createErrorLimiter,
  describeError,
  errorGroup,
  formatRecord,
  type LoggedError,
  type LogRecord,
  type LogSource,
} from '@conduit/protocol/log-record';
import { networkErrorCode } from '@conduit/protocol/network/result';

// A name, a code or a type from anywhere else can be text, so only these are written.
const TYPES = [
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'AggregateError',
  'AbortError',
  'TimeoutError',
  'ZodError',
];
const CODES =
  /^(MISSING_PROXY_ADDRESS|PROVIDER_API|TOKEN_EXCHANGE|ERR_SQLITE_ERROR|ERR_SQLITE_BUSY|EACCES|ENOSPC|ECONNREFUSED|ETIMEDOUT|ENOENT|EIO|ESOCKET|EAUTH|ECONNECTION)$/;

/** `route` is one of our own patterns, filled in as the routes are registered. */
export type Kind = 'id' | 'number' | 'route' | readonly string[] | { list: Fields };
type Fields = Record<string, Kind>;
type Event = { level: LogRecord['level']; message: string; fields: Fields; limited?: true };

export const declaredRoutes = new Set(['unmatched']);

const places = [
  'handler',
  'stop',
  'tick',
  'relay',
  'directory',
  'mail',
  'invites',
  'control',
  'recovery',
  'sign_in',
  'proxy',
  'library',
] as const;
export type Place = (typeof places)[number];

const gitSteps = [
  'ls-tree',
  'cat-file',
  'hash-object',
  'read-tree',
  'update-index',
  'write-tree',
  'commit-tree',
  'update-ref',
  'reflog',
  'gc',
] as const;
const faultFields: Record<Place, Fields> = {
  ...(Object.fromEntries(places.map((place) => [place, {}])) as Record<Place, Fields>),
  library: {
    route: 'route',
    task: ['startup', 'maintenance'],
    exit: 'number',
    step: gitSteps,
    reason: ['cannot lock ref', 'timed out', 'git operation failed'],
  },
};

const request = (level: Event['level'], message: string): Event => ({
  level,
  message,
  limited: true,
  fields: {
    route: 'route',
    result: ['ok', ...networkErrorCode.options],
    status: 'number',
    durationMs: 'number',
  },
});

/**
 * Everything Conduit Cloud can write. The part before the dot is the record's scope, and the message
 * spells the part after it.
 */
export const events = {
  'cloud.ready': { level: 'info', message: 'ready', fields: { port: 'number' } },
  'cloud.start_failed': { level: 'fatal', message: 'start failed', fields: {} },
  'process.uncaught_error': { level: 'fatal', message: 'uncaught error', fields: {} },
  'invites.key_replaced': { level: 'warn', message: 'key replaced', fields: {} },
  'request.refused': request('info', 'refused'),
  'request.failed': request('error', 'failed'),
  'request.slow': request('warn', 'slow'),
  'traffic.summary': {
    level: 'info',
    message: 'summary',
    fields: { seconds: 'number', relayBytes: 'number' },
  },
  'health.summary': {
    level: 'info',
    message: 'summary',
    fields: {
      rssMb: 'number',
      heapMb: 'number',
      loopDelayP99Ms: 'number',
      requests: 'number',
      refused: 'number',
      faults: 'number',
      aborted: 'number',
      routes: {
        list: {
          route: 'route',
          count: 'number',
          faults: 'number',
          p50Ms: 'number',
          p95Ms: 'number',
        },
      },
      relayConnections: 'number',
      errorGroups: { list: { group: 'id', count: 'number' } },
      databaseMb: 'number',
      freeDiskMb: 'number',
      droppedFields: 'number',
      droppedLines: 'number',
    },
  },
  ...(Object.fromEntries(
    places.map((place) => [
      `${place}.fault`,
      { level: 'error', message: 'fault', fields: faultFields[place] },
    ]),
  ) as Record<`${Place}.fault`, Event>),
} satisfies Record<string, Event>;
export type EventName = keyof typeof events;

export interface CloudLog {
  /** Never throws. */
  event(name: EventName, fields?: Record<string, unknown>, error?: unknown): void;
  /** What was counted since the last call, for `health.summary`. */
  counted(): {
    droppedFields: number;
    droppedLines: number;
    errorGroups: { group: string; count: number }[];
  };
  /** Writes the counts of repeats still open. */
  close(): void;
}

/** Lines waiting for a slow journal stay in memory, so past this they are dropped. */
const BACKLOG_BYTES = 1024 * 1024;
const MAX_GROUPS = 200;

export function createCloudLog(o: {
  version: string;
  /** `last` is set for a record the process may not outlive. False says the line was dropped. */
  write?: (line: string, last: boolean) => boolean | void;
  now?: () => number;
}): CloudLog {
  const now = o.now ?? Date.now;
  const source: LogSource = {
    service: 'conduit-cloud',
    version: o.version,
    instance: randomUUID(),
  };
  const limiter = createErrorLimiter();
  let droppedFields = 0;
  let droppedLines = 0;
  const groups = new Map<string, number>();
  let watching = false;

  function toStdout(line: string, last: boolean): boolean {
    if (!watching) {
      // As with `console`: a log that can't be written must not end the service.
      process.stdout.on('error', () => droppedLines++);
      watching = true;
    }
    if (last) writeSync(1, `${line}\n`);
    else if (process.stdout.writableLength > BACKLOG_BYTES) return false;
    else process.stdout.write(`${line}\n`);
    return true;
  }
  const write = o.write ?? toStdout;

  function fits(kind: Kind, value: unknown): unknown {
    if (kind === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof kind === 'object' && 'list' in kind)
      return Array.isArray(value) ? value.map((item) => declared(kind.list, item)) : undefined;
    if (typeof value !== 'string') return undefined;
    if (kind === 'id') return /^[0-9a-f]{8,32}$/.test(value) ? value : undefined;
    return (kind === 'route' ? declaredRoutes.has(value) : kind.includes(value))
      ? value
      : undefined;
  }

  function declared(kinds: Fields, given: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(given ?? {})) {
      if (value === undefined) continue;
      const fitted = Object.hasOwn(kinds, name) ? fits(kinds[name], value) : undefined;
      if (fitted === undefined) droppedFields++;
      else out[name] = fitted;
    }
    return out;
  }

  const known = ({ type, code }: { type: string; code?: string | number }) => ({
    type: TYPES.includes(type) ? type : 'Error',
    code: CODES.test(String(code)) ? String(code) : 'UNKNOWN',
  });

  function described(error: unknown): LoggedError {
    const { cause, frames, ...own } = describeError(error);
    return { ...known(own), ...(cause && { cause: known(cause) }), frames };
  }

  function send(records: LogRecord[]): void {
    for (const r of records) {
      let line = formatRecord(r, source);
      if (r.data?.error) {
        // Error Reporting reads this field.
        const record = JSON.parse(line);
        const frames = record.error.frames.map((frame: string) => `    at ${frame}`);
        record.stack_trace = [record.message, ...frames].join('\n');
        line = JSON.stringify(record);
      }
      if (write(line, r.level === 'fatal') === false) droppedLines++;
    }
  }

  /** A log that fails must not fail the caller. The line is counted as dropped. */
  function never(run: () => void): void {
    try {
      run();
    } catch {
      droppedLines++;
    }
  }

  return {
    event(name, fields, error) {
      never(() => {
        const spec: Event = events[name];
        const data = declared(spec.fields, fields);
        if (error !== undefined) data.error = described(error);
        const scope = name.slice(0, name.indexOf('.'));
        const r: LogRecord = {
          ts: now(),
          level: spec.level,
          scope,
          msg: spec.message,
          data,
          traceId: currentTrace(),
        };
        const group = errorGroup(r);
        if (group && (groups.has(group) || groups.size < MAX_GROUPS))
          groups.set(group, (groups.get(group) ?? 0) + 1);
        send(limiter.admit(r, { repeats: spec.limited }));
      });
    },
    counted() {
      const errorGroups = [...groups]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([group, count]) => ({ group, count }));
      const out = { droppedFields, droppedLines, errorGroups };
      droppedFields = 0;
      droppedLines = 0;
      groups.clear();
      return out;
    },
    close: () => never(() => send(limiter.flush(Number.POSITIVE_INFINITY))),
  };
}

/** Built in by `tools/build/build-network.mjs`. */
declare const CLOUD_VERSION: string | undefined;

/** The process's one log, as `console` is its one console. */
export const cloudLog = createCloudLog({
  version: typeof CLOUD_VERSION === 'string' ? CLOUD_VERSION : 'dev',
});

export function recordCrashes(): void {
  process.on('uncaughtExceptionMonitor', (error) =>
    cloudLog.event('process.uncaught_error', {}, error),
  );
}
