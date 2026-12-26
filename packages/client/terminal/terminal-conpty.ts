import type { ReplayRun, WindowsPtyInfo } from '@conduit/workspace/protocol';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import type { ITerminalOptions } from '@xterm/xterm';

/** The first ConPTY that leaves reflow to the terminal; xterm reflows only from it on. */
const XTERM_REFLOW_BUILD = 21376;

/**
 * xterm's buffer follows the pseudoconsole's resize semantics only when told which one it is:
 * otherwise a taller pane pulls history into the viewport, and ConPTY's top-anchored repaint
 * overwrites it. Construction-time, because a cold replay resizes before any live output.
 */
export function windowsPtyOptions(
  info: WindowsPtyInfo | undefined,
): Pick<ITerminalOptions, 'windowsPty' | 'reflowCursorLine'> {
  if (!info) return {};
  return {
    windowsPty: { backend: info.backend, buildNumber: info.buildNumber },
    // xterm cuts the line being typed at a narrower width, for the shell to draw again. A ConPTY that
    // leaves reflow to the terminal wraps that line itself and never sends it again.
    reflowCursorLine: info.buildNumber >= XTERM_REFLOW_BUILD,
  };
}

// Structural, so the real terminal and the headless one in tests both fit.
interface ReplayTarget {
  resize(cols: number, rows: number): void;
  write(data: string, callback?: () => void): void;
  options: Pick<ITerminalOptions, 'windowsPty'>;
}

/**
 * Write a cold replay run by run, each at the size it was recorded at (a run without one at the
 * pane's, via `fitToPane`), then `done` — which fits back to the pane. ConPTY output is absolutely
 * addressed, so replayed at any other width it re-wraps and clamps into garbage; at its own width
 * it lands as recorded and xterm reflows it on the way back. Every size change rides the write
 * queue: xterm runs a write's callback before parsing the next write, so output queued before the
 * replay never sees a recorded size, and output queued after it sees only what `done` leaves.
 *
 * On an older ConPTY xterm leaves reflow to conhost, which takes no part in a replay, so the
 * replay raises the build to one xterm reflows for and puts the real one back after `done`'s fit.
 * The backend stays: without it a taller recorded run would pull history under ConPTY's repaint.
 * xterm reads the option at each resize (Buffer.ts `_isReflowEnabled`, the rows-grow branch).
 */
export function writeReplay(
  term: ReplayTarget,
  data: string,
  runs: readonly ReplayRun[],
  fitToPane: () => void,
  done: () => void,
): void {
  const real = term.options.windowsPty;
  const raised =
    real?.buildNumber !== undefined && real.buildNumber < XTERM_REFLOW_BUILD
      ? { ...real, buildNumber: XTERM_REFLOW_BUILD }
      : undefined;
  if (raised) {
    term.write('', () => {
      term.options.windowsPty = raised;
    });
  }
  let at = 0;
  for (const run of runs) {
    const g = run.geometry;
    term.write('', g ? () => term.resize(g.cols, g.rows) : fitToPane);
    term.write(data.slice(at, at + run.length));
    at += run.length;
  }
  term.write(data.slice(at), () => {
    try {
      done();
    } finally {
      if (raised) term.options.windowsPty = real;
    }
  });
}

interface UnicodeTarget {
  loadAddon(addon: Unicode11Addon): void;
  unicode: { activeVersion: string };
}

/**
 * conhost advances two cells for emoji and wide CJK; xterm's default Unicode 6 tables advance
 * one, so ConPTY's absolute repaints land a cell (then a row) off on any line holding one.
 */
export function matchConhostCellWidths(term: UnicodeTarget): void {
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
}
