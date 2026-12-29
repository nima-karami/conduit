import { Terminal } from '@xterm/headless';
import { afterEach, expect, it, vi } from 'vitest';
import { createPaintSettle, findHit } from './terminal-hit';

afterEach(() => vi.useRealTimers());

async function terminal(data: string, cols = 10) {
  const term = new Terminal({ cols, rows: 4, scrollback: 100, allowProposedApi: true });
  await new Promise<void>((done) => term.write(data, done));
  return term;
}
const place = async (data: string, hit: Parameters<typeof findHit>[2], cols = 10) => {
  const term = await terminal(data, cols);
  return findHit(term.buffer, term.cols, hit);
};

it('finds a match that wraps onto the next row', async () => {
  const hit = { term: 'needle', text: 'aaaaaaa needle', sameBelow: 0 };
  expect(await place('first\r\naaaaaaa needle\r\n', hit)).toEqual({ row: 1, col: 8, length: 6 });
});

it('counts cells, not characters, after wide characters', async () => {
  const hit = { term: 'ab', text: '漢字 ab', sameBelow: 0 };
  expect(await place('漢字 ab', hit)).toEqual({ row: 0, col: 5, length: 2 });
});

it('selects both cells of a wide character, and skips the one it left empty', async () => {
  // It doesn't fit the last cell, which stays empty and is no part of the line.
  const hit = { term: 'i漢 e', text: 'abcdefghi漢 end', sameBelow: 0 };
  expect(await place('abcdefghi漢 end', hit)).toEqual({ row: 0, col: 8, length: 6 });
});

it('picks among equal lines by how many are below', async () => {
  const data = 'x one\r\nother\r\nx one\r\nx one';
  const at = (sameBelow: number) => place(data, { term: 'one', text: 'x one', sameBelow });
  expect((await at(0))?.row).toBe(3);
  expect((await at(2))?.row).toBe(0);
  expect(await at(3)).toBeNull();
});

it('matches the case only when asked', async () => {
  const hit = { term: 'ONE', text: 'x one', sameBelow: 0 };
  expect(await place('x one', hit)).not.toBeNull();
  expect(await place('x one', { ...hit, matchCase: true })).toBeNull();
});

it('takes a long line for the hit that shows the same part of it', async () => {
  const line = `${'a'.repeat(300)}needle${'b'.repeat(300)}`;
  const text = `${'a'.repeat(117)}needle${'b'.repeat(117)}`;
  const found = await place(line, { term: 'needle', text, sameBelow: 0 }, 100);
  expect(found).toEqual({ row: 3, col: 0, length: 6 });
});

it('looks on the screen of a full-screen program, and not behind it', async () => {
  const data = 'before\r\n\x1b[?1049h\x1b[Hnow';
  expect(await place(data, { term: 'now', text: 'now', sameBelow: 0 })).toEqual({
    row: 0,
    col: 0,
    length: 3,
  });
  // The history is there, but can't be shown while the program has the screen.
  expect(await place(data, { term: 'before', text: 'before', sameBelow: 0 })).toBeNull();
});

it('is ready once no history was painted for a while', async () => {
  vi.useFakeTimers();
  const settled = vi.fn();
  const paint = createPaintSettle(settled);
  paint.painting();
  paint.painted();
  await vi.advanceTimersByTimeAsync(300);
  // A second paint of the same start.
  paint.painting();
  await vi.advanceTimersByTimeAsync(1000);
  expect(paint.ready()).toBe(false);
  paint.painted();
  await vi.advanceTimersByTimeAsync(400);
  expect(paint.ready()).toBe(true);
  expect(settled).toHaveBeenCalledTimes(1);
});

it('is ready after live output alone, which does not put it off again', async () => {
  vi.useFakeTimers();
  const paint = createPaintSettle(() => {});
  paint.live();
  await vi.advanceTimersByTimeAsync(300);
  paint.live();
  await vi.advanceTimersByTimeAsync(100);
  expect(paint.ready()).toBe(true);
});
