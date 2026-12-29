// @vitest-environment jsdom
import { Terminal as Headless } from '@xterm/headless';
import { Terminal as Browser } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import { keepSecondScreenInSize, lacksLines } from './second-screen';

const line = (length: number) => `${'x'.repeat(length)}\r\n`;
/** An editor that scrolls its text above a status row. */
const scrolls = (rows: number) => `\x1b[1;${rows - 1}r\x1b[${rows - 1};1H\r\ntext\x1b[r`.repeat(30);

describe.each([
  ['the engine’s xterm', Headless],
  ['the window’s xterm', Browser],
])('%s', (_name, Terminal) => {
  const open = (cols: number, rows: number, windows = false) => {
    const term = new Terminal({
      cols,
      rows,
      scrollback: 50,
      allowProposedApi: true,
      ...(windows ? { windowsPty: { backend: 'conpty' as const, buildNumber: 22631 } } : {}),
    });
    return {
      term,
      write: (data: string) => new Promise<void>((done) => term.write(data, done)),
      resize: (c: number, r: number) => {
        term.resize(c, r);
        return keepSecondScreenInSize(term);
      },
    };
  };

  it('keeps every row of an editor in a terminal that was higher before', async () => {
    const { term, write, resize } = open(80, 40, true);
    expect(resize(80, 24)).toBe('corrected');
    await write(`\x1b[?1049h${scrolls(24)}`);
    expect(term.buffer.active.baseY).toBe(0);
    expect(resize(80, 40)).toBe('not-needed');
    expect(lacksLines(term)).toBe(false);
    expect(term.buffer.active.length).toBe(40);
  });

  it('keeps them through many sizes, also when the editor is left and opened again', async () => {
    const { term, write, resize } = open(29, 10);
    resize(5, 6);
    await write(`\x1b[?1049h${line(40)}\x1b[2;5r`);
    resize(17, 10);
    await write(line(100));
    resize(5, 11);
    await write(line(55));
    expect(lacksLines(term)).toBe(false);
    await write('\x1b[?1049l');
    resize(60, 30);
    resize(60, 12);
    await write(`\x1b[?1049h${scrolls(12)}`);
    for (const rows of [30, 9, 41]) {
      resize(60, rows);
      expect(lacksLines(term)).toBe(false);
      expect(term.buffer.active.baseY).toBe(0);
    }
  });

  // An xterm that no longer needs it, or is built differently, fails here: then the correction goes or is adapted.
  it('still has the fault without it', async () => {
    const { term, write } = open(80, 40, true);
    term.resize(80, 24);
    await write(`\x1b[?1049h${scrolls(24)}`);
    term.resize(80, 40);
    expect(lacksLines(term)).toBe(true);
  });

  it('leaves the history of a shell alone', async () => {
    const { term, write, resize } = open(80, 24);
    for (let i = 0; i < 40; i++) await write(`${i}\r\n`);
    const before = term.buffer.normal.length;
    resize(80, 12);
    resize(80, 24);
    expect(term.buffer.normal.length).toBe(before);
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe('0');
  });
});

it('does nothing to a terminal that is built differently', () => {
  const lines = { length: 0, baseY: 0 };
  const term = { rows: 24, buffer: { normal: { length: 24, baseY: 0 }, alternate: lines } };
  expect(keepSecondScreenInSize(term)).toBe('unknown');
  expect(keepSecondScreenInSize({ ...term, _core: { buffers: { alt: {} } } } as typeof term)).toBe(
    'unknown',
  );
});
