import { buildMatcher, excerpt } from '@conduit/workspace/content-search';
import { FIND_LIMITS, terminalRowLines } from '@conduit/workspace/contracts/find';
import type { WindowsPtyInfo } from '@conduit/workspace/protocol';
import { type IBuffer, Terminal } from '@xterm/headless';
import type { ScrollbackRing } from '../../sessions/scrollback-persistence';

export interface TerminalMatch {
  text: string;
  at: [number, number];
  /** Lines with the same text below this one, so the pane can pick the same one of several. */
  sameBelow: number;
}

// More than the ring's bytes can make of rows that hold something.
const LINES = 100_000;

/** Without the blank lines at the end. */
function linesOf(buffer: IBuffer): string[] {
  const lines = terminalRowLines(buffer).map((line) => line.text);
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}

/** What a terminal that was fed this ring holds: its history, then the screen of a full-screen program. */
export async function terminalLines(
  ring: ScrollbackRing,
  windowsPty?: WindowsPtyInfo | null,
): Promise<string[]> {
  const first = ring.find((segment) => segment.geometry)?.geometry;
  const terminal = new Terminal({
    ...(first ?? { cols: 80, rows: 24 }),
    scrollback: LINES,
    allowProposedApi: true,
    // Its messages quote the output.
    logLevel: 'off',
    ...(windowsPty ? { windowsPty } : {}),
  });
  try {
    for (const { data, geometry } of ring) {
      if (geometry && (geometry.cols !== terminal.cols || geometry.rows !== terminal.rows))
        terminal.resize(geometry.cols, geometry.rows);
      // Written before the next resize: the bytes are only meaningful at their own size.
      await new Promise<void>((done) => terminal.write(data, done));
    }
    const { active, normal, alternate } = terminal.buffer;
    return active.type === 'alternate'
      ? [...linesOf(normal), ...linesOf(alternate)]
      : linesOf(normal);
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
