import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSessionScreens } from './session-screens';

const line = (length: number) => `${'x'.repeat(length)}\r\n`;
const uncaught: unknown[] = [];
const catchIt = (error: unknown) => uncaught.push(error);

// xterm throws from a timer, where only the process hears of it.
beforeEach(() => {
  uncaught.length = 0;
  process.on('uncaughtException', catchIt);
});
afterEach(() => {
  process.off('uncaughtException', catchIt);
});

/** Wrapped text and two resizes after which xterm 6 has fewer lines than rows. */
function breakIt(s: ReturnType<typeof createSessionScreens>, id: string) {
  s.start(id, 80, 24);
  for (const length of [200, 300, 200, 300, 300, 100]) s.feed(id, line(length));
  s.resize(id, 52, 28);
  s.resize(id, 47, 35);
}

/** A full-screen program that opened in a smaller terminal than before. */
function breakSecondScreen(s: ReturnType<typeof createSessionScreens>, id: string) {
  s.start(id, 29, 10);
  s.resize(id, 5, 6);
  s.feed(id, `\x1b[?1049h${line(40)}\x1b[2;5r`);
  s.resize(id, 17, 10);
  s.feed(id, line(100));
  s.resize(id, 5, 11);
}

it.each([
  ['wrapped text', breakIt],
  ['a full-screen program', breakSecondScreen],
])('resizes do not break a model with %s', async (_, resizes) => {
  const broken: string[] = [];
  const s = createSessionScreens({ onBroken: (id) => broken.push(id) });
  resizes(s, 'a');
  s.feed('a', line(200));
  expect(await s.snapshot('a')).toBeDefined();
  expect(broken).toEqual([]);
  expect(uncaught).toEqual([]);
});

// Without history xterm still loses lines, which is how these get a broken one.
describe('a model that a resize breaks all the same', () => {
  it('is dropped, and output that already waits for it does no harm', async () => {
    const broken: string[] = [];
    const s = createSessionScreens({ scrollback: 0, onBroken: (id) => broken.push(id) });
    breakIt(s, 'a');
    for (let i = 0; i < 20; i += 1) s.feed('a', line(200));
    await expect(s.snapshot('a')).resolves.toBeUndefined();
    // Its queue is parsed after it is gone.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(broken).toEqual(['a']);
    expect(s.has('a')).toBe(false);
    expect(uncaught).toEqual([]);
  });

  it('leaves the others, and one that a resize did not break, alone', async () => {
    const broken: string[] = [];
    const s = createSessionScreens({ scrollback: 0, onBroken: (id) => broken.push(id) });
    s.start('b', 80, 24);
    s.feed('b', 'whole');
    breakIt(s, 'a');
    s.resize('b', 47, 35);
    await s.snapshot('a');
    expect((await s.snapshot('b'))?.lines[0]).toBe('whole');
    expect(broken).toEqual(['a']);
  });
});
