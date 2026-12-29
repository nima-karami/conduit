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
  /** The cursor is in an agent's own input box, which always echoes. */
  agentBox: boolean;
}
export interface PredictedLine extends Omit<Line, 'hint' | 'agentBox'> {
  /** The columns that differ from the terminal, cursor included: from, up to but not including to. */
  from: number;
  to: number;
}

/** The program has the key and shows nothing: it doesn't echo, or is too busy to. Short, as it could ask for a password. */
const ECHO_MS = 300;
/**
 * The same in an agent's own input box, which always echoes. Nothing tells a busy agent from one that ignored the key,
 * and a right letter that jumps back is worse than a wrong one that stays a while.
 */
const BOX_ECHO_MS = 5000;
/** A redraw can arrive in pieces. */
const REDRAW_MS = 120;
/** After a key nobody can foresee, the line counts once the program had this long to redraw it. */
const QUIET_MS = 40;
/** How many answers tell how late this program is. */
const LAGS = 8;
/** Keys that are followed after one nobody can foresee. */
const FOLLOWED = 64;
/** Programs wrap a line before its last column. */
const EDGE = 4;

type Step = {
  key: string;
  seq: number;
  line: Line;
  sure: boolean;
  handledAt: number | null;
  /** The program has shown this letter, even if nobody said yet that it has the key. */
  shown: boolean;
};

const LEFT = new Set(['\x1b[D', '\x1bOD']);
const RIGHT = new Set(['\x1b[C', '\x1bOC']);
/** Letters that take one cell in every terminal. Others wait for the machine, as every key did before. */
const NARROW = /^[ -~\u00a1-\u00ac\u00ae-\u02ff\u0370-\u0482\u048a-\u052f]$/u;

/** What programs print for each letter of a password. Typed by a person, it looks the same, so it proves no echo. */
const MASK = /^[*•●∙·]$/;
/** The signs in `added` if it can be a mask of these letters: one or two signs for each, over and over. */
function maskOf(added: readonly string[], letters: number) {
  const signs = new Set(added);
  return signs.size <= 2 && added.length <= 2 * letters ? [...signs] : [];
}

const ENTER = '\r';

