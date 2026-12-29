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
  expect(shown(p)).toBeNull();
  p.handled(3, line('> j', 3, true), 5400);
  p.check(line('> jk', 4, true), 5410);
  p.typed('l', 4, line('> jk', 4, true));
  expect(shown(p)).toEqual({ text: '> jkl', col: 5 });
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
  p.typed('c', 5, line('text'));
  // One letter alone could be the sign that a password prompt prints for each.
  p.check(line('texta'), 60);
  expect(p.predicted()).toBeNull();
  p.handled(5, line('texta'), 65);
  p.check(line('textab'), 70);
  expect(shown(p)).toEqual({ text: 'textabc', col: 7 });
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
  const p = createTypingPrediction();
  p.typed('\x1b[C', 1, wide(2));
  expect(p.predicted()).toBeNull();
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

describe.each([
  ['a shell', false],
  ['the box of an agent', true],
])('a prompt in %s', (_, inBox) => {
  const asked = (text = '') => line(`Password: ${text}`, 10 + text.length, inBox);
  /** Types an answer, one key after the other or all before the first sign comes back. */
  function answer(p: ReturnType<typeof createTypingPrediction>, secret: string, ahead: boolean) {
    const drawn: string[] = [];
    let now = 1000;
    const note = () => {
      const guess = shown(p);
      if (guess) drawn.push(guess.text);
    };
    const show = (i: number) => {
      p.handled(100 + i, asked('*'.repeat(i)), now);
      note();
      p.check(asked('*'.repeat(i + 1)), now + 5);
      note();
      now += 200;
      p.check(asked('*'.repeat(i + 1)), now);
      note();
    };
    for (let i = 0; i < secret.length; i++) {
      p.typed(secret[i], 100 + i, asked(ahead ? '' : '*'.repeat(i)));
      note();
      if (!ahead) show(i);
    }
    if (ahead) for (let i = 0; i < secret.length; i++) show(i);
    return drawn;
  }

  it.each(['hu*ter', '*unter', '**x**y'])('that masks with * never shows any of %s', (secret) => {
    for (const ahead of [false, true]) {
      expect(answer(createTypingPrediction(), secret, ahead), 'from its start').toEqual([]);
      const p = createTypingPrediction();
      const first = inBox ? line('> ', 2, true) : line('$ ');
      const text = inBox ? line('> su', 4, true) : line('$ su');
      p.typed('s', 1, first);
      p.typed('u', 2, first);
      p.handled(2, first, 0);
      p.check(text, 5);
      p.typed('\r', 3, text);
      p.handled(3, text, 100);
      p.check(asked(), 110);
      p.check(asked(), 300);
      expect(answer(p, secret, ahead), 'after a command').toEqual([]);
    }
  });

  it('that masks with another sign never shows the letters around it', () => {
    const p = createTypingPrediction();
    const cells = (n: number) => asked('x'.repeat(n));
    p.typed('\r', 1, asked());
    p.handled(1, asked(), 0);
    p.check(asked(), 100);
    for (const [i, key] of [...'hixter'].entries()) {
      p.typed(key, i + 2, cells(i));
      expect(p.predicted(), key).toBeNull();
      p.handled(i + 2, cells(i), 200 + i * 100);
      p.check(cells(i + 1), 210 + i * 100);
      p.check(cells(i + 1), 290 + i * 100);
      expect(p.predicted(), key).toBeNull();
    }
  });
});

