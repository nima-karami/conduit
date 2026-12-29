import { expect, it } from 'vitest';
import { createTypingPrediction, type Line } from './typing-prediction';

const COLS = 60;
const FRAME = 16;
const WORDS = ['ls', 'echo hello', 'cat aab', 'su', 'su aa', 'go on', 'aaa', 'teststt', 'x'];
const PASSWORDS = ['aab', 'hunter', 'su', 'lsls', 'oooo'];
/** No other text has digits. */
const DIGITS = ['12*456', '*23456', '1*2', '**', '77*77', '112'];

interface State {
  row: number;
  prompt: string;
  text: string;
  col: number;
}
const FIRST = {
  shell: { row: 0, prompt: '$ ', text: '', col: 0 },
  agent: { row: 0, prompt: '> ', text: '', col: 0 },
  asking: { row: 0, prompt: '> ', text: '', col: 0 },
  askingInside: { row: 0, prompt: '> ', text: '', col: 0 },
  maskingShell: { row: 0, prompt: '$ ', text: '', col: 0 },
  maskingInside: { row: 0, prompt: '> ', text: '', col: 0 },
  interrupted: { row: 0, prompt: '> ', text: '', col: 0 },
};
type Kind = keyof typeof FIRST;
const NEWER = /^masking|^interrupted/;
const secret = ({ prompt }: State) => prompt.endsWith('Password: ');
/** Shows nothing of what is typed. */
const silent = (state: State) => secret(state) || state.prompt === '1. Yes ';

/**
 * A shell whose `su` asks for a password, or an agent whose input box Enter empties. The asking one puts a password
 * question or a menu in place of its box, or inside it. The masking ones print a sign for each letter of a password. The
 * interrupted one asks for a password behind its prompt sign while a line is being typed.
 */
