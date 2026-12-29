// @vitest-environment jsdom
import { Terminal as Headless } from '@xterm/headless';
import { Terminal as Browser } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import { boundTerminalMemory, CELL_LENGTH } from './terminal-memory';

const CSI = '\x1b[';
const MARK = '\u0301';
const SIZE = { cols: 12, rows: 4, scrollback: 6 };

describe.each([
  ['the engine’s xterm', Headless],
  ['the window’s xterm', Browser],
])('%s', (_name, Terminal) => {
  const open = () => {
    const term = new Terminal({ ...SIZE, allowProposedApi: true });
    const bound = boundTerminalMemory(term);
    return {
      term,
      bound,
      write: (data: string) => new Promise<void>((done) => term.write(data, done)),
    };
  };
  const cells = (term: InstanceType<typeof Terminal>) => {
    const buffer = term.buffer.active;
    return Array.from({ length: buffer.length }, (_, y) =>
      Array.from({ length: term.cols }, (_, x) => buffer.getLine(y)?.getCell(x)?.getChars() ?? ''),
    );
  };

  // An xterm that is built differently fails here: then the bounds are adapted.
  it('has the parts the bounds need', () => {
    expect(open().bound).toBe('bounded');
    expect(open().bound).toBe('bounded');
  });

  it('keeps the first marks of a cell, however they arrive', async () => {
    const { term, write } = open();
    for (let i = 0; i < 5; i += 1) await write(i === 0 ? `e${MARK.repeat(20)}` : MARK.repeat(20));
    expect(cells(term)[0]?.[0]).toBe(`e${MARK.repeat(CELL_LENGTH - 1)}`);
    await write('z');
    expect(cells(term)[0]?.[1]).toBe('z');
  });

  it('leaves text with a few marks alone', async () => {
    const { term, write } = open();
    await write(`e${MARK}\u0323o\u4e00${MARK}${CSI}2b`);
    expect(cells(term)[0]?.slice(0, 8)).toEqual([
      `e${MARK}\u0323`,
      'o',
      `\u4e00${MARK}`,
      '',
      `\u4e00${MARK}`,
      '',
      `\u4e00${MARK}`,
      '',
    ]);
  });

  it('gives a repeat the same result with the smallest count', async () => {
    const plain = new Terminal({ ...SIZE, allowProposedApi: true });
    const { term, write } = open();
    const inner = Reflect.get(Reflect.get(term, '_core'), '_inputHandler');
    const repeat = vi.spyOn(inner, 'print');
    for (const count of [0, 1, 30, 143, 144, 145, 151, 400, 5000]) {
      const data = `\r\nab${CSI}${count}bc`;
      await new Promise<void>((done) => plain.write(data, done));
      await write(data);
      expect(cells(term), `count ${count}`).toEqual(cells(plain));
      expect(term.buffer.active.cursorX).toBe(plain.buffer.active.cursorX);
    }
    // One place on every line, the history included, and one more line's worth.
    const most = (SIZE.rows + SIZE.scrollback + 4) * SIZE.cols;
    for (const [, start, end] of repeat.mock.calls as [unknown, number, number][])
      expect(end - start).toBeLessThanOrEqual(most);
  });
});

it('says so when a terminal is built differently, and still takes no large repeat', () => {
  const handlers: ((params: number[]) => boolean)[] = [];
  const parser = {
    registerCsiHandler: (_id: unknown, handler: (params: number[]) => boolean) =>
      handlers.push(handler),
  };
  const term = { cols: 10, rows: 5, parser };
  expect(boundTerminalMemory(term as never)).toBe('unknown');
  expect(handlers[0]?.([20])).toBe(false);
  expect(handlers[0]?.([100_000])).toBe(true);
});
