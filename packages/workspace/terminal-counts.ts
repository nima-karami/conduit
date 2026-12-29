/** The terminal that output is written into, at the moment it parses it. */
export interface TerminalSize {
  cols: number;
  rows: number;
  /** Lines of history the terminal keeps above the screen. */
  scrollback: number;
}

export interface CountCap {
  cap(chunk: string): string[];
  resize(to: { cols: number; rows: number }): void;
}

const MAX_PARAM = 0x7fffffff;
/** Sequences in one piece: xterm gives the event loop back only between writes. */
const PIECE_SEQUENCES = 32;
/** The same for output without sequences: a line feed can be as much work as one. */
const PIECE_LENGTH = 4096;
/** A repeat of more characters than this is work enough for a piece of its own. */
const LONG_REPEAT = 1000;
/** Characters in one cell, marks included, up to which any repeat of it is written. */
const SHORT_CELL = 8;
/** Characters a repeat of a longer cell may write. */
const LONG_CELL_REPEAT = 2000;

const ESC = 0x1b;
const CSI = 0x9b;
const BOM = 0xfeff;

// Where the reader is, following the states of xterm's parser that matter here.
const TEXT = 0;
const ESCAPE = 1;
const ENTRY = 2;
const PARAM = 3;
const INTERMEDIATE = 4;
const IGNORE = 5;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The count to send in place of `count`, with the same screen, cursor and history after it. */
function sameAs(final: string, count: number, size: TerminalSize, tallest: number): number {
  const { rows, scrollback } = size;
  // xterm has no terminal narrower than this, whatever it is asked for.
  const cols = Math.max(size.cols, 2);
  // A cursor at the last (or first) tab stop stays there.
  if (final === 'I' || final === 'Z') return Math.min(count, cols);
  // Once every line of the region is blank, one more moves nothing.
  if (final !== 'b') return Math.min(count, rows);
  // A repeat also writes history. Once that and the screen are full of the character, only the place
  // in the line is left of the count. A line holds cols or floor(cols / 2) of them.
  // xterm's second screen can keep as many lines as the terminal ever had rows.
  const full = (Math.max(rows + scrollback, tallest) + 2) * cols;
  const half = Math.max(1, Math.floor(cols / 2));
  const cycle = (cols / gcd(cols, half)) * half;
  return count < full + cycle ? count : full + ((count - full) % cycle);
}

/**
 * Takes a stream of terminal output chunk by chunk and returns it in pieces to write one by one.
 * It has to be told every size of the terminal, also one that no output came at.
 * A sequence whose count is over what the terminal can use gets a smaller one that does the same.
 * Nothing is held back: the smaller count goes in just before the final character, as a new sequence
 * that cancels the one already sent.
 */
export function createCountCap(start: TerminalSize): CountCap {
  let size = start;
  let tallest = start.rows;
  let state = TEXT;
  let count = 0;
  /** The first parameter has ended: xterm reads no other one for a count. */
  let ended = false;
  /** With a prefix or an intermediate character it is another sequence. */
  let plain = true;
  let sequences = 0;

  const open = () => {
    state = ENTRY;
    count = 0;
    ended = false;
    plain = true;
  };

  const cap = (chunk: string) => {
    const pieces: string[] = [];
    const cut = (text: string) => {
      for (let at = 0; at === 0 || at < text.length; at += PIECE_LENGTH)
        pieces.push(text.slice(at, at + PIECE_LENGTH));
    };
    let piece = '';
    let from = 0;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are terminal sequences.
    const introducer = /[\x1b\x9b]/g;
    for (let i = 0; i < chunk.length; i += 1) {
      if (state === TEXT) {
        introducer.lastIndex = i;
        const next = introducer.exec(chunk);
        if (!next) break;
        i = next.index;
      }
      const code = chunk.charCodeAt(i);
      if (code === ESC || code === CSI) {
        if (++sequences >= PIECE_SEQUENCES) {
          cut(piece + chunk.slice(from, i));
          piece = '';
          from = i;
          sequences = 0;
        }
        if (code === CSI) open();
        else state = ESCAPE;
        continue;
      }
      // xterm drops this one before its parser sees it.
      if (code === BOM) continue;
      if (code === 0x18 || code === 0x1a || (code >= 0x80 && code < 0xa0)) {
        state = TEXT;
        continue;
      }
      // The other control characters run where they are and leave the sequence open.
      if (code < 0x20 || code === 0x7f) continue;
      if (code >= 0xa0) {
        if (state !== IGNORE) state = TEXT;
        continue;
      }
      if (state === ESCAPE) {
        if (code === 0x5b) open();
        else state = TEXT;
      } else if (code >= 0x40) {
        if (state !== IGNORE && plain) {
          const final = chunk[i] as string;
          if ('bILMSTZ'.includes(final)) {
            const same = sameAs(final, count, size, tallest);
            // Ends this piece at the next sequence.
            if (final === 'b' && same > LONG_REPEAT) sequences = PIECE_SEQUENCES;
            if (same < count) {
              piece += `${chunk.slice(from, i)}\x1b[${same}`;
              from = i;
            }
          }
        }
        state = TEXT;
      } else if (state !== IGNORE) {
        if (code < 0x30) {
          plain = false;
          state = INTERMEDIATE;
        } else if (state === INTERMEDIATE) {
          state = IGNORE;
        } else if (code >= 0x3c) {
          if (state === ENTRY) {
            plain = false;
            state = PARAM;
          } else state = IGNORE;
        } else {
          state = PARAM;
          if (code > 0x39) ended = true;
          else if (!ended) count = Math.min(count * 10 + code - 0x30, MAX_PARAM);
        }
      }
    }
    cut(piece + chunk.slice(from));
    return pieces;
  };
  return {
    cap,
    resize(to) {
      size = { ...size, ...to };
      tallest = Math.max(tallest, to.rows);
    },
  };
}

/** `createCountCap` for output that is all there at once. */
export function capCounts(text: string, size: TerminalSize): string[] {
  return createCountCap(size).cap(text);
}

interface Cells {
  parser: {
    registerCsiHandler(
      id: { final: string },
      handler: (params: (number | number[])[]) => boolean,
    ): unknown;
  };
  buffer: {
    active: {
      baseY: number;
      cursorX: number;
      cursorY: number;
      getLine(y: number): { getCell(x: number): { getChars(): string } | undefined } | undefined;
    };
  };
}

/**
 * A repeat copies whole cells, so its count alone does not bound the work: next to an over-long cell
 * a large one is left out, and there the screen differs on purpose.
 */
export function refuseHugeRepeats(term: Cells): void {
  term.parser.registerCsiHandler({ final: 'b' }, ([count]) => {
    const buffer = term.buffer.active;
    const line = buffer.getLine(buffer.baseY + buffer.cursorY);
    // Which of these xterm repeats depends on the width of the last character, which it keeps to itself.
    const longest = Math.max(
      ...[-2, -1, 0].map((at) => line?.getCell(buffer.cursorX + at)?.getChars().length ?? 0),
    );
    return longest > SHORT_CELL && longest * Math.max(Number(count), 1) > LONG_CELL_REPEAT;
  });
}
