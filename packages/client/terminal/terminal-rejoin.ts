import { SERVER_REATTACH_HISTORY_LINES } from '@conduit/workspace/contracts/terminal-runtime';
import type { TermGeometry } from '@conduit/workspace/protocol';
import type { Terminal } from '@xterm/xterm';

/** How hc starts every paint, and what it writes before the history and again before the screen. */
const PAINT = '\x18\x1b[!p';
const CLEAR = '\x1b[H\x1b[2J';
const CLEAR_HISTORY = '\x1b[3J';
/** So many lines have to be the same, with so many different ones among them. */
const SAME_LINES = 8;
const DIFFERENT_LINES = 4;
const LINK = '\x1b\\]8;[^\x07\x1b]*(?:\x07|\x1b\\\\)';
const STYLE = '\x1b\\[[\\d;:]*m';
const ESCAPE = '\x1b(?:\\][^\x07\x1b]*(?:\x07|\x1b\\\\)|\\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])';
const every = (pattern: string) => new RegExp(pattern, 'g');
const RESET = '\x1b[0m';

export interface RejoinTarget {
  rows: number;
  resize(cols: number, rows: number): void;
  write(data: string, callback?: () => void): void;
  buffer: { normal: Pick<Terminal['buffer']['normal'], 'baseY' | 'getLine'> };
}

/**
 * Everything written to one terminal, in order. What a paint adds depends on what is there, so it is worked out once
 * all before it is drawn, and what comes after it waits.
 */
export function createTerminalWriter(term: RejoinTarget, remote: boolean) {
  let held: (() => void)[] | null = null;
  let disposed = false;
  let exited = false;
  function inOrder(write: () => void) {
    if (held) held.push(write);
    else write();
  }
  return {
    inOrder,
    dispose() {
      disposed = true;
    },
    /** What is painted next is another program, and has nothing to join. */
    exit(write: () => void) {
      exited = true;
      inOrder(write);
    },
    /** `play` writes the paint, for which it gets what to write and whether the lines from before stay. */
    paint(
      data: string,
      size: TermGeometry | undefined,
      play: (joined: ReturnType<typeof rejoin>) => void,
    ) {
      const another = exited;
      exited = false;
      // A terminal of this computer is only sent history that it doesn't have.
      if (!remote || another) return inOrder(() => play({ data, kept: false }));
      inOrder(() => {
        held = [];
        term.write('', () => {
          if (disposed) return;
          const waiting = held ?? [];
          held = null;
          // Another size moves lines between the screen and the history.
          if (size) term.resize(size.cols, size.rows);
          play(rejoin(term, data));
          for (const write of waiting) inOrder(write);
        });
      });
    },
  };
}

/** hc breaks long lines without a mark and may skip over blanks, so only what is printed is compared. */
const printed = (text: string) => text.replace(/\s+/g, '');

/** The end of what scrolled off here: at least `length` of its text, or all there is. */
function scrolledOff({ buffer: { normal } }: RejoinTarget, length: number) {
  const rows: string[] = [];
  let found = 0;
  let row = normal.baseY - 1;
  for (; row >= 0 && found < length; row--) {
    const text = printed(normal.getLine(row)?.translateToString(true) ?? '');
    rows.push(text);
    found += text.length;
  }
  const blanks = rows.findIndex(Boolean);
  return { text: rows.reverse().join(''), rows, blanks, whole: row < 0 };
}

/** The last lines, enough of them to be recognised, or null. */
function lastLines(rows: readonly string[]): string | null {
  const different = new Set<string>();
  let lines = 0;
  for (let row = rows.length - 1; row >= 0; row--) {
    if (!rows[row]) continue;
    lines++;
    different.add(rows[row]);
    if (lines >= SAME_LINES && different.size >= DIFFERENT_LINES) return rows.slice(row).join('');
  }
  return null;
}

