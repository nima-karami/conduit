import {
  type ScreenSnapshot,
  STYLE_DIM,
  STYLE_PLAIN,
} from '@conduit/workspace/conduit-mcp/screen-verdict';
import { keepSecondScreenInSize, lacksLines } from '@conduit/workspace/second-screen';
import { createCountCap } from '@conduit/workspace/terminal-counts';
import { boundTerminalMemory } from '@conduit/workspace/terminal-memory';
import { type IBufferLine, Terminal } from '@xterm/headless';

/** Spec §2.4 D6: a lazy model replays this much of the output it missed. */
export const SCREEN_TAIL_BYTES = 64 * 1024;

const rowText = (line: IBufferLine | undefined) => line?.translateToString(true).trimEnd() ?? '';

/** A style mask aligned char-for-char with rowText(line), which is `length` long. */
function styleMask(line: IBufferLine | undefined, length: number): string {
  let mask = '';
  const cell = line?.getCell(0);
  if (!line || !cell) return mask;
  for (let x = 0; x < line.length && mask.length < length; x += 1) {
    if (!line.getCell(x, cell)) break;
    // The trailing half of a wide char: translateToString skips it too.
    if (cell.getWidth() === 0) continue;
    const n = (cell.getChars() || ' ').length;
    mask += (cell.isDim() ? STYLE_DIM : STYLE_PLAIN).repeat(n);
  }
  return mask.slice(0, length);
}

/**
 * Host-side screen models for sessions with messaging: the gate needs the rendered screen, and
 * the PTY's raw tail can't rebuild a differentially repainted one (spec §2 "Screen model").
 * Headless only — never a renderer xterm or a WebGL addon (CLAUDE.md, Terminal).
 */
export interface SessionScreens {
  /** Starts the model; output kept by keepTail is replayed into it first, then dropped. */
  start(sessionId: string, cols: number, rows: number): void;
  /**
   * A new PTY generation of a session whose model starts later: drops any model and tail, then keeps
   * the last tailBytes of output, and the resizes between them, until start (spec §2.4 D6). Takes
   * the PTY's size at spawn.
   */
  keepTail(sessionId: string, cols: number, rows: number): void;
  feed(sessionId: string, data: string): void;
  resize(sessionId: string, cols: number, rows: number): void;
  dispose(sessionId: string): void;
  snapshot(sessionId: string): Promise<ScreenSnapshot | undefined>;
  has(sessionId: string): boolean;
  /** Fed UTF-8 bytes the model hasn't parsed yet; the runtime bounds it (C1 SCREEN_BACKLOG_MAX_BYTES). */
  backlog(sessionId: string): number;
}

interface Size {
  cols: number;
  rows: number;
}

interface ModelInput {
  write(data: string, parsed?: () => void): void;
  resize(size: Size): void;
}

/** What a seeded model replays: it starts at `size`, then applies `steps` in order. */
interface TailReplay {
  size: Size;
  steps: Array<string | Size>;
}

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();
// One encode buffer for every tail: a chunk is copied out of it before push returns, so the bound
// stays one preallocated ring per tail (review S4).
let scratch = new Uint8Array(0);

/**
 * Where a cut tail starts cleanly: just after its first newline, else at its first ESC, else
 * nowhere. Both are ASCII, so this also skips a leading partial UTF-8 character, and no partial
 * CSI/OSC is replayed as text (review S3). Modes set before the cut are lost (spec §14).
 */
function cleanStart(bytes: Uint8Array): number {
  const nl = bytes.indexOf(0x0a);
  if (nl !== -1) return nl + 1;
  const esc = bytes.indexOf(0x1b);
  return esc === -1 ? bytes.length : esc;
}

/**
 * The last `cap` UTF-8 bytes of a stream, in one preallocated ring, with the PTY resizes between
 * them: bytes replay at the size they were written at (review S2).
 */
