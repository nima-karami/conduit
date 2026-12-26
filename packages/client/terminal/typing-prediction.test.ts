import { readFileSync } from 'node:fs';
import { MCP_ADAPTERS } from '@conduit/workspace/conduit-mcp/adapters';
import { inputBoxPrompt, inputBoxTop } from '@conduit/workspace/input-box-rows';
import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { cursorLine, rowViews } from './terminal-line';
import { createTypingPrediction, type Line } from './typing-prediction';

const line = (text: string, col = text.length, hint = false): Line => ({
  row: 0,
  cells: [...text.padEnd(40)],
  col,
  hint,
});
const shown = (p: ReturnType<typeof createTypingPrediction>) => {
  const now = p.predicted();
  return now && { text: now.cells.join('').trimEnd(), col: now.col };
};
/** A shell that has echoed one letter. */
function proven() {
  const p = createTypingPrediction();
  p.typed('a', 1, line('$ '), false);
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
  const read = () => cursorLine(term) as Line;
  const write = (data: string) => new Promise<void>((done) => term.write(data, done));
  await write(events[0][1]);
  const keys = events.slice(1);
  const wanted: { text: string; col: number }[] = [];
  const guesses: ({ text: string; col: number } | null)[] = [];
  const late: (() => Promise<void>)[] = [];
  let now = 0;
  let sent = 0;
  for (const [key, output] of keys) {
    const buf = term.buffer.active;
    const at = buf.baseY + buf.cursorY;
    sent += key.length;
    const seq = sent;
    p.typed(key, seq, read(), inputBoxTop(rowViews(term), at, { cols, rows, prompt }) !== null);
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
  p.typed('\r', 2, line('$ a'), false);
  p.handled(2, line('Password: '), 10);
  p.check(line('Password: '), 60);
  let now = 60;
  for (let seq = 3; seq < 12; seq++) {
    p.typed('x', seq, line('Password: '), false);
    expect(p.predicted()).toBeNull();
    now += 100;
    p.handled(seq, line('Password: '), now);
    p.check(line('Password: '), now + 50);
    expect(p.predicted()).toBeNull();
  }
});

it('takes a wrong guess back and waits for proof again, also in an agent’s box', () => {
  const p = createTypingPrediction();
  const box = line('> ', 2);
  p.typed('h', 1, box, true);
  expect(shown(p)).toEqual({ text: '> h', col: 3 });
  p.handled(1, box, 100);
  p.check(box, 399);
  expect(shown(p)).not.toBeNull();
  p.check(box, 401);
  expect(p.predicted()).toBeNull();
  p.check(box, 500);
  p.typed('j', 2, box, true);
  expect(p.predicted()).toBeNull();
  p.handled(2, box, 600);
  p.check(line('> j'), 610);
  p.typed('k', 3, line('> j'), true);
  expect(shown(p)).toEqual({ text: '> jk', col: 4 });
});

it('does not take a sign for text in an empty input box', () => {
  const p = createTypingPrediction();
  p.typed('?', 1, line('> ', 2), true);
  expect(p.predicted()).toBeNull();
});

it('follows the letters typed after a key it cannot foresee', () => {
  const p = proven();
  p.typed('\t', 2, line('$ a'), false);
  p.typed('b', 3, line('$ a'), false);
  p.typed('c', 4, line('$ a'), false);
  expect(p.predicted()).toBeNull();
  p.handled(2, line('$ a'), 100);
  p.check(line('$ apple '), 150);
  p.handled(3, line('$ apple '), 160);
  p.check(line('$ apple b'), 165);
  expect(shown(p)).toEqual({ text: '$ apple bc', col: 10 });
});

it('will not delete or enter what the person did not type', () => {
  const p = proven();
  p.typed('\x7f', 2, line('$ a'), false);
  expect(shown(p)).toEqual({ text: '$', col: 2 });
  p.typed('\x7f', 3, line('$ a'), false);
  expect(shown(p)).toEqual({ text: '$', col: 2 });
});

it('leaves a border and the edge of the line alone', () => {
  const p = proven();
  const bordered = line(`$ a${' '.repeat(20)}|`, 3);
  p.typed('b', 2, bordered, false);
  expect(shown(p)?.text).toBe(`$ ab${' '.repeat(19)}|`);
  const full = proven();
  const long = line('$ a'.padEnd(37, 'x'));
  full.typed('b', 2, long, false);
  expect(full.predicted()).toBeNull();
});

it('keeps showing the line while a redraw arrives in pieces', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'), false);
  p.handled(2, line('$ a'), 100);
  p.check(line('$ ab', 0), 101);
  expect(shown(p)).toEqual({ text: '$ ab', col: 4 });
  p.check(line('$ ab'), 110);
  expect(p.waiting()).toBe(false);
});

it('follows a line that the program moves', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'), false);
  p.check({ ...line('$ a'), row: 4 }, 50);
  expect(p.predicted()?.row).toBe(4);
  expect(shown(p)).toEqual({ text: '$ ab', col: 4 });
});

it('keeps the letters on their own row when Enter moves on', () => {
  const p = proven();
  p.typed('b', 2, line('$ a'), false);
  p.typed('\r', 3, line('$ a'), false);
  p.check({ ...line(''), row: 1 }, 50);
  expect(p.predicted()?.row).toBe(0);
  p.handled(3, { ...line('$ '), row: 2 }, 60);
  p.check({ ...line('$ '), row: 2 }, 101);
  expect(p.predicted()).toBeNull();
  expect(p.waiting()).toBe(false);
});
