import {
  aboutAnswer,
  createLoadSums,
  isTimed,
  LONGEST_MS,
  type LoadKind,
  type LoadTimes,
  parseLoadTimes,
  SLOW_MS,
} from '@conduit/workspace/contracts/load-times';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { langFromPath } from '@conduit/workspace/lang';
import { mediaKindForPath, pdfKindForPath } from '@conduit/workspace/media-kind';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { changesLoad, diffLoad, fileLoad, folderLoad, terminalLoad } from './load-times';

// see docs/specs/2026-12-26-observability.md §12

/** The loads a request is for. Another machine's request names its files as that machine does. */
function askedBy(message: WebviewToHost, at: (id: string) => string): string[] {
  switch (message.type) {
    case 'readFile':
      return message.requestId === undefined ? [fileLoad(at(message.path))] : [];
    case 'readDir':
      return [folderLoad(at(message.path))];
    case 'readDiff':
      return message.maxBytes === undefined ? [diffLoad(at(message.path), message)] : [];
    case 'visible':
      return message.ids.map((id) => changesLoad(at(id)));
    case 'changes:subscribe':
      return message.sessionIds.map((id) => changesLoad(at(id)));
    case 'term:start':
      return [terminalLoad(at(message.sessionId))];
    default:
      return [];
  }
}
function answeredBy(message: HostToWebview): string | null {
  switch (message.type) {
    case 'fileContent':
      return message.requestId === undefined ? fileLoad(message.doc.path) : null;
    case 'dirEntries':
      return folderLoad(message.path);
    case 'fileDiff':
      return message.maxBytes === undefined ? diffLoad(message.doc.path, message) : null;
    case 'repoDelta':
      return changesLoad(message.sessionId);
    case 'term:data':
    case 'term:exit':
      return terminalLoad(message.sessionId);
    default:
      return null;
  }
}

function kindOfPath(path: string): LoadKind {
  if (pdfKindForPath(path)) return 'pdf';
  const language = langFromPath(path);
  const text = language === 'markdown' || language === 'html' ? language : 'text';
  return mediaKindForPath(path) ?? text;
}

interface Load {
  kind: LoadKind;
  here: boolean;
  since: number;
  /** For an agent: when this window had it, and what of it the person then waits for. */
  arrived?: number;
  on?: string;
  connection?: string;
  left?: number;
  answered?: number;
  times?: LoadTimes | null;
  bytes?: number;
  /** The answer was a terminal, which has no read. */
  attached?: true;
  failed: boolean;
  drawing: boolean;
}
type Data = Record<string, unknown>;
export interface LoadsDeps {
  /** Goes on only while the window runs. */
  now(): number;
  /** The wall clock, which a sleep moves on. */
  wall(): number;
  hidden(): boolean;
  /** When the click or key that led to this happened, or null. */
  pressed(): number | null;
  /** Runs once what was just rendered is on screen. */
  painted(run: () => void): void;
  write(level: 'info' | 'warn', message: 'opened' | 'abandoned', data: Data, trace?: string): void;
  writeSum(data: Data): void;
}

const TICK_MS = 1000;
/** A window that stood still this long says nothing about a load. */
const STILL_MS = 20_000;
const DRIFT_MS = 1500;