it.each([
  ['an empty box', '', 'b'],
  ['a box with text', 'ab', 'c'],
])('is gone in the very picture in which %s asks behind its prompt sign', (_, before, key) => {
  const p = createTypingPrediction();
  let seq = 0;
  for (let i = 0; i < before.length; i++) {
    const now = line(`> ${before.slice(0, i)}`, 2 + i, true);
    const next = line(`> ${before.slice(0, i + 1)}`, 3 + i, true);
    p.typed(before[i], ++seq, now);
    p.handled(seq, now, i * 100);
    p.check(next, i * 100 + 10);
  }
  p.typed(key, ++seq, line(`> ${before}`, 2 + before.length, true));
  expect(shown(p)?.text).toBe(`> ${before}${key}`);
  const asked = line('> Password: ', 12, true);
  p.check(asked, 1000);
  expect(p.predicted()).toBeNull();
  for (const letter of 'hunter') {
    p.typed(letter, ++seq, asked);
    expect(p.predicted(), letter).toBeNull();
    p.handled(seq, asked, 1000 + seq * 50);
    p.check(asked, 1010 + seq * 50);
    expect(p.predicted(), letter).toBeNull();
  }
});

describe('an echo that comes before the word that the machine has the keys', () => {
  it('leaves nothing in an agent’s box that Enter emptied', () => {
    const p = createTypingPrediction();
    const box = (text = '') => line(`> ${text}`, 2 + text.length, true);
    p.typed('o', 1, box());
    p.typed('k', 2, box());
    p.check(box('ok'), 50);
    p.typed('\r', 3, box('ok'));
    expect(shown(p)).toEqual({ text: '> ok', col: 4 });
    p.check(box(), 100);
    expect(p.predicted()).toBeNull();
    p.typed('n', 4, box());
    p.handled(3, box(), 110);
    expect(shown(p)).toEqual({ text: '> n', col: 3 });
  });

  it('leaves nothing on the row of a shell’s next prompt', () => {
    const p = proven();
    p.typed('b', 2, line('$ a'));
    p.check(line('$ ab'), 50);
    p.typed('\r', 3, line('$ ab'));
    p.check({ ...line(''), row: 1 }, 60);
    p.check({ ...line('$ '), row: 1 }, 70);
    p.typed('c', 4, { ...line('$ '), row: 1 });
    // They still stand on the row above.
    expect(p.predicted()?.row ?? 0).toBe(0);
    const q = proven();
    q.typed('b', 2, line('$ a'));
    q.typed('\r', 3, line('$ a'));
    q.check(line('$ ab'), 50);
    q.check({ ...line('$ a'), row: 1 }, 70);
    expect(q.predicted()).toBeNull();
  });

  it('keeps letters that were deleted again out of it', () => {
    const p = createTypingPrediction();
    const box = (text = '') => line(`> ${text}`, 2 + text.length, true);
    for (const [i, key] of ['a', '\x7f', 'b'].entries()) p.typed(key, i + 1, box());
    p.check(box('a'), 50);
    p.check(box(), 60);
    expect(shown(p)).toEqual({ text: '> b', col: 3 });
    p.check(box(), 1000);
    expect(shown(p)).toEqual({ text: '> b', col: 3 });
  });

  it('keeps the letters through a redraw in pieces', () => {
    const p = createTypingPrediction();
    const box = (text = '') => line(`> ${text}`, 2 + text.length, true);
    p.typed('a', 1, box());
    p.check(box('a'), 50);
    p.check(box(), 60);
    expect(shown(p)).toEqual({ text: '> a', col: 3 });
    p.check(box('a'), 70);
    p.check(box(), 500);
    expect(shown(p)).toEqual({ text: '> a', col: 3 });
    p.check(box(), 620);
    expect(p.predicted()).toBeNull();
  });

  it('waits when another key nobody can foresee came after Enter', () => {
    const p = createTypingPrediction();
    const box = (text = '') => line(`> ${text}`, 2 + text.length, true);
    p.typed('a', 1, box());
    p.check(box('a'), 50);
    p.typed('\r', 2, box('a'));
    p.typed('\x1b[A', 3, box('a'));
    p.typed('n', 4, box('a'));
    p.check(box(), 100);
    // Up can still bring an earlier message.
    p.handled(4, box(), 101);
    expect(p.predicted()).toBeNull();
  });

  it('does not put the letter that wraps at the start of the box', () => {
    const p = createTypingPrediction();
    const box = (text = '') => line(`> ${text}`, 2 + text.length, true);
    const long = 'a'.repeat(60);
    let seq = 0;
    for (const key of long) p.typed(key, ++seq, box());
    const fits = (shown(p)?.col ?? 0) - 2;
    expect(fits).toBeGreaterThan(20);
    const q = createTypingPrediction();
    seq = 0;
    for (const key of long.slice(0, fits)) q.typed(key, ++seq, box());
    q.check(box(long.slice(0, fits)), 50);
    q.typed('b', ++seq, box(long.slice(0, fits)));
    q.check(box(), 60);
    q.handled(seq, box(), 61);
    expect(q.predicted()).toBeNull();
  });

  it('keeps the next message when the last one comes back once more', () => {
    const p = createTypingPrediction();
    const box = (text = '') => line(`> ${text}`, 2 + text.length, true);
    p.typed('o', 1, box());
    p.typed('k', 2, box());
    p.check(box('o'), 50);
    p.typed('\r', 3, box('o'));
    p.check(box(), 60);
    p.handled(3, box(), 61);
    p.typed('n', 4, box());
    expect(shown(p)).toEqual({ text: '> n', col: 3 });
    p.check(box('ok'), 70);
    p.check(box(), 80);
    expect(shown(p)).toEqual({ text: '> n', col: 3 });
  });
});

