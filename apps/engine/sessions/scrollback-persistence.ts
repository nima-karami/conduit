import { judgePersistedVersion } from '@conduit/workspace/contracts/session-identity';
import type { ReplayRun, TermGeometry } from '@conduit/workspace/protocol';

/**
 * A run of raw PTY output (UTF-8 string, ANSI intact) and the PTY size it was addressed at.
 * ConPTY paints absolutely, so bytes are only meaningful at their own size. No geometry: a v1
 * file, or an invalid size on disk — replayed at the pane's size, as before v2.
 */
export interface ScrollbackSegment {
  data: string;
  geometry?: TermGeometry;
}

/** A session's scrollback ring: oldest segment first, trimmed to the cap (newest-wins). */
export type ScrollbackRing = ScrollbackSegment[];

export interface PersistedScrollback {
  version: 2;
  sessionId: string;
  segments: ScrollbackRing;
  /**
   * Characters of `segments` recorded before the session's current launch. Optional, so a file
   * without it still reads as version 2 (v0.51 never wrote it, and ignores it).
   */
  beforeLaunch?: number;
  /**
   * The generation of the launch that `beforeLaunch` marks. Optional like it. Without it the mark may be of an earlier
   * launch than the one that runs, as the file isn't written while saving is off.
   */
  launchGeneration?: number;
}

// Far beyond any real pane; only here so a corrupt file can't ask xterm for a huge buffer.
const MAX_GEOMETRY = 2000;

function validGeometry(cols: unknown, rows: unknown): TermGeometry | undefined {
  const ok = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= MAX_GEOMETRY;
  return ok(cols) && ok(rows) ? { cols, rows } : undefined;
}

// 256 KiB trailing window per session: bytes (not lines) because the stream is raw ANSI
// with no reliable line boundaries without parsing. Bounds memory + disk deterministically.
export const SCROLLBACK_CAP_BYTES = 256 * 1024;

const sameGeometry = (a?: TermGeometry, b?: TermGeometry) =>
  a === b || (!!a && !!b && a.cols === b.cols && a.rows === b.rows);

// Below this a chunk is folded into the previous one (a bounded copy); above it, it stands alone.
// Keeps the entry count down for chatty streams without re-copying the whole window per chunk.
const FOLD_BELOW = 4096;

interface RingEntry {
  data: string;
  geometry?: TermGeometry;
  /** Continues the entry before it: one segment in `toRing()`. */
  cont: boolean;
}

const entryOf = (data: string, geometry: TermGeometry | undefined, cont: boolean): RingEntry =>
  geometry ? { data, geometry, cont } : { data, cont };

/**
 * The ring as a chunk list, so a full window trims from the head without re-flattening 256K
 * chars per append (string concat + slice does). Same semantics as `appendToRing`: onto the last
 * segment when the size is unchanged, else a new one; trim from the head to `cap`, a partly
 * trimmed head keeping its geometry. Segments are only joined by `toRing()`.
 */
export class RingBuffer {
  private entries: RingEntry[] = [];
  private head = 0;
  private cached: ScrollbackRing | undefined;
  /** Bumps on every change, so a writer can tell whether anything moved since it last looked. */
  version = 0;
  /** Characters held; written only by this class. */
  charCount = 0;

  static from(ring: ScrollbackRing): RingBuffer {
    const b = new RingBuffer();
    for (const s of ring) {
      b.entries.push(entryOf(s.data, s.geometry, false));
      b.charCount += s.data.length;
    }
    return b;
  }