/** One entry for each key; null where nobody can tell what a key does. */
function keysOf(data: string): (string | null)[] {
  if (LEFT.has(data) || RIGHT.has(data) || data === ENTER) return [data];
  // Such as Alt+B: the letters in it are part of the key.
  if (data.startsWith('\x1b')) return [null];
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
  // A wide character has a second, empty cell.
  if (RIGHT.has(key))
    return !line.hint && col < endOfText(cells) && cells[col + 1] !== ''
      ? { ...line, col: col + 1 }
      : null;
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

const whole = (a: Line, b: Line) => same(a, b) && a.cells.every((cell, i) => b.cells[i] === cell);
/** An agent's prompt sign; the later rows of its draft have none. */
const SIGN = /^[❯›→!>]?$/;
const leftOf = (line: Line) => line.cells.slice(0, line.col).join('').trim();
/** Nothing is left of the cursor but the prompt. */
const empty = (line: Line) => leftOf(line).length <= 1;

type Key = { key: string; seq: number };
/** A key nobody could foresee, and what was typed after it. */
interface Barrier {
  seq: number;
  handledAt: number | null;
  /** More than one such key: the line can still show the work of the first. */
  many: boolean;
  /** Typed since, the key itself included when it is a letter: where it ends up is all that's unknown. */
  after: Key[];
  letter: boolean;
  /** Enter is among such keys. */
  enter: boolean;
  /** Letters from before that nobody has seen yet. Their echo proves nothing about the later ones. */
  before: Set<string>;
  /** The line the program showed last since then, and when it did. */
  line: Line | null;
  since: number;
  /** The line before anything came behind it. */
  from: Line | null;
  /** Text that nobody typed, in front of the cursor since this key. */
  at: Line | null;
  /** Nothing but Enter, whose empty box the picture showed before anybody said that the program has the key. */
  sent?: boolean;
}

/** What the keys leave in front of the cursor, one entry for each; null when they reach further back. */
function written(keys: readonly Key[]): string[][] | null {
  const all: string[][] = [];
  let text: string[] = [];
  for (const { key } of keys) {
    if (key === '\x7f' ? text.length === 0 : !NARROW.test(key)) return null;
    text = key === '\x7f' ? text.slice(0, -1) : [...text, key];
    all.push(text);
  }
  return all;
}
/** The line ends with this text, or with what a wrap left of it on this row: whole words. */
function shownIn(line: Line, text: readonly string[], wrapped: boolean) {
  const row = line.cells.slice(0, line.col).join('');
  const all = text.join('');
  if (all && row.endsWith(all)) return true;
  const rest = row.trimStart();
  return wrapped && rest !== '' && all.endsWith(` ${rest}`);
}

/** Letters are missing before these, so a sign that comes back can as well be a mask. Two different letters can't. */
function spells(from: Line, line: Line, text: readonly string[]) {
  const letters = new Set<string>();
  for (let i = 1; i <= text.length && line.col - i >= from.col; i++) {
    const cell = line.cells[line.col - i];
    if (cell !== text[text.length - i]) break;
    if (/[\p{L}\p{N}]/u.test(cell)) letters.add(cell);
  }
  return letters.size > 1;
}

export function createTypingPrediction() {
  let base: Line | null = null;
  /** The person didn't type what is left of this column, so it can't be deleted or entered. */
  let floor = 0;
  let steps: Step[] = [];
  let handled = 0;
  /** This program echoed a letter since the last key that could have changed that. */
  let proven = false;
  /** A guess in an agent's box was wrong: there too, only an echo counts from now on. */
  let burned = false;
  /** Signs this program showed in place of letters. They prove no echo, until another letter does. */
  const masks = new Set<string>();
  /** Text that nobody typed stands before the cursor. It can be the question of another program in the agent's box. */
  let foreign = false;
  let oddSince: number | null = null;
  let barrier: Barrier | null = null;
  /** What the terminal shows, which may be in the middle of a redraw. */
  let seen: Line | null = null;
  /** An agent's box was there and isn't now, or nobody knows yet what is. Nothing typed then is ever drawn. */
  let away = false;
  /** What Enter took before anybody saw it. A program that is late can still show it. */
  let late: Line[] = [];
  /** How long the last answers took once the program had the key. */
  let lags: number[] = [];

  /** The picture on screen has the cursor in an agent's box, and no guess there was wrong. */
  const trusted = () => !!seen?.agentBox && !burned && !foreign;
  const shows = () => !away && (proven || (trusted() && steps.every(({ sure }) => sure)));
  const settled = () => Math.max(QUIET_MS, 2 * Math.max(0, ...lags));
  const patience = () => (seen?.agentBox ? BOX_ECHO_MS : ECHO_MS);

  function start(line: Line, typed = 0) {
    base = line;
    floor = line.col - typed;
    foreign = !SIGN.test(leftOf({ ...line, col: floor }));
  }
  function block(seq: number, letter?: string, enter = false) {
    const unseen = barrier ? [...barrier.before, ...barrier.after.map(({ key }) => key)] : [];
    barrier = {
      seq,
      handledAt: null,
      // Another Enter in the box that the first one emptied does nothing.
      many: barrier !== null && !(enter && barrier.enter && !barrier.many && !barrier.after.length),
      after: letter ? [{ key: letter, seq }] : [],
      letter: !!letter,
      enter: enter || !!barrier?.enter,
      before: new Set(unseen),
      line: null,
      since: 0,
      from: null,
      at: null,
    };
  }
  function add(key: string | null, seq: number) {
    if (key === null || key === ENTER) return block(seq, undefined, key === ENTER);
    if (barrier) {
      const after = [...barrier.after, { key, seq }];
      if (after.length > FOLLOWED || !written(after)) return block(seq);
      barrier.after = after;
      return;
    }
    const before = steps.at(-1)?.line ?? base;
    const line = before && press(before, key, floor);
    if (!line) return block(seq, NARROW.test(key) ? key : undefined);
    // A sign can be a command to the program, such as `!` or `?` in an empty input box; after a letter it's text.
    const sure =
      before.col > floor || key.length > 1 || key === '\x7f' || /[\p{L}\p{N}]/u.test(key);
    steps.push({ key, seq, line, sure, handledAt: null, shown: false });
  }
  function replay(line: Line, rest: readonly (Key & Partial<Step>)[], now: number) {
    base = line;
    steps = [];
    for (const { key, seq } of rest) add(key, seq);
    // Each key keeps its own age, or in a program that is always late the later ones would look ever older.
    steps.forEach((step, i) => {
      step.handledAt = rest[i].handledAt ?? (step.seq <= handled ? now : null);
      step.shown = rest[i].shown ?? false;
    });
  }
  function wrong(line: Line, now: number) {
    const last = Math.max(handled, steps.at(-1)?.seq ?? 0);
    const unseen = steps.map(({ key }) => key);
    drop();
    burned = true;
    if (!barrier) block(last);
    if (!barrier) return;
    barrier.before = new Set([...barrier.before, ...unseen]);
    if (barrier.seq <= handled) barrier.handledAt ??= now;
    start(line);
  }
  function reset() {
    base = null;
    barrier = null;
    late = [];
    lags = [];
    drop();
  }
  function drop() {
    steps = [];
    oddSince = null;
    proven = false;
  }
  /** The program echoed one of these letters itself. */
  function prove() {
    proven = true;
    burned = false;
    masks.clear();
  }
  const proves = (key: string) => NARROW.test(key) && !MASK.test(key) && !masks.has(key);
  function echoedIn(from: Line, line: Line, accepted: readonly Step[]) {
    // Only cells still in the matched prefix can prove an echo.
    const entered = new Array<string | undefined>(from.cells.length).fill(undefined);
    let col = from.col;
    for (const { key, line: next } of accepted) {
      if (key === '\x7f') entered.splice(next.col, 1);
      else if (NARROW.test(key)) entered.splice(col, 0, key);
      col = next.col;
    }
    return entered.slice(floor, line.col).some((key) => key !== undefined && proves(key));
  }
  /** These are never drawn, and what is typed next waits until the program shows it, as they come out before it. */
  function forget(keys: readonly Key[]) {
    const last = keys.at(-1);
    if (!last) return;
    const letters = keys.filter(({ key }) => NARROW.test(key)).map(({ key }) => key);
    if (letters.length > 0) burned = true;
    barrier = {
      seq: Math.max(last.seq, barrier?.seq ?? 0),
      handledAt: null,
      many: true,
      after: [],
      letter: false,
      enter: !!barrier?.enter,
      before: new Set([...(barrier?.before ?? []), ...letters]),
      line: null,
      since: 0,
      from: null,
      at: null,
    };
  }
  /** The box is gone, whatever the reason. */
  function leave() {
    late = [];
    const open = [...steps, ...(barrier?.after ?? [])];
    drop();
    base = null;
    if (barrier)
      barrier = { ...barrier, after: [], letter: false, line: null, from: null, at: null };
    forget(open);
    away = true;
  }

  /** The program is past the key nobody could foresee. Which of the later ones has it drawn? */
  function pass(open: Barrier, line: Line, now: number, moved: boolean): boolean {
    const texts = written(open.after) ?? [];
    const known = trusted();
    const inFront = line.cells.slice(0, line.col).join('');
    const earlier = open.line;
    const unseen = (key: string) =>
      !proves(key) || open.before.has(key) || steps.some((step) => step.key === key);
    /** What the program just put behind the line it showed before. */
    const added =
      moved && earlier && earlier.col < line.col && same(earlier, { ...line, col: earlier.col })
        ? line.cells.slice(earlier.col, line.col)
        : [];
    const ends = (text: readonly string[]) =>
      added.length > 0 && text.join('').endsWith(added.join(''));
    if (!texts.some(ends)) {
      if (added.length === 1) open.before.add(added[0]);
      for (const sign of maskOf(added, texts.length + open.before.size)) masks.add(sign);
    }
    let k = texts.length;
    while (k > 0 && !shownIn(line, texts[k - 1], open.letter)) k--;
    const all = k > 0;
    // The program was faster than the word that it has the key.
    const tooSoon = () => k > 0 && open.after[k - 1].seq > handled;
    if (tooSoon()) return false;
    if (all) k = 1 + texts.findIndex((text) => text.join('') === texts[k - 1].join(''));
    // It took the first keys for something else, as an editor does with the one that starts to insert.
    else k = 1 + texts.findIndex(ends);
    if (tooSoon()) return false;
    if (!open.from || !same(open.from, { ...line, col: open.from.col }))
      open.from = earlier ?? line;
    const echoed =
      k > 0 &&
      ((all && open.before.size === 0) || spells(open.from, line, texts[k - 1])) &&
      ends(texts[k - 1]) &&
      !added.every(unseen);
    if (moved || !earlier || !same(earlier, line)) {
      open.line = line;
      open.since = now;
    }
    // At the edge a program moves whole words between two rows, until the next word has begun.
    if (
      open.letter &&
      (line.col >= line.cells.length - EDGE || !/\S +\S/.test(inFront.replace(/^\s*\S\s/, '')))
    )
      return false;
    if (k === 0) {
      if (!known || open.letter || (open.many && !empty(line))) return false;
      if (now < Math.max(open.since, open.handledAt ?? now) + QUIET_MS) return false;
    } else if (!echoed && !(known && !texts[k - 1].every(unseen))) return false;
    const rest = open.after.slice(k);
    barrier = null;
    drop();
    const typed = all ? texts[k - 1].length : k > 0 ? added.length : 0;
    start(line, Math.min(typed, inFront.trimStart().length));
    if (echoed) prove();
    replay(line, rest, now);
    return true;
  }

  /**
   * The step whose line this is, or -1. Letters typed and deleted again give the same line twice; the first is always
   * safe, as the line ends up the same.
   */
  function reached(from: Line, line: Line) {
    if (whole(from, line)) return -1;
    const exact = steps.findIndex((step) => whole(step.line, line));
    if (exact >= 0 || same(from, line)) return exact;
    return steps.findIndex(
      ({ key, line: then }) =>
        same(then, line) &&
        // Up to a cursor that only went left, an emptied line looks the same.
        !(LEFT.has(key) && then.cells[line.col] !== line.cells[line.col]),
    );
  }
  /** Some programs draw the text first and move the cursor after it. */
  function cursorLags(from: Line, line: Line) {
    if (blank(line.cells[line.col]) || whole(from, line)) return false;
    if (steps.some((step) => whole(step.line, line))) return false;
    return steps.some(
      ({ line: later, seq }) =>
        seq <= handled && later.col > line.col && same(later, { ...line, col: later.col }),
    );
  }

  /** After a key nobody could foresee, the box shows neither what was there nor what was typed. */
  function asks(line: Line, open: Barrier) {
    if (!line.agentBox || SIGN.test(leftOf(line))) return false;
    if (base && !foreign && same(base, line)) return false;
    if (steps.some((step) => same(step.line, line))) return false;
    return !(written(open.after) ?? []).some((text) => shownIn(line, text, open.letter));
  }
  /** What was typed before a question went away can be its answer: no later echo stands for it. */
  function question(line: Line) {
    if (!barrier || away) return;
    const { at } = barrier;
    if (at && line.col >= at.col && same(at, { ...line, col: at.col })) return;
    if (at) forget(barrier.after);
    barrier.at = asks(line, barrier) ? line : null;
  }
  /** What Enter takes and a late picture can bring back. Behind a question, that picture is the question again. */
  const taken = () => (foreign ? [] : steps.map((step) => step.line));
  /** Letters that the program had shown are gone, and the person didn't delete them. */
  function vanished(line: Line) {
    const last = steps.findLastIndex(({ shown }) => shown);
    return last >= 0 && !steps.slice(last).some((step) => same(step.line, line));
  }
  /** Enter took them, though nobody said yet that the program has it. Without that key it may be half a redraw. */
  function sent(line: Line, now: number) {
    if (!barrier) {
      oddSince ??= now;
      if (now >= oddSince + REDRAW_MS) wrong(line, now);
      return;
    }
    const unseen = steps.filter(({ shown }) => !shown).map(({ key }) => key);
    late = taken();
    drop();
    barrier.before = new Set([...barrier.before, ...unseen]);
    if (line.agentBox) start(line);
    barrier.line = line;
    barrier.since = now;
    barrier.sent = !barrier.many && !barrier.letter;
  }
  /** The box is empty again after Enter, so what is typed since then stands in it. */
  function follow(line: Line, now: number) {
    if (!barrier || !trusted()) return;
    const { after } = barrier;
    barrier = null;
    start(line);
    replay(line, after, now);
  }
  function see(line: Line) {
    if (line.agentBox) {
      away = false;
    } else if (seen?.agentBox && !away) leave();
    if (barrier && !base && !away) start(line);
    seen = line;
  }
  function check(line: Line, now: number) {
    see(line);
    question(line);
    if (barrier && barrier.seq <= handled) barrier.handledAt ??= now;
    if (away || !base) return;
    if (now < (steps[0]?.handledAt ?? now) + patience() && cursorLags(base, line)) return;
    const k = reached(base, line);
    if (k >= 0) {
      const step = steps[k];
      // The program was faster than the word that it has the key.
      if (step.seq > handled) {
        // The same message as the last one: this can still be that one.
        if (!late.some((one) => same(one, line)))
          for (const earlier of steps.slice(0, k + 1)) earlier.shown = true;
        base = { ...base, row: line.row };
        oddSince = null;
        return;
      }
      if (echoedIn(base, line, steps.slice(0, k + 1))) prove();
      // An empty line can as well be what Enter left, much later than this key.
      const emptied = !!barrier?.enter && barrier.handledAt !== null && empty(line);
      if (step.handledAt !== null && !emptied) lags = [...lags, now - step.handledAt].slice(-LAGS);
      oddSince = null;
      const held = barrier;
      barrier = null;
      replay(line, steps.slice(k + 1), now);
      barrier ??= held;
      if (held?.enter && steps.length > 0) check(line, now);
      return;
    }
    const passed = barrier && barrier.handledAt !== null ? barrier : null;
    if (same(base, line)) {
      base = { ...base, row: line.row };
      if ((!barrier || barrier.enter || barrier.letter) && vanished(line)) return sent(line, now);
      oddSince = null;
      // Enter can bring the empty line back, and nothing tells that from an answer that is late.
      if (
        passed &&
        passed.handledAt !== null &&
        !passed.letter &&
        steps.length > 0 &&
        empty(line)
      ) {
        if (now < passed.handledAt + settled()) return;
        const unseen = steps.map(({ key }) => key);
        late = taken();
        drop();
        if (trusted()) {
          barrier = null;
          start(line);
          replay(line, passed.after, now);
        } else passed.before = new Set([...passed.before, ...unseen]);
        return;
      }
      if (passed?.sent) return follow(line, now);
      if (passed) passed.line ??= line;
      const since = steps[0]?.handledAt ?? null;
      if (since === null || now < since + patience()) return;
      // Everything typed was deleted again, so the line is as it should be.
      const last = steps[steps.length - 1];
      if (!barrier && last.seq <= handled && same(last.line, line)) replay(line, [], now);
      else wrong(line, now);
      return;
    }
    if (passed) {
      const moved = !!passed.line && !same(passed.line, line);
      if (pass(passed, line, now, moved)) return;
      if (steps.length === 0) return;
      if (now >= Math.max(passed.since, passed.handledAt ?? now) + QUIET_MS) {
        // It has drawn what came before, too, wherever that is now.
        passed.before = new Set([...passed.before, ...steps.map(({ key }) => key)]);
        return drop();
      }
    } else if (steps.length === 0) return;
    oddSince ??= now;
    // Enter goes to an empty row first. What was typed before it stays, and nothing typed after it is drawn yet.
    const entered = !base.agentBox && barrier !== null && leftOf(line) === '';
    // Half a redraw has the beginning of what was or will be there. Anything else is another text, such as a question.
    const begun = [...steps.map((step) => step.line), ...late].some((one) =>
      same({ ...one, col: line.col }, line),
    );
    if (barrier?.enter && line.agentBox && line.col < base.col && empty(line))
      return sent(line, now);
    const last = steps[steps.length - 1].line;
    // The key put something behind all that was typed, as Tab does.
    if (barrier && line.col > last.col && same(last, { ...line, col: last.col })) {
      drop();
      barrier.line = line;
      barrier.since = now;
      return;
    }
    if (!entered && (!begun || line.col < Math.min(floor, line.cells.length))) {
      const signs = same(base, { ...line, col: base.col })
        ? maskOf(line.cells.slice(base.col, line.col), steps.length)
        : [];
      leave();
      for (const sign of signs) masks.add(sign);
      away = false;
      return start(line);
    }
    if (now >= oddSince + REDRAW_MS) wrong(line, now);
  }

  return {
    /** `seq` counts everything typed so far, this included. */
    typed(data: string, seq: number, line: Line | null) {
      if (line) see(line);
      if (line) question(line);
      if (!line || away) return forget(keysOf(data).map((key) => ({ key: key ?? '', seq })));
      if (!barrier && steps.length === 0) {
        if (!base || !same(base, line)) {
          if (base) proven = false;
          start(line);
        } else base = line;
      }
      for (const key of keysOf(data)) add(key, seq);
    },
    /** The machine has given the program everything up to `seq`. */
    handled(seq: number, line: Line | null, now: number) {
      handled = Math.max(handled, seq);
      for (const step of steps) if (step.seq <= handled) step.handledAt ??= now;
      if (line) check(line, now);
    },
    /** The terminal has drawn something, or time has passed. */
    check,
    /** The keys were not delivered. */
    reset,
    /** The screen is painted anew, perhaps in another size. Until it's drawn, nobody knows what is there. */
    repainted() {
      if (away || seen?.agentBox) leave();
      else reset();
    },
    /** When time alone can settle something, so `check` must be called then. Ask right after a `check`. */
    due(now: number): number | null {
      const times: number[] = [];
      if (barrier && barrier.handledAt !== null) {
        if (steps.length > 0 && base && empty(base)) times.push(barrier.handledAt + settled());
        if (barrier.line) times.push(Math.max(barrier.since, barrier.handledAt) + QUIET_MS);
      }
      if (steps.length > 0) {
        if (oddSince !== null) times.push(oddSince + REDRAW_MS);
        else if (steps[0].handledAt !== null) times.push(steps[0].handledAt + patience());
      }
      // What has passed without settling anything waits for the program.
      const ahead = times.filter((time) => time > now);
      return ahead.length > 0 ? Math.min(...ahead) : null;
    },
    /** Something is still open. */
    waiting: () => steps.length > 0 || barrier !== null,
    predicted(): PredictedLine | null {
      const last = steps.at(-1)?.line;
      if (!last || !base || !shows()) return null;
      const under = seen?.row === base.row ? seen : base;
      let from = 0;
      const cursor = Math.min(under.col, last.col);
      while (from < cursor && under.cells[from] === last.cells[from]) from++;
      let to = last.cells.length;
      const edge = Math.max(under.col, last.col) + 1;
      while (to > edge && under.cells[to - 1] === last.cells[to - 1]) to--;
      return { row: base.row, cells: last.cells, col: last.col, from, to };
    },
  };
}