describe('sequences of keys, confirmations and pictures', () => {
  type Event =
    | [at: number, what: 'key' | 'has' | 'shows', value: string | number]
    | [at: number, what: 'reset'];
  /** What is drawn after each event, by its time. Null where nothing is. */
  function run(first: string, inBox: boolean, events: Event[]) {
    const p = createTypingPrediction();
    let now = line(first, first.length, inBox);
    let seq = 0;
    const drawn = new Map<number, string | null>();
    const note = (at: number) => {
      const guess = shown(p);
      drawn.set(at, guess && `${guess.text.slice(0, guess.col).padEnd(guess.col)}|`);
    };
    const wait = (from: number, to: number) => {
      for (let due = p.due(from); due !== null && due < to; due = p.due(due)) {
        p.check(now, due);
        note(due);
      }
    };
    let last = 0;
    for (const [at, what, value] of events) {
      wait(last, at);
      if (what === 'key') p.typed(String(value), ++seq, now);
      else if (what === 'has') p.handled(Number(value), now, at);
      else if (what === 'reset') p.reset();
      else {
        now = line(String(value), String(value).length, inBox);
        p.check(now, at);
      }
      note(at);
      last = at;
    }
    return drawn;
  }

  it.each([
    ['Backspace in a shell', 'Pw: ', false, '\x7f'],
    ['Backspace in a box', '> Passphrase: ', true, '\x7f'],
    ['Left in a shell', 'Pw: ', false, '\x1b[D'],
  ])('waits for an echo after %s', (_, prompt, inBox, edit) => {
    const drawn = run(prompt, inBox, [
      [0, 'key', 'a'],
      [20, 'key', edit],
      [40, 'key', '*'],
      [100, 'has', 3],
      [105, 'shows', `${prompt}*`],
      [200, 'key', 's'],
    ]);
    expect(drawn.get(200)).toBeNull();
  });

  it('remembers what the prompt shows in place of letters after a reset', () => {
    const drawn = run('Pw: ', false, [
      [0, 'key', 'a'],
      [20, 'key', 'b'],
      [100, 'has', 2],
      [105, 'shows', 'Pw: ##'],
      [300, 'reset'],
      [400, 'key', '#'],
      [450, 'has', 3],
      [455, 'shows', 'Pw: ###'],
      [500, 'key', 'd'],
    ]);
    expect(drawn.get(500)).toBeNull();
  });

  it('waits for an echo after typing ahead of a question', () => {
    const drawn = run('$ ', false, [
      [0, 'key', 's'],
      [10, 'has', 1],
      [15, 'shows', '$ s'],
      [50, 'key', 'u'],
      [60, 'key', '\r'],
      [80, 'key', 'h'],
      [140, 'has', 4],
      [145, 'shows', 'Pw: #'],
      [300, 'key', '#'],
      [350, 'has', 5],
      [355, 'shows', 'Pw: ##'],
      [400, 'key', 'u'],
    ]);
    expect(drawn.get(400)).toBeNull();
  });

  it('waits for an echo after a stalled question starts answering', () => {
    const drawn = run('Pw: ', false, [
      [0, 'key', 'c'],
      [50, 'key', 'b'],
      [100, 'has', 2],
      [420, 'key', '#'],
      [470, 'has', 3],
      [480, 'shows', 'Pw: ###'],
      [600, 'key', '#'],
      [650, 'has', 4],
      [660, 'shows', 'Pw: ####'],
      [700, 'key', 'b'],
    ]);
    expect(drawn.get(700)).toBeNull();
  });

  it('learns a mask from output that comes after the original keys timed out', () => {
    const drawn = run('Pw: ', false, [
      [3, 'key', 'h'],
      [106, 'has', 1],
      [450, 'shows', 'Pw: '],
      [475, 'shows', 'Pw: ##'],
      [480, 'reset'],
      [483, 'key', '#'],
      [548, 'has', 2],
      [571, 'shows', 'Pw: ###'],
      [575, 'key', 'u'],
    ]);
    expect(drawn.get(575)).toBeNull();
  });

  it('can prove an echo of a sign after output with three different signs', () => {
    const drawn = run('Pw: ', false, [
      [0, 'key', 'a'],
      [20, 'key', 'b'],
      [100, 'has', 2],
      [105, 'shows', 'Pw: #x!'],
      [300, 'reset'],
      [400, 'key', '#'],
      [450, 'has', 3],
      [455, 'shows', 'Pw: #x!#'],
      [500, 'key', 'd'],
    ]);
    expect(drawn.get(500)).toBe('Pw: #x!#d|');
  });

  it('clears a submitted draft even when it was empty earlier', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'a'],
      [10, 'key', '\x7f'],
      [20, 'key', 'b'],
      [40, 'shows', '> b'],
      [50, 'key', '\r'],
      [60, 'shows', '> '],
    ]);
    expect(drawn.get(50)).toBe('> b|');
    expect(drawn.get(60)).toBeNull();
  });

  it('counts the delay of a nonempty echo even after Enter is confirmed', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'a'],
      [10, 'key', '\x7f'],
      [20, 'key', 'b'],
      [30, 'key', '\r'],
      [50, 'has', 1],
      [195, 'has', 4],
      [200, 'shows', '> a'],
      [210, 'shows', '> '],
      [250, 'shows', '> '],
    ]);
    expect(drawn.get(250)).toBe('> b|');
  });

  it.each([
    ['a nonempty part after Enter', '\r', '> a'],
    ['an empty part after Tab', '\t', '> '],
  ])('keeps the draft through %s', (_, key, picture) => {
    const drawn = run('> ', true, [
      [0, 'key', 'abc'],
      [50, 'has', 1],
      [55, 'shows', '> abc'],
      [60, 'key', 'd'],
      [65, 'key', key],
      [75, 'shows', picture],
    ]);
    expect(drawn.get(75)).toBe('> abcd|');
  });

  describe.each([
    ['a shell', 'Pw: ', false],
    ['the box of an agent', '> Passphrase: ', true],
  ])('a password in %s', (_, ask, inBox) => {
    /** Each letter once the last one is through, all of them at once, or two at a time. */
    const drawnFor = (secret: string, mask: string, together: number, enter: boolean) => {
      const events: Event[] = enter
        ? [
            [0, 'key', '\r'],
            [5, 'has', 1],
            [10, 'shows', ask],
          ]
        : [];
      const before = enter ? 1 : 0;
      let at = 200;
      for (let i = 0; i < secret.length; i += together) {
        const keys = [...secret.slice(i, i + together)];
        for (const [k, key] of keys.entries()) events.push([at + k, 'key', key]);
        events.push([at + 50, 'has', before + i + keys.length]);
        for (const k of keys.keys())
          events.push([at + 55 + 5 * k, 'shows', ask + mask.repeat(i + k + 1)]);
        at += 200;
      }
      return [...run(ask, inBox, events).values()].filter((text) => text !== null);
    };
    it.each([
      ['#', 'h#un'],
      ['#', 'h##un'],
      ['x', 'hxux'],
      ['##', 'h##u'],
      ['* ', 'h* un'],
      ['-', 'h--u'],
    ])('that masks with "%s" shows nothing of %s', (mask, secret) => {
      for (const enter of [false, true])
        for (const together of [1, 2, secret.length])
          expect(drawnFor(secret, mask, together, enter), `${together} ${enter}`).toEqual([]);
    });
  });

  it('draws on after a letter and Tab that one picture answers', () => {
    const drawn = run('> ', true, [
      [0, 'key', 's'],
      [10, 'key', 'f'],
      [30, 'key', '\t'],
      [60, 'key', 'f'],
      [70, 'key', 's'],
      [100, 'has', 3],
      [105, 'shows', '> sfile '],
      [160, 'has', 5],
      [165, 'shows', '> sfile fs'],
      [200, 'key', 'f'],
    ]);
    expect(drawn.get(105)).toBeNull();
    expect(drawn.get(200)).toBe('> sfile fsf|');
  });

  it('draws on after Enter when the echo comes before the confirmation', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'o'],
      [50, 'has', 1],
      [55, 'shows', '> o'],
      [70, 'key', 'k'],
      [120, 'shows', '> ok'],
      [125, 'key', '\r'],
      [175, 'shows', '> '],
      [185, 'key', 'n'],
      [235, 'shows', '> n'],
      [250, 'has', 4],
      [255, 'key', 'o'],
    ]);
    expect(drawn.get(175)).toBeNull();
    expect(drawn.get(255)).toBe('> no|');
  });

  it('leaves nothing of a message that was confirmed in part', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'o'],
      [50, 'has', 1],
      [55, 'shows', '> o'],
      [70, 'key', 'k'],
      [110, 'key', '\r'],
      [115, 'shows', '> ok'],
      [160, 'shows', '> '],
      [170, 'has', 3],
      [180, 'key', 'n'],
    ]);
    expect(drawn.get(160)).toBeNull();
    expect(drawn.get(180)).toBe('> n|');
  });

  it('leaves nothing of a message whose first letter was deleted', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'a'],
      [50, 'has', 1],
      [55, 'shows', '> a'],
      [60, 'key', '\x7f'],
      [70, 'key', 'q'],
      [120, 'shows', '> q'],
      [130, 'has', 2],
      [140, 'key', '\r'],
      [190, 'shows', '> '],
    ]);
    expect(drawn.get(140)).toBe('> q|');
    expect(drawn.get(190)).toBeNull();
  });

  it('keeps a letter through half a redraw after Tab', () => {
    const drawn = run('$ ', false, [
      [0, 'key', 'a'],
      [5, 'has', 1],
      [10, 'shows', '$ a'],
      [20, 'key', 'a'],
      [25, 'has', 2],
      [30, 'shows', '$ aa'],
      [40, 'key', 'b'],
      [60, 'shows', '$ aab'],
      [70, 'key', '\t'],
      [80, 'shows', '$ aa'],
      [95, 'shows', '$ aab'],
    ]);
    expect(drawn.get(80)).toBe('$ aab|');
  });

  it('draws nothing at once in a box that Up emptied', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'a'],
      [50, 'shows', '> a'],
      [60, 'key', '\x1b[A'],
      [70, 'key', 'n'],
      [100, 'shows', '> '],
      [101, 'has', 3],
    ]);
    expect(drawn.get(101)).not.toBe('> n|');
  });

  it('keeps a message that is the last one again when that one comes back late', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'o'],
      [5, 'key', 'k'],
      [50, 'shows', '> ok'],
      [60, 'key', '\r'],
      [110, 'shows', '> '],
      [111, 'has', 3],
      [120, 'key', 'o'],
      [130, 'key', 'k'],
      [140, 'shows', '> ok'],
      [145, 'shows', '> '],
      [400, 'has', 3],
    ]);
    expect(drawn.get(400)).toBe('> ok|');
  });

  it('draws the letter after a second Enter at once', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'a'],
      [50, 'shows', '> a'],
      [60, 'key', '\r'],
      [65, 'key', '\r'],
      [100, 'shows', '> '],
      [110, 'has', 3],
      [120, 'key', 'n'],
    ]);
    expect(drawn.get(120)).toBe('> n|');
  });

  it('leaves nothing of a message whose late empty box looks like a deleted letter', () => {
    const drawn = run('> ', true, [
      [0, 'key', 'l'],
      [50, 'has', 1],
      [55, 'shows', '> l'],
      [60, 'key', '\x7f'],
      [70, 'key', 'q'],
      [80, 'key', '\r'],
      [130, 'has', 4],
      [900, 'shows', '> '],
    ]);
    expect(drawn.get(80)).toBe('> q|');
    expect(drawn.get(900)).toBeNull();
  });

  it('draws nothing of a password that repeats the question it answers', () => {
    const keys = [...'zkey: #u'].map((key, i): Event => [200 + i, 'key', key]);
    const drawn = run('$ ', false, [
      [0, 'key', '\r'],
      [10, 'has', 1],
      [20, 'shows', 'Pass key: '],
      ...keys,
      [300, 'has', 8],
      [310, 'shows', 'Pass key: #'],
      [350, 'has', 9],
    ]);
    expect([...drawn.values()].filter((text) => text !== null)).toEqual([]);
  });

  // Each found by a search for the shortest sequence that needs one condition of the rules.
  it.each<[string, string, Event[], number, string | null]>([
    [
      'draws nothing while a line sent between two Enters may still come',
      '> ',
      [
        [200, 'key', '\r'],
        [410, 'key', 'b'],
        [470, 'key', '\r'],
        [526, 'shows', '> b'],
        [531, 'has', 3],
        [595, 'shows', '> '],
        [670, 'key', 'c'],
      ],
      670,
      null,
    ],
    [
      'draws nothing at once after Up and two Enters',
      '> ',
      [
        [200, 'key', '\x1b[A'],
        [320, 'key', '\r'],
        [325, 'shows', '> a'],
        [326, 'key', '\r'],
        [382, 'has', 3],
        [446, 'shows', '> '],
        [525, 'key', 'a'],
      ],
      525,
      null,
    ],
    [
      'leaves nothing of a message when letters were typed after Enter, too',
      '> ',
      [
        [10, 'key', '#'],
        [20, 'key', 'a'],
        [80, 'key', 'a'],
        [90, 'key', '\r'],
        [140, 'has', 2],
        [146, 'shows', '> #a'],
        [147, 'shows', '> #'],
        [155, 'key', 'c'],
        [159, 'shows', '> '],
      ],
      159,
      null,
    ],
    [
      'draws a sign again once the program has echoed two different letters',
      '$ ',
      [
        [25, 'key', '\t'],
        [225, 'key', '#'],
        [245, 'has', 2],
        [350, 'shows', '$ c'],
        [360, 'shows', '$ ca'],
        [361, 'shows', '$ ca#'],
        [440, 'shows', '$ '],
        [485, 'key', 'a'],
        [490, 'key', 'b'],
        [495, 'key', '#'],
        [606, 'has', 5],
        [885, 'shows', '$ a'],
        [895, 'shows', '$ ab'],
      ],
      895,
      '$ ab#|',
    ],
    [
      'takes no letter for an echo that came back for another one',
      '> ',
      [
        [200, 'key', '\x1b[A'],
        [210, 'key', 'a'],
        [220, 'key', '#'],
        [330, 'has', 2],
        [601, 'shows', '> ab'],
        [602, 'shows', '> aba'],
      ],
      602,
      null,
    ],
    [
      'takes no letter for an echo that an earlier message has, too',
      '> ',
      [
        [5, 'key', '\x1b[A'],
        [55, 'has', 1],
        [60, 'shows', '> a'],
        [65, 'key', 'a'],
        [70, 'key', 'c'],
        [185, 'has', 2],
      ],
      185,
      null,
    ],
    [
      'counts no letter that stood there before as an echo',
      '> ',
      [
        [100, 'shows', '> a'],
        [120, 'key', '\x1b[A'],
        [190, 'key', 'a'],
        [195, 'key', 'a'],
        [205, 'key', 'b'],
        [265, 'key', '#'],
        [315, 'has', 5],
        [520, 'shows', '> ab'],
      ],
      520,
      null,
    ],
    [
      'draws nothing after Enter in a password before the machine has it',
      '> Pass: ',
      [
        [10, 'key', 'x'],
        [25, 'key', '\r'],
        [90, 'shows', '> '],
        [95, 'key', 'b'],
      ],
      95,
      null,
    ],
    [
      'keeps a letter through half a redraw',
      '$ ',
      [
        [10, 'key', 'a'],
        [30, 'has', 1],
        [135, 'shows', '$ a'],
        [210, 'key', 'c'],
        [265, 'shows', '$ '],
      ],
      265,
      '$ ac|',
    ],
    [
      'takes the echo in a shell’s next line for one',
      '$ ',
      [
        [200, 'key', 'a'],
        [255, 'shows', '$ a'],
        [400, 'key', '\r'],
        [405, 'key', '#'],
        [410, 'key', 'b'],
        [415, 'shows', '$ '],
        [455, 'has', 3],
        [805, 'shows', '$ #'],
      ],
      805,
      '$ #b|',
    ],
    [
      'takes a letter for an echo although the last message had it',
      '> ',
      [
        [10, 'key', 'c'],
        [65, 'shows', '> c'],
        [70, 'key', '\r'],
        [85, 'shows', '> '],
        [130, 'key', 'c'],
        [135, 'key', 'a'],
        [170, 'shows', '> c'],
        [250, 'has', 3],
      ],
      250,
      '> ca|',
    ],
    [
      'takes no letter for an echo that the last answer had unseen',
      '> Pass: ',
      [
        [10, 'key', 'c'],
        [210, 'key', '\r'],
        [265, 'shows', '> '],
        [285, 'key', 'c'],
        [345, 'key', 'b'],
        [406, 'shows', '> c'],
        [407, 'has', 4],
      ],
      407,
      null,
    ],
    [
      'keeps a letter through half a redraw after Up',
      '> ',
      [
        [10, 'key', 'b'],
        [20, 'key', '\x1b[A'],
        [65, 'shows', '> b'],
        [66, 'shows', '> '],
      ],
      66,
      '> b|',
    ],
    [
      'draws nothing behind half a redraw after Enter',
      '> ',
      [
        [0, 'key', 'a'],
        [10, 'has', 1],
        [15, 'shows', '> a'],
        [20, 'key', 'b'],
        [70, 'shows', '> ab'],
        [80, 'key', '\r'],
        [90, 'shows', '> a'],
        [95, 'key', 'n'],
        [100, 'has', 4],
      ],
      100,
      null,
    ],
  ])('%s', (_, first, events, at, wanted) => {
    expect(run(first, first.startsWith('>'), events).get(at)).toBe(wanted);
  });
});
