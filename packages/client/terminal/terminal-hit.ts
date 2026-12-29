import { buildMatcher, excerpt } from '@conduit/workspace/content-search';
import {
  FIND_LIMITS,
  type TerminalRowLine,
  type TerminalRows,
  terminalRowLines,
} from '@conduit/workspace/contracts/find';

/** A terminal match that a search of the machine found, to be shown in the pane. */
export interface TerminalHit {
  term: string;
  matchCase?: boolean;
  text: string;
  /** Lines that show the same text, below the one that was found. */
  sameBelow: number;
}

interface Buffers {
  active: { type: 'normal' | 'alternate' };
  normal: TerminalRows;
  alternate: TerminalRows;
}

/** Where to select: a row of the buffer on screen, a cell, and how many cells from there. */
export interface HitPlace {
  row: number;
  col: number;
  length: number;
}

function cellAt(buffer: TerminalRows, line: TerminalRowLine, offset: number) {
  let n = line.rowStarts.length - 1;
  while (line.rowStarts[n] > offset) n--;
  const row = line.firstRow + n;
  const cells = buffer.getLine(row);
  let end = line.rowStarts[n];
  for (let x = 0; cells && x < cells.length; x++) {
    const cell = cells.getCell(x);
    const width = cell?.getWidth();
    if (!cell || !width) continue;
    end += cell.getChars().length || 1;
    if (end > offset) return { row, x, width };
  }
  return null;
}

/**
 * The line of the hit, found as the engine found it (apps/engine/workbench/find/terminal-lines.ts). Null when this
 * terminal can't show it.
 */
export function findHit(buffers: Buffers, cols: number, hit: TerminalHit): HitPlace | null {
  const built = buildMatcher({ text: hit.term, matchCase: hit.matchCase });
  if ('error' in built) return null;
  const onAlternate = buffers.active.type === 'alternate';
  const shown = onAlternate ? [buffers.normal, buffers.alternate] : [buffers.normal];
  let below = 0;
  for (let b = shown.length - 1; b >= 0; b--) {
    const lines = terminalRowLines(shown[b]);
    for (let i = lines.length - 1; i >= 0; i--) {
      const [match] = built.match(lines[i].text);
      if (!match) continue;
      const { text } = excerpt(lines[i].text, match.col, match.len, FIND_LIMITS.text);
      if (text !== hit.text || below++ !== hit.sameBelow) continue;
      // The history can't be scrolled to while a full-screen program has the screen.
      if (onAlternate && b === 0) return null;
      const start = cellAt(shown[b], lines[i], match.col);
      const end = cellAt(shown[b], lines[i], match.col + match.len - 1);
      if (!start || !end) return null;
      const length = (end.row - start.row) * cols + end.x + end.width - start.x;
      return { row: start.row, col: start.x, length };
    }
  }
  return null;
}

// Longer than the pause between the history and the screen of one start.
const QUIET_MS = 400;

/** Says when a pane's history is all there, as it can arrive in more than one paint. */
export function createPaintSettle(settled: () => void) {
  let ready = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function painting() {
    clearTimeout(timer);
    timer = undefined;
    ready = false;
  }
  function painted() {
    painting();
    timer = setTimeout(() => {
      ready = true;
      settled();
    }, QUIET_MS);
  }
  return {
    painting,
    painted,
    /** Output as it comes. It never ends, so it must not put off a wait that runs. */
    live() {
      if (!ready && timer === undefined) painted();
    },
    ready: () => ready,
    dispose: painting,
  };
}
