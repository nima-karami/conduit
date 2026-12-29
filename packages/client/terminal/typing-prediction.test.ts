import { readFileSync } from 'node:fs';
import { MCP_ADAPTERS } from '@conduit/workspace/conduit-mcp/adapters';
import { cursorInInputBox, inputBoxPrompt } from '@conduit/workspace/input-box-rows';
import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { cursorLine, rowViews } from './terminal-line';
import { createTypingPrediction, type Line } from './typing-prediction';

const line = (text: string, col = text.length, agentBox = false): Line => ({
  row: 0,
  cells: [...text.padEnd(40)],
  col,
  hint: false,
  agentBox,
});
const shown = (p: ReturnType<typeof createTypingPrediction>) => {
  const now = p.predicted();
  return now && { text: now.cells.join('').trimEnd(), col: now.col };
};
/** A shell that has echoed one letter. */
function proven() {
  const p = createTypingPrediction();
  p.typed('a', 1, line('$ '));
  expect(p.predicted()).toBeNull();
  p.handled(1, line('$ '), 0);
  p.check(line('$ a'), 5);
  return p;
}

const recorded = (name: string) =>
  JSON.parse(readFileSync(`test/fixtures/typing-echo/${name}.json`, 'utf8')) as {
    cols: number;
    rows: number;
    events: [string, string][];
  };
async function play(name: string, delay: number) {
  const { cols, rows, events } = recorded(name);
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  const prompt = inputBoxPrompt(MCP_ADAPTERS.find((adapter) => adapter.id === name)?.screen);
  const p = createTypingPrediction();
  const read = (): Line => {
    const at = cursorLine(term);
    if (!at) throw new Error('no line');
    return {
      ...at,
      agentBox: cursorInInputBox(rowViews(term), at, { cols, rows, prompt }),
    };
  };
  const write = (data: string) => new Promise<void>((done) => term.write(data, done));
  await write(events[0][1]);
  const keys = events.slice(1);
  const wanted: { text: string; col: number }[] = [];
  const guesses: ({ text: string; col: number } | null)[] = [];
  const late: (() => Promise<void>)[] = [];
  let now = 0;
  let sent = 0;
  for (const [key, output] of keys) {
    sent += key.length;
    const seq = sent;
    p.typed(key, seq, read());
    guesses.push(shown(p));
    late.push(async () => {
      p.handled(seq, read(), now);
      await write(output);
      p.check(read(), now);
      wanted.push({ text: read().cells.join('').trimEnd(), col: read().col });
    });
    now += 100;
    if (late.length > delay) await late.shift()?.();
  }
  while (late.length) {
    now += 100;
    await late.shift()?.();
  }
  return { guesses, wanted, waiting: p.waiting() };
}

describe('on recordings of real programs', () => {
  it.each([
    ['claude', 0],
    ['claude', 3],
    ['codex', 0],
    ['codex', 3],
  ])('shows every key in %s at once, %i answers behind', async (name, delay) => {
    const { guesses, wanted, waiting } = await play(name, delay);
    expect(guesses).toEqual(wanted);
    expect(waiting).toBe(false);
  });
  it.each([0, 3])('never shows a wrong line in zsh, %i answers behind', async (delay) => {
    const { guesses, wanted } = await play('zsh', delay);
    guesses.forEach((guess, i) => {
      if (guess) expect(guess).toEqual(wanted[i]);
    });
    // The first letter proves that the shell echoes.
    expect(guesses.slice(0, delay + 1).every((guess) => guess === null)).toBe(true);
    expect(guesses.slice(delay + 1).every((guess) => guess !== null)).toBe(true);
  });
});

it('never shows a password', () => {
  const p = proven();
  p.typed('\r', 2, line('$ a'));
  p.handled(2, line('Password: '), 10);
  p.check(line('Password: '), 60);
  let now = 60;
  for (let seq = 3; seq < 12; seq++) {
    p.typed('x', seq, line('Password: '));
    expect(p.predicted()).toBeNull();
    now += 100;
    p.handled(seq, line('Password: '), now);
    p.check(line('Password: '), now + 50);
    expect(p.predicted()).toBeNull();
  }
});

