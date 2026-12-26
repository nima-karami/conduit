/**
 * What a remote terminal's line will look like once the program has handled the keys typed so far.
 * Pure: it knows the cursor's line, never the terminal. See docs/specs/2026-12-26-smooth-remote-typing.md.
 */
export interface Line {
  /** The buffer row, which the program may move while the text on it stays the same. */
  row: number;
  /** One entry for each column; an empty cell is a space. */
  cells: readonly string[];
  col: number;
  /** Everything from the cursor on is a dim hint, which the first letter replaces. */
  hint: boolean;
}
export interface PredictedLine extends Omit<Line, 'hint'> {
  /** The columns that differ from the terminal, cursor included: from, up to but not including to. */
  from: number;
  to: number;
}

/** The program has the key and shows something else: it doesn't echo, or is too busy to. */
const ECHO_MS = 300;
/** A redraw can arrive in pieces. */
const REDRAW_MS = 120;
/** After a key nobody can foresee, the line counts once the program had this long to redraw it. */
const QUIET_MS = 40;
/** Programs wrap a line before its last column. */
const EDGE = 4;

type Step = { key: string; seq: number; line: Line; sure: boolean; handledAt: number | null };

const LEFT = new Set(['\x1b[D', '\x1bOD']);
const RIGHT = new Set(['\x1b[C', '\x1bOC']);
/** Letters that take one cell in every terminal. Others wait for the machine, as every key did before. */
const NARROW = /^[ -~\u00a1-\u00ac\u00ae-\u02ff\u0370-\u0482\u048a-\u052f]$/u;

/** One entry for each key; null where nobody can tell what a key does. */
function keysOf(data: string): (string | null)[] {
  if (LEFT.has(data) || RIGHT.has(data)) return [data];
  return [...data].map((key) => (key === '\x7f' || NARROW.test(key) ? key : null));
}

const blank = (cell: string | undefined) => cell === undefined || cell === ' ';
/** Where the text at `col` ends. What stands apart from it, such as a border, doesn't move with it. */
function runEnd(cells: readonly string[], col: number) {
  let end = col;
  while (end < cells.length && !(blank(cells[end]) && blank(cells[end + 1]))) end++;
  return end;
}
function endOfText(cells: readonly string[]) {
  let end = cells.length;
  while (end > 0 && blank(cells[end - 1])) end--;
  return end;
}

function press(line: Line, key: string, floor: number): Line | null {
  const { col } = line;
  const cells = [...line.cells];
  if (LEFT.has(key)) return col > floor ? { ...line, col: col - 1 } : null;
  if (RIGHT.has(key))
    return !line.hint && col < endOfText(cells) ? { ...line, col: col + 1 } : null;
  if (key === '\x7f') {
    if (col <= floor) return null;
    const end = line.hint ? col : runEnd(cells, col);
    cells.splice(col - 1, 1);
    cells.splice(end - 1, 0, ' ');
    return { ...line, cells, col: col - 1, hint: false };
  }
  if (line.hint) cells.fill(' ', col);
  const end = runEnd(cells, col);
  if (col >= cells.length - EDGE || end >= cells.length - EDGE) return null;
  cells.splice(end, 1);
  cells.splice(col, 0, key);
  return { ...line, cells, col: col + 1, hint: false };
}

/** Only up to the cursor: hints and prompts to its right come and go by themselves. */
function same(a: Line, b: Line) {
  if (a.col !== b.col) return false;
  for (let i = 0; i < a.col; i++) if (a.cells[i] !== b.cells[i]) return false;
  return true;
}