  append(chunk: string, geometry: TermGeometry | undefined, cap: number): void {
    this.version++;
    this.cached = undefined;
    const last =
      this.entries.length > this.head ? this.entries[this.entries.length - 1] : undefined;
    if (last && sameGeometry(last.geometry, geometry)) {
      if (last.data.length < FOLD_BELOW) last.data += chunk;
      else this.entries.push(entryOf(chunk, geometry, true));
    } else {
      this.entries.push(entryOf(chunk, geometry, false));
    }
    this.charCount += chunk.length;
    let excess = this.charCount - cap;
    while (excess > 0) {
      const first = this.entries[this.head];
      if (first.data.length <= excess) {
        this.head++;
        excess -= first.data.length;
        this.charCount -= first.data.length;
      } else {
        first.data = first.data.slice(excess);
        this.charCount -= excess;
        excess = 0;
      }
    }
    if (this.head > 1024 && this.head * 2 > this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }

  /** The segments, oldest first. Cached until the next append. */
  toRing(): ScrollbackRing {
    if (this.cached) return this.cached;
    const out: ScrollbackRing = [];
    for (let i = this.head; i < this.entries.length; i++) {
      const e = this.entries[i];
      const prev = out[out.length - 1];
      if (e.cont && i > this.head && prev) prev.data += e.data;
      else out.push(e.geometry ? { data: e.data, geometry: e.geometry } : { data: e.data });
    }
    this.cached = out;
    return out;
  }
}

/**
 * Append `chunk`, recorded at `geometry`, to the ring: onto the last segment when the size is
 * unchanged, else as a new segment. Then trim from the head across segments to `cap` chars.
 * Pure — returns a new ring. Hot paths hold a `RingBuffer` instead.
 */
export function appendToRing(
  ring: ScrollbackRing,
  chunk: string,
  geometry: TermGeometry | undefined,
  cap: number,
): ScrollbackRing {
  const b = RingBuffer.from(ring);
  b.append(chunk, geometry, cap);
  return b.toRing();
}

/**
 * Append `chunk` to the running scrollback string, keeping at most the trailing `cap`
 * characters (newest-wins). A single chunk larger than `cap` is itself truncated to its
 * trailing `cap` chars — the newest bytes are always kept. Front truncation may slice
 * mid-ANSI-sequence; xterm tolerates a leading partial sequence at the very top of restored
 * history. Pure; no I/O.
 */
export function appendScrollback(prev: string, chunk: string, cap: number): string {
  const combined = prev + chunk;
  if (combined.length <= cap) return combined;
  return combined.slice(combined.length - cap);
}

/**
 * Newlines to write after restored history and before the new terminal's first output. That output
 * erases the screen in place, on every platform, so whatever history is still on it would be lost:
 * a screen of newlines moves it up into the scrollback, and the new screen is drawn right below.
 */
export function scrollbackReplayPadding(rows: number): string {
  return '\r\n'.repeat(Math.max(0, rows));
}

/**
 * Emulator-mode resets appended AFTER replayed scrollback on a cold relaunch, so a freshly
 * spawned shell doesn't inherit modes a dead TUI left set in the replayed history.
 *
 * Suffix, not prefix — it has to win over whatever the history sets. `?1049l` sits before the
 * DECSTBM/SGR resets so those land on the normal buffer.
 *
 * Framed in DECSC/DECRC because two of the resets MOVE the cursor: xterm runs DECRC for
 * `?1049l` even outside the alternate screen, and DECSTBM homes it. Unframed, everything written
 * next lands on row 1 over the history. SGR goes after the DECRC, which would otherwise restore
 * the history's last attributes.
 *
 * See docs/specs/archive/2026-08-20-scrollback-replay-neutralizer.md (incl. why the attach path is
 * deliberately exempt).
 */
export const REPLAY_MODE_NEUTRALIZER =
  '\x1b7\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1016l\x1b[?1049l\x1b[?2004l\x1b[?1l\x1b[?7h\x1b[r\x1b8\x1b[m';

// Ends the replay on a fresh line: xterm never reflows the cursor's row (reflowCursorLine), so
// the fit back to the pane would cut the dead session's last line to the pane's width.
const REPLAY_TAIL = `${REPLAY_MODE_NEUTRALIZER}\r\n`;
const RELAUNCH_LINE = '\x1b[2m— session relaunched —\x1b[0m\r\n';
export const RELAUNCH_MARKER = `\r\n${RELAUNCH_LINE}`;

export interface ColdReplay {
  data: string;
  runs: ReplayRun[];
  /** The bytes the replay adds after the ring, at the last run's size; the ring must record them. */
  tail?: ScrollbackSegment;
}

/**
 * The segments a replay applies: those with bytes, and a resize no output followed. That resize
 * still counts: a shrink pushes rows into xterm's scrollback, and the next output is addressed at
 * the cursor row the pseudoconsole was left at.
 */
const replayed = (ring: ScrollbackRing) => ring.filter((s) => s.data || s.geometry);

/** The ring as one string plus the runs that say which size each segment is written at. */
function replayOf(ring: ScrollbackRing, tail = ''): { data: string; runs: ReplayRun[] } {
  const segments = ring.some((s) => s.data) ? replayed(ring) : [];
  const texts = segments.map((s, i) => (i === segments.length - 1 ? s.data + tail : s.data));
  return {
    data: texts.join(''),
    runs: segments.map((s, i) =>
      s.geometry ? { length: texts[i].length, geometry: s.geometry } : { length: texts[i].length },
    ),
  };
}

/**
 * What a cold start writes before the new child exists: the history, then the neutralizer and a
 * newline. The replay is exactly the ring plus `tail`, so once the host records `tail` a later
 * replay shows what this one did. There is no "restored" marker: every ring segment opens with
 * ConPTY's spawn clear, which would erase it; the relaunch marker in `spawnPrelude` marks the
 * boundary.
 */
export function coldReplay(ring: ScrollbackRing): ColdReplay {
  const replay = replayOf(ring, REPLAY_TAIL);
  if (!replay.data) return { data: '', runs: [] };
  const lastGeometry = replayed(ring).at(-1)?.geometry;
  const tail: ScrollbackSegment = lastGeometry
    ? { data: REPLAY_TAIL, geometry: lastGeometry }
    : { data: REPLAY_TAIL };
  return { ...replay, tail };
}

/**
 * What a pane attaching to a LIVE child is sent: the ring as it is, run by run — no neutralizer,
 * marker or pad, since the child's modes are real and its stream has no break here.
 */
export function attachReplay(ring: ScrollbackRing): { data: string; runs: ReplayRun[] } {
  return replayOf(ring);
}

/**
 * The ring's first `chars` characters, segment geometry kept. A resize recorded exactly at the
 * cut belongs to what follows it, so it is left out.
 */
export function ringPrefix(ring: ScrollbackRing, chars: number): ScrollbackRing {
  const out: ScrollbackRing = [];
  let at = 0;
  for (const s of ring) {
    if (at >= chars) break;
    const data = s.data.slice(0, chars - at);
    out.push(s.geometry ? { data, geometry: s.geometry } : { data });
    at += data.length;
  }
  return out;
}

/** Where the last cold start's relaunch marker begins, for a ring with no recorded launch mark. */
export function lastRelaunchAt(ring: ScrollbackRing): number | undefined {
  const at = ring
    .map((s) => s.data)
    .join('')
    .lastIndexOf(RELAUNCH_LINE);
  return at < 0 ? undefined : at;
}

/** The ring without its first `chars`, each kept segment still at the size it was recorded at. */
export function ringFrom(ring: ScrollbackRing, chars: number): ScrollbackRing {
  const kept: ScrollbackRing = [];
  let at = 0;
  let size: TermGeometry | undefined;
  for (const segment of ring) {
    size = segment.geometry ?? size;
    const end = at + segment.data.length;
    if (end > chars) {
      const data = segment.data.slice(Math.max(0, chars - at));
      // The first one kept may have followed one that set the size.
      const geometry = kept.length ? segment.geometry : size;
      kept.push(geometry ? { data, geometry } : { data });
    }
    at = end;
  }
  return kept;
}

/** A ring as a search replays it: `clear` empties the terminal before that segment is written. */
export type SearchedRing = (ScrollbackSegment & { clear?: true })[];

/** The ring with such a point after its first `chars`. */
export function withClearAt(ring: ScrollbackRing, chars: number): SearchedRing {
  const marked: SearchedRing = [];
  let at = 0;
  let done = false;
  for (const segment of ring) {
    const end = at + segment.data.length;
    if (!done && end > chars) {
      const before = segment.data.slice(0, chars - at);
      if (before) marked.push({ ...segment, data: before });
      marked.push({ ...segment, data: segment.data.slice(chars - at), clear: true });
      done = true;
    } else marked.push(segment);
    at = end;
  }
  if (!done) marked.push({ data: '', clear: true });
  return marked;
}

/**
 * What a cold start writes right after spawning — in the same tick, so it precedes the child's
 * first output: the relaunch marker, then (when history was replayed) the padding that lifts
 * that history clear of the new screen. A replay always gets the marker — the new child
 * under old history is a relaunch whichever way it started — and needs no leading newline, as
 * the replay already ended on a fresh line. The pad covers the taller of the pane and the
 * history's last recorded size: a pane hidden when the replay ends can't fit back, and stays at
 * the recorded size.
 */
export function spawnPrelude(
  rows: number,
  opts: { relaunched: boolean; replayed: boolean; recordedRows?: number },
): string {
  if (!opts.replayed) return opts.relaunched ? RELAUNCH_MARKER : '';
  const padRows = Math.max(rows, opts.recordedRows ?? 0);
  return RELAUNCH_LINE + scrollbackReplayPadding(padRows);
}

/** On disk a segment is `{cols, rows, data}`, or `{data}` when its size is unknown. */
export function serializeScrollback(p: PersistedScrollback): string {
  return JSON.stringify({
    version: p.version,
    sessionId: p.sessionId,
    segments: p.segments.map((s) =>
      s.geometry ? { ...s.geometry, data: s.data } : { data: s.data },
    ),
    ...(p.beforeLaunch === undefined ? {} : { beforeLaunch: p.beforeLaunch }),
    ...(p.launchGeneration === undefined ? {} : { launchGeneration: p.launchGeneration }),
  });
}

function restoreSegments(raw: unknown): ScrollbackRing | null {
  if (!Array.isArray(raw)) return null;
  const ring: ScrollbackRing = [];
  for (const s of raw) {
    if (!s || typeof s !== 'object') return null;
    const { data, cols, rows } = s as { data?: unknown; cols?: unknown; rows?: unknown };
    if (typeof data !== 'string') return null;
    const geometry = validGeometry(cols, rows);
    ring.push(geometry ? { data, geometry } : { data });
  }
  return ring;
}

export type ScrollbackRestore =
  | { kind: 'empty' }
  | { kind: 'newer' }
  | { kind: 'ok'; scrollback: PersistedScrollback };

export function restoreScrollback(blob: string | undefined): ScrollbackRestore {
  const empty: ScrollbackRestore = { kind: 'empty' };
  if (!blob) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== 'object') return empty;
  const p = parsed as {
    version?: unknown;
    sessionId?: unknown;
    data?: unknown;
    segments?: unknown;
    beforeLaunch?: unknown;
    launchGeneration?: unknown;
  };
  if (judgePersistedVersion('scrollback-<id>.json', p.version) === 'newer')
    return { kind: 'newer' };
  if (typeof p.sessionId !== 'string') return empty;
  if (p.version === 1) {
    return typeof p.data === 'string'
      ? {
          kind: 'ok',
          scrollback: { version: 2, sessionId: p.sessionId, segments: [{ data: p.data }] },
        }
      : empty;
  }
  if (p.version !== 2) return empty;
  const segments = restoreSegments(p.segments);
  if (!segments) return empty;
  const total = segments.reduce((n, s) => n + s.data.length, 0);
  const before = p.beforeLaunch;
  const beforeLaunch =
    typeof before === 'number' && Number.isInteger(before) && before >= 0 && before <= total
      ? before
      : undefined;
  const generation = p.launchGeneration;
  const launchGeneration =
    beforeLaunch !== undefined && typeof generation === 'number' && Number.isInteger(generation)
      ? generation
      : undefined;
  return {
    kind: 'ok',
    scrollback: {
      version: 2,
      sessionId: p.sessionId,
      segments,
      ...(beforeLaunch === undefined ? {} : { beforeLaunch }),
      ...(launchGeneration === undefined ? {} : { launchGeneration }),
    },
  };
}