it('takes a wrong guess back and waits for proof again, also in an agent’s box', () => {
  const p = createTypingPrediction();
  const box = line('> ', 2, true);
  p.typed('h', 1, box);
  expect(shown(p)).toEqual({ text: '> h', col: 3 });
  p.handled(1, box, 100);
  // An agent can be busy for seconds.
  p.check(box, 5099);
  expect(shown(p)).not.toBeNull();
  p.check(box, 5101);
  expect(p.predicted()).toBeNull();
  p.check(box, 5200);
  p.typed('j', 2, box);
  expect(p.predicted()).toBeNull();
  p.handled(2, box, 5300);
  p.check(line('> j', 3, true), 5310);
  p.typed('k', 3, line('> j', 3, true));
  expect(shown(p)).toEqual({ text: '> jk', col: 4 });
});

it('does not take a sign for text in an empty input box', () => {
  const p = createTypingPrediction();
  p.typed('?', 1, line('> ', 2, true));
  expect(p.predicted()).toBeNull();
});

it('follows the letters typed after a key it cannot foresee', () => {
  const p = proven();
  p.typed('\t', 2, line('$ a'));
  p.typed('b', 3, line('$ a'));
  p.typed('c', 4, line('$ a'));
  expect(p.predicted()).toBeNull();
  p.handled(2, line('$ a'), 100);
  p.check(line('$ apple '), 150);
  p.handled(3, line('$ apple '), 160);
  p.check(line('$ apple b'), 165);
  expect(shown(p)).toEqual({ text: '$ apple bc', col: 10 });
});

it('will not delete or enter what the person did not type', () => {
  const p = proven();
  p.typed('\x7f', 2, line('$ a'));
  expect(shown(p)).toEqual({ text: '$', col: 2 });
  p.typed('\x7f', 3, line('$ a'));
  expect(shown(p)).toEqual({ text: '$', col: 2 });
});

it('leaves a border and the edge of the line alone', () => {
  const p = proven();
  const bordered = line(`$ a${' '.repeat(20)}|`, 3);
  p.typed('b', 2, bordered);
  expect(shown(p)?.text).toBe(`$ ab${' '.repeat(19)}|`);
  const full = proven();
  const long = line('$ a'.padEnd(37, 'x'));
  full.typed('b', 2, long);
  expect(full.predicted()).toBeNull();
});

it('keeps showing the line while a redraw arrives in pieces', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'));
  p.handled(2, line('$ a'), 100);
  p.check(line('$ ab', 0), 101);
  expect(shown(p)).toEqual({ text: '$ ab', col: 4 });
  p.check(line('$ ab'), 110);
  expect(p.waiting()).toBe(false);
});

it('follows a line that the program moves', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'));
  p.check({ ...line('$ a'), row: 4 }, 50);
  expect(p.predicted()?.row).toBe(4);
  expect(shown(p)).toEqual({ text: '$ ab', col: 4 });
});

it('keeps the letters on their own row when Enter moves on', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'));
  p.typed('\r', 3, line('$ a'));
  p.check({ ...line(''), row: 1 }, 50);
  expect(p.predicted()?.row).toBe(0);
  p.handled(3, { ...line('$ '), row: 2 }, 60);
  p.check({ ...line('$ '), row: 2 }, 101);
  expect(p.predicted()).toBeNull();
});

it('takes a guess made in an agent’s box back at once when something else asks there', () => {
  const box = line('> ', 2, true);
  const other: [string, Line][] = [
    ['a question in place of the box', line('1. Yes')],
    ['the same text outside of a box', line('> ')],
    ['the very same line outside of a box', line('> h')],
    ['another prompt in the box', line('Password: ', 10, true)],
  ];
  for (const [what, now] of other) {
    const p = createTypingPrediction();
    p.typed('h', 1, box);
    p.handled(1, box, 100);
    p.check(line('> h', 3, true), 110);
    p.typed('i', 2, line('> h', 3, true));
    expect(shown(p), what).toEqual({ text: '> hi', col: 4 });
    p.check(now, 120);
    expect(p.predicted(), what).toBeNull();
    p.typed('x', 3, now);
    expect(p.predicted(), what).toBeNull();
  }
});

it('gives up on a letter in 300 ms outside of an agent’s box', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'));
  p.handled(2, line('$ a'), 100);
  p.check(line('$ a'), 399);
  expect(p.predicted()).not.toBeNull();
  p.check(line('$ a'), 401);
  expect(p.predicted()).toBeNull();
});