export function createTypingPrediction() {
  let base: Line | null = null;
  /** The person didn't type what is left of this column, so it can't be deleted or entered. */
  let floor = 0;
  let steps: Step[] = [];
  let handled = 0;
  /** This program echoed a letter since the last key that could have changed that. */
  let proven = false;
  /** In an agent's own input box, which always echoes; not after a guess there was wrong. */
  let trusted = false;
  let burned = false;
  let oddSince: number | null = null;
  /** The last key nobody could foresee, and what was typed after it. */
  let barrier: {
    seq: number;
    handledAt: number | null;
    after: { key: string; seq: number }[];
  } | null = null;

  function start(line: Line) {
    base = line;
    floor = line.col;
  }
  function block(seq: number) {
    barrier = { seq, handledAt: null, after: [] };
  }
  function add(key: string | null, seq: number) {
    if (key === null) return block(seq);
    if (barrier) {
      barrier.after.push({ key, seq });
      return;
    }
    const before = steps.at(-1)?.line ?? base;
    const line = before && press(before, key, floor);
    if (!line) return block(seq);
    // A sign can be a command to the program, such as `!` or `?` in an empty input box.
    const sure = key.length > 1 || key === '\x7f' || /[\p{L}\p{N}]/u.test(key);
    steps.push({ key, seq, line, sure, handledAt: null });
  }
  function replay(line: Line, rest: readonly { key: string; seq: number }[], now: number) {
    base = line;
    steps = [];
    for (const { key, seq } of rest) add(key, seq);
    for (const step of steps) if (step.seq <= handled) step.handledAt = now;
  }
  function wrong(now: number) {
    const last = steps.at(-1)?.seq ?? handled;
    steps = [];
    oddSince = null;
    burned = true;
    proven = false;
    block(last);
    if (barrier && last <= handled) barrier.handledAt = now;
  }

  function check(line: Line, now: number) {
    if (barrier && barrier.handledAt !== null) {
      if (now - barrier.handledAt < QUIET_MS) return;
      const rest = barrier.after.filter(({ seq }) => seq > handled);
      barrier = null;
      proven = false;
      oddSince = null;
      start(line);
      return replay(line, rest, now);
    }
    if (steps.length === 0 || !base) return;
    for (let k = steps.length - 1; k >= 0; k--) {
      const step = steps[k];
      if (step.seq > handled || !same(step.line, line)) continue;
      if (steps.slice(0, k + 1).some(({ key }) => NARROW.test(key))) {
        proven = true;
        burned = false;
      }
      oddSince = null;
      const held = barrier;
      barrier = null;
      const rest = steps.slice(k + 1);
      const since = rest[0]?.handledAt;
      replay(line, rest, since ?? now);
      barrier ??= held;
      return;
    }
    if (same(base, line)) {
      base = { ...base, row: line.row };
      oddSince = null;
      const since = steps[0].handledAt;
      if (since !== null && now - since > ECHO_MS) wrong(now);
      return;
    }
    oddSince ??= now;
    if (now - oddSince > REDRAW_MS) wrong(now);
  }

  return {
    /** `seq` counts everything typed so far, this included. `inAgentBox`: the cursor is in an agent's input box. */
    typed(data: string, seq: number, line: Line, inAgentBox: boolean) {
      trusted = inAgentBox;
      if (!barrier && steps.length === 0) {
        if (!base || !same(base, line)) {
          if (base) proven = false;
          start(line);
        } else base = line;
      }
      for (const key of keysOf(data)) add(key, seq);
    },
    /** The machine has given the program everything up to `seq`. */
    handled(seq: number, line: Line, now: number) {
      handled = Math.max(handled, seq);
      for (const step of steps) if (step.seq <= handled) step.handledAt ??= now;
      if (barrier && barrier.seq <= handled) barrier.handledAt ??= now;
      check(line, now);
    },
    /** The terminal has drawn something, or time has passed. */
    check,
    /** The keys were not delivered, or the screen was replaced. */
    reset() {
      base = null;
      steps = [];
      barrier = null;
      proven = false;
      oddSince = null;
    },
    /** When time alone can settle something, so `check` must be called then. */
    due(): number | null {
      if (barrier && barrier.handledAt !== null) return barrier.handledAt + QUIET_MS;
      if (steps.length === 0) return null;
      if (oddSince !== null) return oddSince + REDRAW_MS;
      return steps[0].handledAt === null ? null : steps[0].handledAt + ECHO_MS;
    },
    /** Something is still open. */
    waiting: () => steps.length > 0 || barrier !== null,
    predicted(): PredictedLine | null {
      const last = steps.at(-1)?.line;
      if (!last || !base) return null;
      if (!proven && !(trusted && !burned && steps.every(({ sure }) => sure))) return null;
      let from = 0;
      const cursor = Math.min(base.col, last.col);
      while (from < cursor && base.cells[from] === last.cells[from]) from++;
      let to = last.cells.length;
      const edge = Math.max(base.col, last.col) + 1;
      while (to > edge && base.cells[to - 1] === last.cells[to - 1]) to--;
      return { row: base.row, cells: last.cells, col: last.col, from, to };
    },
  };
}