class OutputTail {
  private readonly ring: Uint8Array;
  /** Bytes ever pushed; stream byte n sits at ring[n % cap] while n >= total - cap. */
  private total = 0;
  /** Output was dropped, so the oldest kept byte may sit mid-character or mid-sequence. */
  private cut = false;
  /** Resizes after `head`'s, each before the stream byte at `at`. */
  private resizes: Array<Size & { at: number }> = [];
  constructor(
    private readonly cap: number,
    /** The size the oldest kept byte was written at. */
    private head: Size,
  ) {
    this.ring = new Uint8Array(cap);
  }
  push(data: string) {
    // Only the last cap bytes survive, and no UTF-16 unit encodes to less than one byte.
    const s = data.length > this.cap ? data.slice(-this.cap) : data;
    if (scratch.length < s.length * 3) scratch = new Uint8Array(s.length * 3);
    const n = utf8.encodeInto(s, scratch).written;
    const kept = scratch.subarray(Math.max(0, n - this.cap), n);
    const at = (this.total + n - kept.length) % this.cap;
    const first = Math.min(kept.length, this.cap - at);
    this.ring.set(kept.subarray(0, first), at);
    this.ring.set(kept.subarray(first), 0);
    this.total += n;
    if (s !== data || this.total > this.cap) this.cut = true;
    this.foldResizes(this.total - this.cap);
  }
  resize(cols: number, rows: number) {
    const last = this.resizes.at(-1);
    // Resizes with no output between them: only the last one matters.
    if (last?.at === this.total) this.resizes.pop();
    this.resizes.push({ cols, rows, at: this.total });
  }
  /** Resizes before stream byte `from` only set the size that byte is written at. */
  private foldResizes(from: number) {
    while (this.resizes[0] && this.resizes[0].at <= from) {
      const { cols, rows } = this.resizes[0];
      this.head = { cols, rows };
      this.resizes.shift();
    }
  }
  replay(): TailReplay {
    const len = Math.min(this.total, this.cap);
    const start = this.total - len;
    const bytes = new Uint8Array(len);
    const at = start % this.cap;
    const first = Math.min(len, this.cap - at);
    bytes.set(this.ring.subarray(at, at + first));
    bytes.set(this.ring.subarray(0, len - first), first);
    let pos = this.cut ? cleanStart(bytes) : 0;
    this.foldResizes(start + pos);
    const steps: TailReplay['steps'] = [];
    for (const { cols, rows, at: end } of this.resizes) {
      steps.push(fromUtf8.decode(bytes.subarray(pos, end - start)), { cols, rows });
      pos = end - start;
    }
    if (pos < len) steps.push(fromUtf8.decode(bytes.subarray(pos)));
    return { size: this.head, steps };
  }
}