it('does not take the late echo of a command for that of a password', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'));
  p.typed('\r', 3, line('$ a'));
  p.typed('b', 4, line('$ a'));
  p.typed('c', 5, line('$ a'));
  p.handled(5, line('$ a'), 100);
  p.check(line('$ a'), 200);
  // The b of the command, not that of the password.
  p.check(line('$ ab'), 210);
  p.check(line('Password: '), 220);
  p.check(line('Password: '), 300);
  p.typed('d', 6, line('Password: '));
  expect(p.predicted()).toBeNull();
});

it('takes a space after a letter for text', () => {
  const p = createTypingPrediction();
  p.typed('a', 1, line('> ', 2, true));
  p.typed(' ', 2, line('> ', 2, true));
  expect(shown(p)).toEqual({ text: '> a', col: 4 });
});

it('asks for no call that could settle nothing', () => {
  const p = createTypingPrediction();
  const box = line('> old', 5, true);
  p.typed('\x1b[A', 1, box);
  p.typed('\x1b[A', 2, box);
  p.handled(2, box, 0);
  p.check(line('> older', 7, true), 10);
  p.check(line('> older', 7, true), 60);
  expect(p.due(60)).toBeNull();
});

it('drops what Enter sent when the answer is an empty box again', () => {
  const p = createTypingPrediction();
  const box = line('> ', 2, true);
  p.typed('o', 1, box);
  p.typed('\r', 2, box);
  p.typed('k', 3, box);
  p.handled(2, box, 100);
  expect(shown(p)).toEqual({ text: '> o', col: 3 });
  p.check(box, 141);
  expect(shown(p)).toEqual({ text: '> k', col: 3 });
});

it('still trusts an agent’s box after letters that were typed and deleted again', () => {
  const p = createTypingPrediction();
  const box = line('> ', 2, true);
  p.typed('a', 1, box);
  p.typed('\x7f', 2, box);
  p.handled(2, box, 0);
  p.check(box, 6000);
  p.typed('b', 3, box);
  expect(shown(p)).toEqual({ text: '> b', col: 3 });
});

it('takes the first of two equal texts after a key it cannot foresee', () => {
  const p = createTypingPrediction();
  p.typed('\t', 1, line('> x', 3, true));
  for (const [i, key] of ['a', 'b', '\x7f'].entries()) p.typed(key, i + 2, line('> x', 3, true));
  p.handled(4, line('> x', 3, true), 0);
  p.check(line('> xy a', 6, true), 10);
  p.check(line('> xy ab', 7, true), 20);
  p.check(line('> xy ab', 7, true), 200);
  expect(shown(p)).toEqual({ text: '> xy a', col: 6 });
});

it('guesses nothing on a wrapped line that shows none of the letters', () => {
  const p = createTypingPrediction();
  const full = line('> '.padEnd(37, 'x'), 37, true);
  p.typed('b', 1, full);
  p.handled(1, full, 0);
  p.check(line('  other words', 13, true), 10);
  p.check(line('  other words', 13, true), 100);
  p.typed('c', 2, line('  other words', 13, true));
  expect(p.predicted()).toBeNull();
});

it('finds the echo again after many letters that were not echoed', () => {
  const p = createTypingPrediction();
  p.typed('\r', 1, line('$ '));
  // Following every one of them would take most of a minute.
  for (let seq = 2; seq < 3000; seq++) p.typed('x', seq, line('$ '));
  p.handled(2999, line('$ '), 0);
  p.check(line('$ '), 100);
  p.typed('b', 3000, line('$ '));
  p.handled(3000, line('$ '), 110);
  p.check(line('$ xb'), 120);
  p.typed('c', 3001, line('$ xb'));
  p.handled(3001, line('$ xb'), 130);
  p.check(line('$ xbc'), 140);
  p.typed('d', 3002, line('$ xbc'));
  expect(shown(p)).toEqual({ text: '$ xbcd', col: 6 });
});

it('takes an echo as proof although the program used the first key for something else', () => {
  const p = createTypingPrediction();
  p.typed('\x1b', 1, line('text'));
  for (const [i, key] of ['i', 'a', 'b'].entries()) p.typed(key, i + 2, line('text'));
  p.handled(4, line('text'), 0);
  p.check(line('text'), 50);
  p.check(line('texta'), 60);
  expect(shown(p)).toEqual({ text: 'textab', col: 6 });
});