function press(kind: Kind, now: State, key: string): State {
  const { row, text, col } = now;
  if (key === '\r') {
    if (/^asking|Inside$/.test(kind) && !silent(now)) {
      if (text.startsWith('su')) return { row: 1, prompt: 'Password: ', text: '', col: 0 };
      if (text.startsWith('go')) return { row: 2, prompt: '1. Yes ', text: '', col: 0 };
    }
    if (!/shell/i.test(kind)) return FIRST.agent;
    const asks = !secret(now) && text.startsWith('su');
    return { row: row + 1, prompt: asks ? 'Password: ' : '$ ', text: '', col: 0 };
  }
  if (secret(now) && kind.startsWith('masking')) {
    const signs = key === '\x7f' ? Math.max(0, col - 1) : col + (key.length === 1 ? 1 : 0);
    return { ...now, text: '*'.repeat(signs), col: signs };
  }
  if (silent(now)) return now;
  if (key === '\x1b[D') return { ...now, col: Math.max(0, col - 1) };
  if (key === '\x7f') {
    return col ? { ...now, text: text.slice(0, col - 1) + text.slice(col), col: col - 1 } : now;
  }
  return { ...now, text: text.slice(0, col) + key + text.slice(col), col: col + 1 };
}
const lineOf = ({ row, prompt, text, col }: State, kind: Kind): Line => ({
  row,
  cells: [...(prompt + text).padEnd(COLS)],
  col: prompt.length + col,
  hint: false,
  agentBox: prompt.startsWith('> ') || kind.endsWith('Inside'),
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

/** Six lines typed by a person at a random pace over a random link. With `stalls`, some output is up to 1.5 s late. */
function session(kind: Kind, seed: number, stalls: boolean) {
  const rnd = random(seed);
  const pick = (words: string[]) => words[Math.floor(rnd() * words.length)];
  const typing = createTypingPrediction();
  const way = 10 + rnd() * 100;
  const states = [{ at: -1, state: FIRST[kind] as State }];
  const plan: { at: number; run: () => void }[] = [];
  let screen: State = FIRST[kind];
  let line = lineOf(screen, kind);
  let now = 0;
  let clock = 0;
  let seq = 0;
  let taken = 0;
  let drawn = 0;
  function type(key: string) {
    const mine = ++seq;
    const state = press(kind, states[states.length - 1].state, key);
    states.push({ at: clock, state });
    plan.push({ at: clock, run: () => typing.typed(key, mine, line) });
    taken = Math.max(taken, clock + 2 * way + rnd() * 30);
    plan.push({ at: taken, run: () => typing.handled(mine, line, now) });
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
    const asked = silent(states[states.length - 1].state);
    // Whoever still sees the box is writing in the box, so a person answers a question once it's there.
    if (!/shell|agent/i.test(kind) && asked)
      clock = Math.max(clock, drawn + 2 * FRAME) + rnd() * 200;
    const words = NEWER.test(kind) ? DIGITS : PASSWORDS;
    const text = pick(asked ? words : WORDS);
    const cut =
      kind === 'interrupted' && !asked && rnd() < 0.5 ? Math.ceil(rnd() * text.length) : -1;
    for (const key of cut < 0 ? text : text.slice(0, cut)) type(key);
    if (cut >= 0) {
      drawn = Math.max(drawn, clock + 2 * way);
      const state = { row: 0, prompt: '> Password: ', text: '', col: 0 };
      states.push({ at: clock, state });
      plan.push({
        at: drawn,
        run: () => {
          screen = state;
        },
      });
      // Whoever types on has not seen it yet.
      for (const key of text.slice(cut)) if (clock < drawn) type(key);
      continue;
    }
    if (!asked && rnd() < 0.4) {
      for (let n = rnd() * 3; n > 0; n--) type(rnd() < 0.5 ? '\x7f' : '\x1b[D');
      if (rnd() < 0.6) type('q');
    }
    // It can also give up on an answer by itself.
    if (/^asking|Inside$|interrupted/.test(kind) && asked && rnd() < 0.5) {
      const at = Math.max(drawn, clock + rnd() * 200);
      drawn = at;
      states.push({ at, state: FIRST.asking });
      plan.push({
        at,
        run: () => {
          screen = FIRST.asking;
        },
      });
      clock = at + rnd() * 300;
    } else type('\r');
  }
  plan.sort((a, b) => a.at - b.at);

  const back: string[] = [];
  const never: string[] = [];
  const secrets: string[] = [];
  let at = 0;
  for (let frame = 0; frame < clock + 3000; frame += FRAME) {
    while (plan.length > 0 && plan[0].at <= frame) {
      now = plan[0].at;
      plan.shift()?.run();
    }
    now = frame;
    line = lineOf(screen, kind);
    typing.check(line, now);
    const guess = typing.predicted();
    const shown = view(guess ?? line);
    if (guess && secret(screen)) secrets.push(`${shown} over a question`);
    const fits = (k: number) => view(lineOf(states[k].state, kind)) === shown;
    let k = at;
    while (k < states.length && states[k].at <= now && !fits(k)) k++;
    if (k < states.length && states[k].at <= now) at = k;
    else {
      k = at - 1;
      while (k >= 0 && !fits(k)) k--;
      if (k < 0) {
        never.push(shown);
        // This line is none that the person saw or will see.
        const asked = states.some(({ at, state }) => at <= now && secret(state));
        if (guess && (NEWER.test(kind) ? /\d/.test(guess.cells.join('')) : asked))
          secrets.push(shown);
      } else {
        back.push(`${view(lineOf(states[at].state, kind))} -> ${shown}`);
        at = k;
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
  'shell',
  'asking',
  'askingInside',
  'maskingShell',
  'maskingInside',
  'interrupted',
] as const)('never draws a letter of a password in %s, however late the output is', (kind) => {
  for (const seed of SEEDS)
    for (const stalls of [false, true])
      expect(session(kind, seed, stalls).secrets, `seed ${seed}`).toEqual([]);
});

// Each of these needs another part of the rules. Not every session is clean: see the known limits in the spec.
it.each([2, 16, 37, 135, 150, 154, 285, 374, 898])(
  'nothing typed into an agent goes back when its output stalls, session %i',
  (seed) => {
    expect(session('agent', seed * 7919, true)).toEqual({ back: [], never: [], secrets: [] });
  },
);
