import { buildMatcher, excerpt } from '@conduit/workspace/content-search';
import { FIND_LIMITS } from '@conduit/workspace/contracts/find';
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

/** Wrapped rows joined, without the blank lines at the end. */
function linesOf(buffer: IBuffer): string[] {
  const lines: string[] = [];
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    // A row that wraps is full, so its spaces are part of the line.
    const text = line.translateToString(false);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  const trimmed = lines.map((line) => line.trimEnd());
  while (trimmed.length && !trimmed[trimmed.length - 1]) trimmed.pop();
  return trimmed;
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
    const sameBelow = below.get(line) ?? 0;
    below.set(line, sameBelow + 1);
    if (!hit) continue;
    if (matches.length === FIND_LIMITS.place) return { matches, more: true };
    matches.push({ ...excerpt(line, hit.col, hit.len, FIND_LIMITS.text), sameBelow });
  }
  return { matches, more: false };
}