export function createLoads(d: LoadsDeps) {
  const loads = new Map<string, Load>();
  const sums = createLoadSums(d.writeSum);
  let ticking: ReturnType<typeof setInterval> | undefined;
  let last = { now: 0, wall: 0 };

  function remove(key: string) {
    loads.delete(key);
    if (loads.size) return;
    clearInterval(ticking);
    ticking = undefined;
  }
  const place = ({ kind, here }: Load) => ({
    kind,
    where: here ? 'here' : 'other',
    via: here ? 'pipe' : 'relay',
  });
  function abandon(key: string, load: Load, why: 'left' | 'paused' | 'no-answer') {
    remove(key);
    // After a sleep nobody knows how long the person waited.
    const waited = why === 'paused' ? {} : { durationMs: Math.round(d.now() - load.since) };
    d.write('info', 'abandoned', { ...place(load), why, ...waited });
  }
  /** Asked before any clock is read: a sleep must not end up in a duration. */
  function check() {
    const now = d.now();
    const wall = d.wall();
    const passed = now - last.now;
    const paused = passed > STILL_MS || Math.abs(wall - last.wall - passed) > DRIFT_MS;
    last = { now, wall };
    for (const [key, load] of [...loads])
      if (paused) abandon(key, load, 'paused');
      else if (now - load.since > LONGEST_MS) abandon(key, load, 'no-answer');
  }

  function steps(load: Load, end: number): Data {
    const { answered, left, times } = load;
    if (answered === undefined) return { cached: true };
    const waited = left === undefined ? 0 : answered - left;
    const { accessMs = 0, readMs = 0, queueMs, ahead } = times ?? {};
    const restMs = Math.max(0, Math.round(waited) - accessMs - readMs - (queueMs ?? 0));
    return {
      ...(!load.here && {
        connectMs: Math.round((left ?? answered) - (load.arrived ?? load.since)),
      }),
      ...(load.attached
        ? { attachMs: Math.round(waited) }
        : times
          ? { accessMs, readMs, ...(queueMs !== undefined && { queueMs, ahead }), restMs }
          : { waitMs: Math.round(waited) }),
      drawMs: Math.round(end - answered),
      ...(load.bytes !== undefined && { bytes: load.bytes }),
      ...(load.attached && load.connection && { connectionId: load.connection }),
    };
  }
  function finish(key: string, load: Load, end: number) {
    remove(key);
    const { kind, here, arrived, failed } = load;
    const durationMs = Math.round(end - load.since);
    const slow = durationMs > SLOW_MS[kind][here ? 'here' : 'other'];
    if (here && !slow && !failed && (kind === 'folder' || kind === 'terminal'))
      return sums.add(kind, durationMs);
    const data = {
      ...place(load),
      ...(arrived !== undefined && { arriveMs: Math.round(arrived - load.since) }),
      ...steps(load, end),
      durationMs,
      ...(failed && { result: 'failed' }),
      slow,
    };
    d.write(slow || failed ? 'warn' : 'info', 'opened', data, load.times?.trace);
  }

  /** An agent also waits for what it shows. */
  const waitingFor = (key: string) =>
    [...loads].filter(([k, load]) => k === key || load.on === key);

  return {
    /** Somebody waits for this from now on. Asked for twice, they wait since the first time. */
    begin(key: string, kind: LoadKind | 'file', id: string, on?: string) {
      if (d.hidden()) return;
      if (loads.size) check();
      const now = d.now();
      const here = split(id).machine === null;
      const held = loads.get(key);
      if (held) {
        if (on === undefined) return;
        held.on = on;
        if (held.arrived !== undefined) return;
        held.arrived = now;
        if (here) held.left = now;
        return;
      }
      if (!loads.size) {
        last = { now, wall: d.wall() };
        ticking = setInterval(check, TICK_MS);
      }
      const since = d.pressed() ?? now;
      loads.set(key, {
        kind: kind === 'file' ? kindOfPath(id) : kind,
        here,
        since,
        ...(on !== undefined && { on, arrived: now }),
        ...(here && { left: on === undefined ? since : now }),
        failed: false,
        drawing: false,
      });
    },
    /** An agent that isn't open yet shows something else now. */
    follow(key: string, on: string) {
      const load = loads.get(key);
      if (load && !load.drawing) load.on = on;
    },
    /** The request went to another machine. Sent again on a new connection, it left only then. */
    left(machine: string, message: WebviewToHost, connection: string) {
      if (!loads.size) return;
      for (const key of askedBy(message, (id) => qualify(machine, id))) {
        for (const [, load] of waitingFor(key)) {
          if (load.answered !== undefined || load.connection === connection) continue;
          load.connection = connection;
          load.left = d.now();
        }
      }
    },
    answered(message: HostToWebview) {
      const key = loads.size ? answeredBy(message) : null;
      if (key === null) return;
      for (const [k, load] of waitingFor(key)) {
        // The Changes list is there once its last repository is.
        if (load.answered !== undefined && load.kind !== 'changes') continue;
        load.answered = d.now();
        if (!isTimed(message)) {
          load.attached = true;
          continue;
        }
        const { kind, bytes, failed } = aboutAnswer(message);
        if (k === key) load.kind = kind;
        load.bytes = bytes;
        load.failed = failed;
        load.times = parseLoadTimes(message.times);
      }
    },
    /** It is rendered. An agent is open once what it shows is. */
    drawn(key: string, failed = false) {
      const done = waitingFor(key).filter(([, load]) => !load.drawing);
      if (!done.length) return;
      for (const [, load] of done) load.drawing = true;
      d.painted(() => {
        check();
        const end = d.now();
        for (const [k, load] of done) {
          if (loads.get(k) !== load) continue;
          load.failed ||= failed;
          finish(k, load, end);
        }
      });
    },
    /** The person went on before it was there. */
    leave(key: string) {
      const load = loads.get(key);
      if (load && !load.drawing) abandon(key, load, 'left');
    },
    /** Nobody sees a hidden window, and it draws only now and then. */
    drop() {
      for (const key of [...loads.keys()]) remove(key);
    },
    close: sums.flush,
  };
}
