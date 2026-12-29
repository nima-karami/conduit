import { CELL_LENGTH } from '@conduit/workspace/terminal-memory';
import { Terminal } from '@xterm/headless';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionScreens } from './session-screens';

const CSI = '\x1b[';
const HUGE = 20_000;

/** Everything the models were given, in the order they got it. */
function written() {
  const spy = vi.spyOn(Terminal.prototype, 'write');
  return () => spy.mock.calls.map(([data]) => String(data));
}

/** The count xterm acts on for each sequence in `data`: the last one opened before its end. */
const counts = (data: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are terminal sequences.
  [...data.matchAll(/\x1b\[(\d+)[\d;]*(?=[bILMSTZ])/g)].map((match) => Number(match[1]));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('session screens and counted sequences', () => {
  it.each([...'bILMSTZ'])('give a model no larger %s than it can use', async (final) => {
    const writes = written();
    const s = createSessionScreens();
    s.start('a', 20, 5);
    s.feed('a', `x${CSI}${HUGE};1${final}`);
    s.feed('a', `x${CSI}20`);
    s.resize('a', 30, 6);
    s.feed('a', `000${final}`);
    await s.snapshot('a');
    const sent = counts(writes().join(''));
    expect(sent.length).toBeGreaterThan(0);
    expect(Math.max(...sent)).toBeLessThan(500);
  });

  it('cap the output replayed into a model that starts later', async () => {
    const writes = written();
    const s = createSessionScreens();
    s.keepTail('a', 20, 5);
    s.feed('a', `x${CSI}${HUGE}`);
    s.resize('a', 30, 6);
    s.feed('a', `bx${CSI}${HUGE}`);
    s.start('a', 30, 6);
    s.feed('a', 'Send');
    const snap = await s.snapshot('a');
    const sent = counts(writes().join(''));
    expect(sent).toHaveLength(2);
    expect(Math.max(...sent)).toBeLessThan(1000);
    expect(snap?.lines.length).toBe(6);
  });

  it('give the model many sequences in several writes', async () => {
    const writes = written();
    const s = createSessionScreens();
    s.start('a', 20, 5);
    s.feed('a', `${CSI}1L`.repeat(500));
    await s.snapshot('a');
    expect(Math.max(...writes().map((data) => data.split('\x1b').length))).toBeLessThan(100);
  });

  it('parse output at the size the session had when it came', async () => {
    const s = createSessionScreens();
    s.start('a', 20, 3);
    s.feed('a', `${CSI}99;1Hlow`);
    s.resize('a', 20, 6);
    const snap = await s.snapshot('a');
    expect(snap?.lines).toEqual(['', '', 'low', '', '', '']);
  });

  it('refuse a size that is not whole at once, and keep working', async () => {
    const s = createSessionScreens();
    s.start('a', 20, 3);
    expect(() => s.resize('a', Number.NaN, 3)).toThrow();
    s.feed('a', 'on');
    expect((await s.snapshot('a'))?.lines[0]).toBe('on');
  });

  it('keep no links', async () => {
    const write = vi.spyOn(Terminal.prototype, 'write');
    const s = createSessionScreens();
    s.start('a', 20, 3);
    s.feed('a', '\x1b]8;;https://example.com\x07text\x1b]8;;\x07');
    expect((await s.snapshot('a'))?.lines[0]).toBe('text');
    const links = Reflect.get(
      Reflect.get(write.mock.contexts[0] as object, '_core'),
      '_oscLinkService',
    );
    expect(links._dataByLinkId.size).toBe(0);
  });

  it('keep only the first marks of a cell', async () => {
    const s = createSessionScreens();
    s.start('a', 20, 3);
    s.feed('a', `e${'\u0301'.repeat(100)}${CSI}4bz`);
    const snap = await s.snapshot('a');
    expect(snap?.cursorX).toBe(6);
    expect(snap?.lines[0]?.length).toBeLessThanOrEqual(5 * CELL_LENGTH + 1);
  });
});
