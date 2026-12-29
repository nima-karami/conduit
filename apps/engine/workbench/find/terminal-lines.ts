import { buildMatcher, excerpt } from '@conduit/workspace/content-search';
import { FIND_LIMITS, terminalRowLines } from '@conduit/workspace/contracts/find';
import type { WindowsPtyInfo } from '@conduit/workspace/protocol';
import { type IBuffer, Terminal } from '@xterm/headless';
import type { SearchedRing } from '../../sessions/scrollback-persistence';

export interface TerminalMatch {
  text: string;
  at: [number, number];
  /** Lines with the same text below this one, so the pane can pick the same one of several. */
  sameBelow: number;
}

// More than the ring's bytes can make of rows that hold something.
const LINES = 100_000;
// A row takes memory for every column, whether it holds anything there or not.
const CELLS = 4_000_000;

// A sequence that takes a count, with one of four digits or more: repeat, insert and delete lines, scroll, tab.
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are terminal sequences.
const COUNTED = /(\x1b\[|\x9b)(\d{4,})(?=([bLMSTIZ]))/g;

/**
 * The output with such a count no larger than the screen can use: xterm does one step for each, however few of them
 * change anything. A repeat fills at most the screen's cells, and the others at most its rows or columns.
 */
function bounded(data: string, cols: number, rows: number): string {
  return data.replace(COUNTED, (whole, introducer: string, count: string, final: string) => {
    const most = final === 'b' ? cols * rows : Math.max(cols, rows);
    return Number(count) > most ? `${introducer}${most}` : whole;
  });
}

/** Without the blank lines at the end. */
function linesOf(buffer: IBuffer): string[] {
  const lines = terminalRowLines(buffer).map((line) => line.text);
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}

/**
 * What a terminal that was fed this ring holds: its history, then the screen of a full-screen program. `lost`: it
 * filled up, so older rows fell out of the top.
 */
export async function terminalLines(
  ring: SearchedRing,
  windowsPty?: WindowsPtyInfo | null,
): Promise<{ lines: string[]; lost: boolean }> {
  const first = ring.find((segment) => segment.geometry)?.geometry;
  const widest = Math.max(first?.cols ?? 80, ...ring.map((s) => s.geometry?.cols ?? 0));
  const scrollback = Math.min(LINES, Math.floor(CELLS / widest));
  let lost = false;
  const terminal = new Terminal({
    ...(first ?? { cols: 80, rows: 24 }),
    scrollback,
    allowProposedApi: true,
    // Its messages quote the output.
    logLevel: 'off',
    ...(windowsPty ? { windowsPty } : {}),
  });
  // A full buffer counts as one that has dropped rows: the terminal doesn't say which of the two it is.
  const look = () => {
    lost ||= terminal.buffer.normal.length >= terminal.rows + scrollback;
  };
  try {
    for (const { data, geometry, clear } of ring) {
      // What the pane did at this point of the output.
      if (clear) {
        terminal.clear();
        lost = false;
      }
      if (geometry && (geometry.cols !== terminal.cols || geometry.rows !== terminal.rows)) {
        terminal.resize(geometry.cols, geometry.rows);
        look();
      }
      // Written before the next resize: the bytes are only meaningful at their own size.
      const shown = bounded(data, terminal.cols, terminal.rows);
      await new Promise<void>((done) => terminal.write(shown, done));
      look();
    }
    const { active, normal, alternate } = terminal.buffer;
    const lines =
      active.type === 'alternate' ? [...linesOf(normal), ...linesOf(alternate)] : linesOf(normal);
    return { lines, lost };
  } finally {
    terminal.dispose();
  }
}

/** The newest lines first. `more`: older ones match too. */
export function matchLines(
  lines: readonly string[],
  term: string,
  matchCase?: boolean,
): { matches: TerminalMatch[]; more: boolean } {
  const built = buildMatcher({ text: term, matchCase });
  const matches: TerminalMatch[] = [];
  if ('error' in built) return { matches, more: false };
  const below = new Map<string, number>();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const [hit] = built.match(line);
    if (!hit) continue;
    if (matches.length === FIND_LIMITS.place) return { matches, more: true };
    const shown = excerpt(line, hit.col, hit.len, FIND_LIMITS.text);
    // By what is shown: that is all the pane has to know the line by.
    const sameBelow = below.get(shown.text) ?? 0;
    below.set(shown.text, sameBelow + 1);
    matches.push({ ...shown, sameBelow });
  }
  return { matches, more: false };
}