export function createSessionScreens(
  opts: {
    scrollback?: number;
    tailBytes?: number;
    /** A resize broke this session's model, which is gone: only a full paint makes a right one. */
    onBroken?(sessionId: string): void;
    /** This xterm is built differently, so its second screen isn't kept in size or its memory isn't bounded. */
    onUnknownXterm?(): void;
  } = {},
): SessionScreens {
  const terms = new Map<string, Terminal>();
  const tails = new Map<string, OutputTail>();
  const tailBytes = opts.tailBytes ?? SCREEN_TAIL_BYTES;
  /** Snapshots waiting on a model's write callback, per model. */
  const waiting = new Map<Terminal, Set<(s: ScreenSnapshot | undefined) => void>>();
  /** Each model's way in: capped output, and resizes in order with it (review F1). */
  const inputs = new WeakMap<Terminal, ModelInput>();
  // Without history xterm 6 loses lines when a resize wraps text anew; one line is enough.
  const scrollback = opts.scrollback ?? 1;
  const unparsed = new WeakMap<Terminal, number>();

  // A disposed model answers its waiters now: xterm may parse the dead backlog first, or never
  // call back, and the gate must not wait on a session that is gone.
  const dispose = (sessionId: string) => {
    tails.delete(sessionId);
    const term = terms.get(sessionId);
    if (!term) return;
    terms.delete(sessionId);
    const pending = waiting.get(term);
    waiting.delete(term);
    for (const resolve of pending ?? []) resolve(undefined);
    term.dispose();
  };

  /**
   * xterm parses writes later but resizes at once, so a resize waits its turn: the bytes before it
   * are parsed at their own size, which is also the size their counts are capped for.
   */
  const modelInput = (sessionId: string, term: Terminal, start: Size): ModelInput => {
    const counts = createCountCap({ ...start, scrollback });
    return {
      write(data, parsed) {
        const pieces = counts.cap(data);
        for (const piece of pieces.slice(0, -1)) term.write(piece);
        term.write(pieces.at(-1) ?? '', parsed);
      },
      resize(to) {
        // xterm would refuse it too, but only later and from a timer, where nobody can catch it.
        if (!Number.isInteger(to.cols) || !Number.isInteger(to.rows))
          throw new RangeError('A terminal size needs whole numbers.');
        counts.resize(to);
        term.write('', () => {
          if (terms.get(sessionId) !== term) return;
          term.resize(to.cols, to.rows);
          if (keepSecondScreenInSize(term) === 'unknown') opts.onUnknownXterm?.();
          if (!lacksLines(term)) return;
          // The net under both corrections: a later write to a missing line throws from xterm's own
          // timer, which ends the process. It still parses what is queued after a dispose, so the
          // lines come back first.
          term.reset();
          dispose(sessionId);
          opts.onBroken?.(sessionId);
        });
      },
    };
  };

  return {
    start(sessionId, cols, rows) {
      const seed = tails.get(sessionId)?.replay();
      dispose(sessionId);
      const size = seed?.size ?? { cols, rows };
      const term = new Terminal({ ...size, allowProposedApi: true, scrollback });
      if (boundTerminalMemory(term) === 'unknown') opts.onUnknownXterm?.();
      // Nobody clicks a link in a model, so it keeps none.
      term.parser.registerOscHandler(8, () => true);
      terms.set(sessionId, term);
      const input = modelInput(sessionId, term, size);
      inputs.set(term, input);
      if (!seed) return;
      for (const step of seed.steps) {
        if (typeof step === 'string') input.write(step);
        else input.resize(step);
      }
      input.resize({ cols, rows });
    },
    keepTail(sessionId, cols, rows) {
      dispose(sessionId);
      tails.set(sessionId, new OutputTail(tailBytes, { cols, rows }));
    },
    feed(sessionId, data) {
      const term = terms.get(sessionId);
      if (!term) {
        tails.get(sessionId)?.push(data);
        return;
      }
      const bytes = Buffer.byteLength(data);
      unparsed.set(term, (unparsed.get(term) ?? 0) + bytes);
      inputs.get(term)?.write(data, () => unparsed.set(term, (unparsed.get(term) ?? 0) - bytes));
    },
    resize(sessionId, cols, rows) {
      const term = terms.get(sessionId);
      if (term) inputs.get(term)?.resize({ cols, rows });
      else tails.get(sessionId)?.resize(cols, rows);
    },
    dispose,
    snapshot(sessionId) {
      const term = terms.get(sessionId);
      if (!term) return Promise.resolve(undefined);
      // An empty write's callback fires once every earlier write is parsed.
      return new Promise((resolve) => {
        let set = waiting.get(term);
        if (!set) {
          set = new Set();
          waiting.set(term, set);
        }
        set.add(resolve);
        term.write('', () => {
          if (!waiting.get(term)?.delete(resolve)) return;
          const buf = term.buffer.active;
          const lines: string[] = [];
          for (let y = 0; y < term.rows; y += 1)
            lines.push(rowText(buf.getLine(buf.viewportY + y)));
          const cursorY = buf.cursorY + buf.baseY - buf.viewportY;
          const cursorLine = buf.getLine(buf.viewportY + cursorY);
          resolve({
            lines,
            cursorY,
            cursorX: buf.cursorX,
            cursorRowStyles: styleMask(cursorLine, lines[cursorY]?.length ?? 0),
          });
        });
      });
    },
    has(sessionId) {
      return terms.has(sessionId);
    },
    backlog(sessionId) {
      const term = terms.get(sessionId);
      return term ? (unparsed.get(term) ?? 0) : 0;
    },
  };
}