/** How much of the start of `sent` the text ends with, at most. Linear: a progress bar is one character over and over. */
export function overlap(text: ArrayLike<string>, sent: ArrayLike<string>): number {
  const back = new Int32Array(sent.length + 1);
  for (let i = 1, same = 0; i < sent.length; i++) {
    while (same && sent[i] !== sent[same]) same = back[same];
    if (sent[i] === sent[same]) same++;
    back[i + 1] = same;
  }
  let same = 0;
  for (let i = Math.max(0, text.length - sent.length); i < text.length; i++) {
    while (same && (same === sent.length || text[i] !== sent[same])) same = back[same];
    if (text[i] === sent[same]) same++;
  }
  return same;
}

/** Where the text from here ends in what the machine sent. `differs` is the first place where only its last lines are. */
function meet(
  here: ReturnType<typeof scrolledOff>,
  sent: string,
  complete: boolean,
): { at: number } | { differs: number } | null {
  // The machine still has everything from the start, so what is here is how it begins.
  if (complete && here.whole && sent.startsWith(here.text)) return { at: here.text.length };
  const known = lastLines(here.rows);
  if (known === null) return null;
  // All before the place has to be here too, as the same lines can come again later. Of several places this is the
  // last, so a log that repeats doesn't grow at each drop.
  const end = overlap(here.text, sent);
  if (end >= known.length) return { at: end };
  const first = sent.indexOf(known);
  return first < 0 ? null : { differs: first + known.length };
}

/** The colours and the link that the skipped rows leave switched on. */
function styleAfter(skipped: string): string {
  const link = skipped.match(every(LINK))?.at(-1) ?? '';
  const since = skipped.slice(Math.max(0, skipped.lastIndexOf(RESET)));
  return link + (since.match(every(STYLE)) ?? []).join('');
}

/**
 * hc can't continue where a viewer left off: each attach brings its last history lines again. A terminal that already
 * shows some gets only the new ones, below its own. Without a place where both meet there is a gap, and the paint
 * replaces what was there, unless older lines would be lost that the last ones show to belong to it.
 */
export function rejoin(term: RejoinTarget, paint: string): { data: string; kept: boolean } {
  const start = paint.indexOf(CLEAR);
  if (!paint.startsWith(PAINT) || start < 0 || term.buffer.normal.baseY === 0)
    return { data: paint, kept: true };
  const from = start + CLEAR.length;
  const to = paint.indexOf(CLEAR, from);
  // It has no history to show twice.
  if (to < 0) return { data: paint, kept: true };
  const replaced = {
    data: `${paint.slice(0, from)}${CLEAR_HISTORY}${paint.slice(from)}`,
    kept: false,
  };
  const history = paint.slice(from, to).replace(/(?:\r?\n)+$/, '');
  const rows = history.split('\r\n');
  const ends: number[] = [];
  let all = '';
  for (const row of rows) {
    all += printed(row.replace(every(ESCAPE), ''));
    ends.push(all.length);
  }
  const sent = all + printed(paint.slice(to).replace(every(ESCAPE), ''));
  const here = scrolledOff(term, sent.length);
  const place = meet(here, sent, rows.length < SERVER_REATTACH_HISTORY_LINES);
  // More would be lost than shows twice, and the next drop can join on what is added now.
  if (place && 'differs' in place && here.text.length >= place.differs) {
    // The paint clears the screen, and what is on it may be nowhere else.
    const scrolled = `\x1b[${term.rows}H${'\n'.repeat(term.rows)}`;
    return { data: paint.slice(0, start) + scrolled + paint.slice(start), kept: true };
  }
  if (!place || 'differs' in place) return replaced;
  const met = place.at;
  let next = ends.findIndex((end) => end >= met);
  if (next >= 0 && ends[next] === met) {
    next++;
    for (let blanks = here.blanks; blanks > 0 && ends[next] === met; blanks--) next++;
  }
  const head = paint.slice(0, from);
  if (next < 0 || next >= rows.length) return { data: head + paint.slice(to), kept: true };
  const style = styleAfter(rows.slice(0, next).join('\r\n'));
  // Enough new lines to move the last of them off the screen, and not one more.
  const news = `${style}${rows.slice(next).join('\r\n')}${RESET}\r\n${'\n'.repeat(term.rows - 1)}`;
  return { data: head + news + paint.slice(to), kept: true };
}
