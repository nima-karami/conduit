import { expect, it } from 'vitest';
import { createPicture, createTypingPrediction, type Line } from './typing-prediction';

const COLS = 60;
const FRAME = 16;
const WORDS = ['ls', 'echo hello', 'cat aab', 'su', 'su aa', 'go on', 'aaa', 'teststt', 'x'];
const PASSWORDS = ['aab', 'hunter', 'su', 'lsls', 'oooo'];

interface State {
  row: number;
  prompt: string;
  text: string;
  col: number;
}
const FIRST = {
  shell: { row: 0, prompt: '$ ', text: '', col: 0 },
  agent: { row: 0, prompt: '> ', text: '', col: 0 },
  /** Asks for a password below its input box, which stays. */
  asking: { row: 0, prompt: '> ', text: '', col: 0 },
};
type Kind = keyof typeof FIRST;
const secret = ({ prompt }: State) => prompt === 'Password: ';

/** A shell whose `su` asks for a password, or an agent whose input box Enter empties. */
function press(kind: Kind, now: State, key: string): State {
  const { row, text, col } = now;
  if (key === '\r') {
    if (kind === 'agent') return FIRST.agent;
    const asks = !secret(now) && text.startsWith('su');
    if (kind === 'asking' && !asks) return FIRST.asking;
    return { row: row + 1, prompt: asks ? 'Password: ' : '$ ', text: '', col: 0 };
  }
  if (secret(now)) return now;
  if (key === '\x1b[D') return { ...now, col: Math.max(0, col - 1) };
  if (key === '\x7f') {
    return col ? { ...now, text: text.slice(0, col - 1) + text.slice(col), col: col - 1 } : now;
  }
  return { ...now, text: text.slice(0, col) + key + text.slice(col), col: col + 1 };
}
const lineOf = ({ row, prompt, text, col }: State): Line => ({
  row,
  cells: [...(prompt + text).padEnd(COLS)],
  col: prompt.length + col,
  hint: false,
  agentBox: prompt === '> ',
});
const view = ({ row, cells, col }: Pick<Line, 'row' | 'cells' | 'col'>) =>
  `${row}:${col}:${cells.join('').trimEnd()}`;

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  for (let i = 0; i < 5; i++) next();
  return next;
}

const ELSEWHERE: Line = {
  row: 40,
  cells: [...'step 1'.padEnd(COLS)],
  col: 6,
  hint: false,
  agentBox: false,
};

/**
 * Six lines typed by a person at a random pace over a random link. With `stalls`, some output is up to 1.5 s late.
 * With `unmarked`, many frames show the cursor on its way through a redraw.
 */
function session(kind: Kind, seed: number, stalls: boolean, unmarked = false) {
  const rnd = random(seed);
  const pick = (words: string[]) => words[Math.floor(rnd() * words.length)];
  const typing = createTypingPrediction();
  const picture = createPicture(typing);
  const away = random(seed + 1);
  const way = 10 + rnd() * 100;
  const states = [{ at: -1, state: FIRST[kind] as State }];
  const plan: { at: number; run: () => void }[] = [];
  let screen: State = FIRST[kind];
  const boxCells = (row: number) => {
    if (row !== 0 || kind === 'shell') return null;
    return lineOf(secret(screen) ? FIRST[kind] : screen).cells;
  };
  picture.look(lineOf(screen), boxCells, 0);
  const at = () => picture.line(now) ?? lineOf(screen);
  let now = 0;
  let clock = 0;
  let seq = 0;
  let taken = 0;
  let drawn = 0;
  function type(key: string) {
    const mine = ++seq;
    const state = press(kind, states[states.length - 1].state, key);
    states.push({ at: clock, state });
    plan.push({ at: clock, run: () => typing.typed(key, mine, at()) });
    taken = Math.max(taken, clock + 2 * way + rnd() * 30);
    plan.push({ at: taken, run: () => typing.handled(mine, at(), now) });
    const late = stalls && rnd() < 0.15 ? rnd() * 1500 : 5 + rnd() * 15;
    drawn = Math.max(drawn, clock + 2 * way + late);
    plan.push({
      at: drawn,
      run: () => {
        screen = state;
      },
    });
    clock += key === '\r' ? 60 + rnd() * (rnd() < 0.5 ? 100 : 2500) : 30 + rnd() * 150;
  }
  for (let i = 0; i < 6; i++) {
    const asked = secret(states[states.length - 1].state);
    // The person sees the question first: an agent's box has every reason to show what is typed before.
    if (asked && kind === 'asking') clock = Math.max(clock, drawn + way + 200);
    for (const key of pick(asked ? PASSWORDS : WORDS)) type(key);
    if (!asked && rnd() < 0.4) {
      for (let n = rnd() * 3; n > 0; n--) type(rnd() < 0.5 ? '\x7f' : '\x1b[D');
      if (rnd() < 0.6) type('q');
    }
    type('\r');
  }
  plan.sort((a, b) => a.at - b.at);

  const back: string[] = [];
  const never: string[] = [];
  const secrets: string[] = [];
  let reached = 0;
  for (let frame = 0; frame < clock + 3000; frame += FRAME) {
    while (plan.length > 0 && plan[0].at <= frame) {
      now = plan[0].at;
      plan.shift()?.run();
    }
    now = frame;
    picture.look(unmarked && away() < 0.4 ? ELSEWHERE : lineOf(screen), boxCells, now);
    typing.check(at(), now);
    const guess = typing.predicted();
    const shown = view(guess ?? lineOf(screen));
    const fits = (k: number) => view(lineOf(states[k].state)) === shown;
    let k = reached;
    while (k < states.length && states[k].at <= now && !fits(k)) k++;
    if (k < states.length && states[k].at <= now) reached = k;
    else {
      k = reached - 1;
      while (k >= 0 && !fits(k)) k--;
      if (k < 0) {
        never.push(shown);
        // This line is none that the person saw or will see.
        if (guess && states.some(({ at, state }) => at <= now && secret(state)))
          secrets.push(shown);
      } else {
        back.push(`${view(lineOf(states[reached].state))} -> ${shown}`);
        reached = k;
      }
    }
  }
  return { back, never, secrets };
}

/** The last three run a program that shows nothing of what is typed. */
const SEEDS = [...Array.from({ length: 300 }, (_, i) => i + 1), 818, 1033, 1260].map(
  (i) => i * 7919,
);

it.each(['shell', 'agent'] as const)('nothing typed into %s goes back on a steady link', (kind) => {
  for (const seed of SEEDS) {
    expect(session(kind, seed, false), `seed ${seed}`).toEqual({
      back: [],
      never: [],
      secrets: [],
    });
  }
});

it.each([
  ['shell', false],
  ['shell', true],
  ['asking', false],
  ['asking', true],
] as const)(
  'never draws a letter of a password: %s, without redraw marks: %s',
  (kind, unmarked) => {
    for (const seed of SEEDS)
      expect(session(kind, seed, true, unmarked).secrets, `seed ${seed}`).toEqual([]);
  },
);

it('nothing typed into an agent goes back while its redraws show', () => {
  for (const seed of SEEDS) {
    expect(session('agent', seed, false, true), `seed ${seed}`).toEqual({
      back: [],
      never: [],
      secrets: [],
    });
  }
});

// Each of these needs another part of the rules. Not every session is clean: see the known limits in the spec.
it.each([2, 16, 37, 135, 150, 154, 285, 374, 898])(
  'nothing typed into an agent goes back when its output stalls, session %i',
  (seed) => {
    expect(session('agent', seed * 7919, true)).toEqual({ back: [], never: [], secrets: [] });
  },
);
