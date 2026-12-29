// @vitest-environment jsdom
import { Terminal as Headless } from '@xterm/headless';
import { Terminal as Browser } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import { boundTerminalMemory, CELL_LENGTH, LINK_PLACES, PAYLOAD_LENGTH } from './terminal-memory';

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

  it.each([0, 1])('keeps no half character at the limit, after %i marks', async (marks) => {
    const { term, write } = open();
    const tag = '\u{e0067}';
    await write(`e${MARK.repeat(marks)}${tag.repeat(20)}`);
    const text = cells(term)[0]?.[0] ?? '';
    expect(text.isWellFormed()).toBe(true);
    expect(text).toBe(
      `e${MARK.repeat(marks)}${tag.repeat(Math.floor((CELL_LENGTH - 1 - marks) / 2))}`,
    );
  });

  it('drops the oldest links and keeps their text', async () => {
    const { term, write } = open();
    const link = (at: number) => `\x1b]8;;https://example.com/${at}\x07x\x1b]8;;\x07\r`;
    const links = Reflect.get(Reflect.get(term, '_core'), '_oscLinkService');
    const kept: Map<number, { data: { uri: string } }> = Reflect.get(links, '_dataByLinkId');
    const first = Array.from({ length: LINK_PLACES }, (_, at) => link(at)).join('');
    await write(first);
    expect(kept.size).toBe(LINK_PLACES);
    await write(link(LINK_PLACES) + link(LINK_PLACES + 1));
    expect(kept.size).toBe(LINK_PLACES);
    const uris = [...kept.values()].map(({ data }) => data.uri);
    expect(uris[0]).toBe('https://example.com/2');
    expect(uris.at(-1)).toBe(`https://example.com/${LINK_PLACES + 1}`);
    expect(cells(term)[0]?.[0]).toBe('x');
  });

  it.each([
    [
      'a program',
      (_term: { reset(): void }, write: (data: string) => Promise<void>) => write('\x1bc'),
    ],
    ['Conduit', async (term: { reset(): void }) => term.reset()],
  ])('keeps no link of the screens that %s reset', async (_by, reset) => {
    const { term, write } = open();
    const links = Reflect.get(Reflect.get(term, '_core'), '_oscLinkService');
    const count = () => [links._dataByLinkId.size, links._entriesWithId.size];
    const link = '\x1b]8;id=a;https://example.com\x07x\x1b]8;;https://example.com\x07y\x1b]8;;\x07';
    await write(link);
    expect(count()).toEqual([2, 1]);
    await reset(term, write);
    expect(count()).toEqual([0, 0]);
    await write(link);
    expect(count()).toEqual([2, 1]);
  });

  it('repeats a long cell over one screen at most, and a plain one over the history', async () => {
    const { term, write } = open();
    const print = vi.spyOn(Reflect.get(Reflect.get(term, '_core'), '_inputHandler'), 'print');
    const longest = () =>
      Math.max(
        ...(print.mock.calls as [unknown, number, number][]).map(([, from, to]) => to - from),
      );
    await write(`e${MARK.repeat(2)}${CSI}5000b`);
    expect(longest()).toBe(SIZE.cols * SIZE.rows * 3);
    print.mockClear();
    await write(`\r\ne${MARK}${CSI}5000b`);
    expect(longest()).toBeGreaterThan(SIZE.cols * (SIZE.rows + SIZE.scrollback) * 2);
  });

  it('looks through the lines of a link once for each line, not for each character', async () => {
    const { term, write } = open();
    const marker = vi.spyOn(Array.prototype, 'every');
    await write(`\x1b]8;;https://example.com\x07${'x'.repeat(5 * SIZE.cols)}\x1b]8;;\x07`);
    const looks = marker.mock.contexts.filter(
      (list) => Reflect.get(Object(list)[0] ?? {}, 'line') !== undefined,
    );
    marker.mockRestore();
    expect(looks.length).toBeLessThanOrEqual(5);
    expect(
      cells(term)
        .flat()
        .filter((cell) => cell === 'x'),
    ).toHaveLength(5 * SIZE.cols);
  });

  it('drops a title that is too long, also one that never ends', async () => {
    const { term, write } = open();
    const titles: string[] = [];
    term.onTitleChange((title) => titles.push(title));
    const parser = Reflect.get(Reflect.get(Reflect.get(term, '_core'), '_inputHandler'), '_parser');
    const [handler] = Reflect.get(Reflect.get(parser, '_oscParser'), '_handlers')[0];
    await write(`\x1b]0;${'t'.repeat(PAYLOAD_LENGTH)}`);
    expect(handler._data.length).toBe(PAYLOAD_LENGTH);
    await write('t'.repeat(10));
    expect(handler._data).toBe('');
    await write('\x07\x1b]0;next\x07after');
    expect(titles).toEqual(['next']);
    expect(cells(term)[0]?.slice(0, 5).join('')).toBe('after');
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
  const active = { baseY: 0, cursorX: 0, cursorY: 0, getLine: () => undefined };
  const term = { cols: 10, rows: 5, parser, buffer: { active } };
  expect(boundTerminalMemory(term as never)).toBe('unknown');
  expect(handlers[0]?.([20])).toBe(false);
  expect(handlers[0]?.([100_000])).toBe(true);
});