it('takes no letter for an echo that the program printed before it had the key', () => {
  const p = createTypingPrediction();
  p.typed('\x1b', 1, line('text'));
  p.typed('i', 2, line('text'));
  p.typed('a', 3, line('text'));
  p.typed('b', 4, line('text'));
  p.handled(2, line('text'), 0);
  p.check(line('text'), 50);
  p.check(line('texta'), 60);
  expect(p.predicted()).toBeNull();
});

it('keeps up with thousands of letters that a program never echoes', () => {
  const p = createTypingPrediction();
  p.typed('\r', 1, line('$ '));
  for (let seq = 2; seq < 1500; seq++) p.typed('x', seq, line('$ '));
  expect(p.predicted()).toBeNull();
});

it('settles at the very moment it asked to be called, whatever the clock rounds to', () => {
  const box = line('> ', 2, true);
  for (let i = 1; i < 500; i++) {
    const start = i * 1234.567891;
    const kept = proven();
    kept.typed('b', 2, line('$ a'));
    kept.handled(2, line('$ a'), start);
    kept.check(line('$ a'), kept.due(start) ?? 0);
    expect(kept.predicted(), `the echo at ${start}`).toBeNull();
    const odd = proven();
    odd.typed('b', 2, line('$ a'));
    odd.check(line('other'), start);
    odd.check(line('other'), odd.due(start) ?? 0);
    expect(odd.predicted(), `the redraw at ${start}`).toBeNull();
    const sent = createTypingPrediction();
    sent.typed('o', 1, box);
    sent.typed('\r', 2, box);
    sent.handled(2, box, start);
    sent.check(box, sent.due(start) ?? 0);
    expect(sent.predicted(), `Enter at ${start}`).toBeNull();
  }
});

it('never puts the cursor in the middle of a wide character', () => {
  const wide = (col: number) => ({
    ...line('> ', col, true),
    cells: ['>', ' ', '日', '', ...' '.repeat(36)],
  });
  for (const [key, col] of [
    ['\x1b[C', 2],
    ['\x1b[D', 4],
  ] as const) {
    const p = createTypingPrediction();
    p.typed(key, 1, wide(col));
    expect(p.predicted(), JSON.stringify(key)).toBeNull();
  }
});

describe('a question in the box after a line whose letters were still on their way', () => {
  const box = (text = '') => line(`> ${text}`, 2 + text.length, true);
  const asked = line('Password: ', 10, true);
  /** Every text drawn while these pictures come, one every 200 ms. */
  function run(play: (type: (key: string, on: Line) => void, see: (on: Line) => void) => void) {
    const p = createTypingPrediction();
    const drawn: string[] = [];
    let seq = 0;
    let now = 0;
    const note = () => {
      const guess = p.predicted();
      if (guess) drawn.push(guess.cells.join('').trimEnd());
    };
    play(
      (key, on) => {
        p.typed(key, ++seq, on);
        note();
      },
      (on) => {
        p.handled(seq, on, now);
        note();
        for (const wait of [10, 190]) {
          now += wait;
          p.check(on, now);
          note();
        }
      },
    );
    return drawn.filter((text) => /[hunter]/.test(text));
  }
  function askWithLettersOnTheWay(type: (key: string, on: Line) => void) {
    for (const key of 'zz') type(key, box());
    type('\r', box());
  }

  it('never draws its answer once it is gone', () => {
    const drawn = run((type, see) => {
      askWithLettersOnTheWay(type);
      see(asked);
      for (const key of 'hunter') type(key, asked);
      see(asked);
      see(box());
      type('u', box());
      see(box('u'));
    });
    expect(drawn.filter((text) => text !== '> u')).toEqual([]);
  });

  it('never draws an answer typed ahead of it', () => {
    const drawn = run((type, see) => {
      askWithLettersOnTheWay(type);
      for (const key of 'hunter') type(key, box());
      see(asked);
      see(box());
      type('u', box());
      see(box('u'));
    });
    expect(drawn.filter((text) => text !== '> u')).toEqual([]);
  });
});
