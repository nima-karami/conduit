import { Terminal } from '@xterm/headless';
import { describe, expect, it, vi } from 'vitest';
import { createTerminalWriter, overlap, rejoin } from './terminal-rejoin';

const HISTORY = 2000;
const terminal = (cols = 120, rows = 40) =>
  new Terminal({ cols, rows, scrollback: 10_000, allowProposedApi: true });
const write = (term: Terminal, data: string) =>
  new Promise<void>((resolve) => term.write(data, resolve));
const rowsOf = (term: Terminal, from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) =>
    (term.buffer.normal.getLine(from + i)?.translateToString(true) ?? '').trimEnd(),
  );
/** Whole lines, whatever the width they are shown at. */
function shown(term: Terminal) {
  const { normal } = term.buffer;
  const lines: string[] = [];
  for (let i = 0; i < normal.length; i++) {
    const row = normal.getLine(i);
    const text = row?.translateToString(true) ?? '';
    if (row?.isWrapped) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.map((line) => line.trimEnd()).filter(Boolean);
}
/** What hc 0.1.23 sends to a viewer that attaches with `HISTORY` lines, as captured from it. */
function paintOf(machine: Terminal, after = '') {
  const { baseY } = machine.buffer.normal;
  const history = rowsOf(machine, Math.max(0, baseY - HISTORY), baseY);
  const screen = rowsOf(machine, baseY, baseY + machine.rows)
    .join('\r\n')
    .trimEnd();
  const clear = '\x1b[H\x1b[2J';
  const before = history.length
    ? `${clear}${history.join('\r\n')}\x1b[0m\r\n${'\n'.repeat(machine.rows)}`
    : '';
  return `\x18\x1b[!p\x1b[?1049l${before}${clear}${screen}${after}`;
}
const log = (from: number, to: number, line = (i: number) => `line ${i}`) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${line(from + i)}\r\n`).join('');
const numbered = (from: number, to: number, line = (i: number) => `line ${i}`) =>
  Array.from({ length: to - from + 1 }, (_, i) => line(from + i));

async function both(output: string, cols = 120, rows = 40) {
  const machine = terminal(cols, rows);
  const window = terminal(cols, rows);
  await Promise.all([write(machine, output), write(window, output)]);
  return { machine, window };
}
async function comeBack(window: Terminal, machine: Terminal, after = '') {
  window.resize(machine.cols, machine.rows);
  const { data, kept } = rejoin(window, paintOf(machine, after));
  await write(window, data);
  return kept;
}

describe('a terminal that comes back after a drop', () => {
  it('keeps lines that are older than what the machine sends', async () => {
    const { machine, window } = await both(log(1, 5000));
    expect(await comeBack(window, machine)).toBe(true);
    expect(shown(window)).toEqual(numbered(1, 5000));
  });

  it('gets what was printed meanwhile, once, also after a second drop', async () => {
    const { machine, window } = await both(log(1, 500));
    for (const [from, to] of [
      [501, 503],
      [504, 700],
      [701, 701],
    ]) {
      await write(machine, log(from, to));
      expect(await comeBack(window, machine)).toBe(true);
      expect(shown(window)).toEqual(numbered(1, to));
    }
  });

  it('leaves no blank line where it joins', async () => {
    const { machine, window } = await both(log(1, 100));
    await write(machine, log(101, 110));
    await comeBack(window, machine);
    expect(rowsOf(window, 0, window.buffer.normal.baseY)).toEqual(numbered(1, 71));
  });

  it.each([
    [80, 40],
    [200, 40],
    [120, 20],
    [120, 60],
  ])('joins at another size: %i by %i', async (cols, rows) => {
    const long = (i: number) => `line ${i} ${'some words '.repeat(i % 20)}`.trimEnd();
    const { machine, window } = await both(log(1, 300, long));
    machine.resize(cols, rows);
    await write(machine, log(301, 320, long));
    expect(await comeBack(window, machine)).toBe(true);
    const lines = shown(window);
    const text = (some: string[]) => some.join('').replace(/\s/g, '');
    // hc doesn't mark a line it broke, so only the text is the same.
    for (const line of numbered(1, 320, long)) expect(text(lines)).toContain(text([line]));
    expect(lines.filter((line) => line.startsWith('line 7 '))).toHaveLength(1);
  });

  const repeated = (i: number) => `step ${i % 10}`;
  it('shows a log that repeats itself once while the machine still has all of it', async () => {
    const { machine, window } = await both(log(1, 1000, repeated));
    await write(machine, log(1001, 1100, repeated));
    expect(await comeBack(window, machine)).toBe(true);
    expect(shown(window)).toEqual(numbered(1, 1100, repeated));
  });

  it.each([10, 500])('does not grow a log that repeats every %i lines at each drop', async (n) => {
    const step = (i: number) => `step ${i % n}`;
    const { machine, window } = await both(`first\r\n${log(1, 3000, step)}`);
    const before = shown(window);
    for (let drop = 0; drop < 4; drop++) expect(await comeBack(window, machine)).toBe(true);
    expect(shown(window)).toEqual(before);
    await write(machine, `${log(3001, 3100, step)}last\r\n`);
    expect(await comeBack(window, machine)).toBe(true);
    // How often it repeated can be short, and nothing else.
    expect(new Set(shown(window))).toEqual(new Set([...before, 'last']));
    expect(shown(window).length).toBeGreaterThanOrEqual(before.length);
  });

  it('does not join on one line that is there many times', async () => {
    const waiting = () => 'waiting';
    const { machine, window } = await both(log(1, 2500, waiting));
    await write(machine, log(2501, 2550));
    expect(await comeBack(window, machine)).toBe(false);
    expect(shown(window).slice(-50)).toEqual(numbered(2501, 2550));
  });

  it('loses nothing when only an older line differs, and repeats it only once', async () => {
    const { machine, window } = await both(log(1, 4000));
    await write(window, `left over\r\n${log(4001, 5000)}`);
    await write(machine, log(4001, 5000));
    window.scrollLines(-3000);
    const at = window.buffer.active.viewportY;
    await write(machine, log(5001, 5100));
    expect(await comeBack(window, machine)).toBe(true);
    expect(window.buffer.active.viewportY).toBe(at);
    const once = shown(window);
    expect(new Set(once)).toEqual(new Set(['left over', ...numbered(1, 5100)]));
    await write(machine, log(5101, 5200));
    expect(await comeBack(window, machine)).toBe(true);
    expect(shown(window)).toEqual([...once, ...numbered(5101, 5200)]);
  });

  it('keeps older lines however much was printed meanwhile', async () => {
    const { machine, window } = await both(log(1, 3000));
    await write(window, `left over\r\n${log(3001, 4100)}`);
    await write(machine, log(3001, 4100));
    await write(
      machine,
      log(4101, 5000, (i) => `line ${i} ${'long '.repeat(15)}`.trimEnd()),
    );
    expect(await comeBack(window, machine)).toBe(true);
    expect(shown(window)).toContain('line 1');
  });

  it('keeps what was only on its screen when lines are missing between', async () => {
    const long = log(1, 150, (i) => `file ${i}`);
    const { machine, window } = await both(`${log(1, 4000)}${long}`);
    const screen = numbered(1, 30, (i) => `on screen ${i}`);
    await write(window, `${screen.join('\r\n')}\r\n`);
    await write(machine, `${screen.join('\r\n')}\r\n${log(4001, 7000)}${long}${log(7001, 7050)}`);
    await comeBack(window, machine);
    expect(shown(window)).toEqual(expect.arrayContaining(screen));
  });

  it('loses nothing when a long output comes again after a gap', async () => {
    const long = log(1, 150, (i) => `file ${i}`);
    const { machine, window } = await both(log(1, 4000) + long);
    await write(machine, log(4001, 7000) + long);
    await comeBack(window, machine);
    const text = new Set(shown(window));
    for (const line of [...numbered(1, 4000), ...shown(machine).slice(-1900)])
      expect(text).toContain(line);
  });

  const block = log(1, 60, (i) => `summary ${i}`);
  it('does not join where the same lines came again after a gap', async () => {
    const { machine, window } = await both(log(1, 300) + block);
    await write(machine, log(301, 3000) + block + log(3001, 3100));
    expect(await comeBack(window, machine)).toBe(false);
    expect(shown(window)).toEqual(shown(machine).slice(-shown(window).length));
    expect(shown(window)).toContain('line 2000');
  });

  it('skips nothing that the window never had', async () => {
    const { machine, window } = await both(block);
    await write(machine, log(1, 3000) + block);
    expect(await comeBack(window, machine)).toBe(false);
    expect(shown(window)).toContain('line 1500');
  });

  it('skips nothing after the program cleared its history', async () => {
    const { window } = await both(block);
    const machine = terminal();
    await write(machine, log(1, 500) + block);
    expect(await comeBack(window, machine)).toBe(false);
    expect(shown(window)).toEqual(shown(machine));
  });

  it.each([1500, 2500])('finds the right one of two same blocks, %i lines apart', async (apart) => {
    const { machine, window } = await both(log(1, 30) + block + log(31, apart) + block);
    await write(machine, 'after\r\n');
    expect(await comeBack(window, machine)).toBe(true);
    expect(shown(window)).toEqual(shown(machine));
  });

  it('does not join on what a full-screen program shows', async () => {
    const { machine, window } = await both(log(1, 300));
    await write(machine, log(301, 5000));
    const pager = `\x1b[?1049h\x1b[H${log(245, 275).trimEnd()}`;
    expect(await comeBack(window, machine, pager)).toBe(false);
    expect(shown(window)).toContain('line 4000');
  });

  it('keeps its lines when the machine sends only the screen', async () => {
    const { machine, window } = await both(log(1, 500));
    const all = paintOf(machine);
    const screen = `\x18\x1b[!p${all.slice(all.lastIndexOf('\x1b[H\x1b[2J'))}`;
    const { data, kept } = rejoin(window, screen);
    expect([data, kept]).toEqual([screen, true]);
    await write(window, data);
    expect(shown(window)).toEqual(numbered(1, 500));
  });

  it.each([60, 61, 62, 63, 64])('keeps blank lines when %i rows had scrolled off', async (rows) => {
    const text = `${log(1, 61)}\r\n\r\n${log(62, 200)}`;
    const window = terminal();
    const machine = terminal();
    await write(
      window,
      text
        .split('\r\n')
        .slice(0, rows + 40)
        .join('\r\n'),
    );
    await write(machine, text);
    expect(await comeBack(window, machine)).toBe(true);
    const { baseY } = machine.buffer.normal;
    expect(rowsOf(window, 0, baseY)).toEqual(rowsOf(machine, 0, baseY));
  });

  it.each(['a terminal of this computer', 'a program after one that ended'])(
    'leaves what is there for %s',
    async (which) => {
      const { window } = await both(log(1, 500));
      const another = terminal();
      await write(
        another,
        log(1, 100, (i) => `new ${i}`),
      );
      const remote = which !== 'a terminal of this computer';
      const writer = createTerminalWriter(window, remote);
      if (remote) writer.exit(() => window.write('[ended]\r\n'));
      const paint = paintOf(another);
      writer.paint(paint, undefined, ({ data }) => window.write(data));
      await write(window, '');
      // The paint clears the screen, so what had scrolled off is what stays.
      expect(shown(window).slice(0, 460)).toEqual(numbered(1, 460));
      expect(shown(window).slice(-100)).toEqual(numbered(1, 100, (i) => `new ${i}`));
      await write(
        another,
        log(101, 120, (i) => `new ${i}`),
      );
      if (!remote) return;
      writer.paint(paintOf(another), undefined, ({ data }) => window.write(data));
      await new Promise((resolve) => setTimeout(resolve, 20));
      await write(window, '');
      expect(shown(window).slice(-120)).toEqual(numbered(1, 120, (i) => `new ${i}`));
      expect(shown(window)).toContain('line 460');
      expect(shown(window).filter((line) => line === 'new 1')).toHaveLength(1);
    },
  );

  it('draws nothing in a terminal that was closed meanwhile', async () => {
    const { machine, window } = await both(log(1, 100));
    const writer = createTerminalWriter(window, true);
    const play = vi.fn();
    writer.paint(paintOf(machine), undefined, play);
    writer.dispose();
    await write(window, '');
    expect(play).not.toHaveBeenCalled();
  });

  it('replaces what it had when too much was printed to join', async () => {
    const { machine, window } = await both(log(1, 500));
    await write(machine, log(501, 6000));
    expect(await comeBack(window, machine)).toBe(false);
    expect(shown(window)).toEqual(numbered(3962, 6000));
  });

  it('only redraws a full-screen program', async () => {
    const { machine, window } = await both(`${log(1, 200)}\x1b[?1049hOLD`);
    expect(await comeBack(window, machine, '\x1b[?1049h\x1b[HNEW')).toBe(true);
    expect(window.buffer.active.type).toBe('alternate');
    expect(window.buffer.active.getLine(0)?.translateToString(true)).toBe('NEW');
    expect(shown(window)).toEqual(numbered(1, 200));
  });

  it('keeps the colour of a run that began in a line it already has', async () => {
    const { window } = await both(log(1, 100));
    const paint = `\x18\x1b[!p\x1b[H\x1b[2J${log(1, 60)}\x1b[31m${log(61, 63)}still red\x1b[0m\r\n${'\n'.repeat(40)}\x1b[H\x1b[2Jend`;
    await write(window, rejoin(window, paint).data);
    const row = rowsOf(window, 0, window.buffer.normal.baseY).indexOf('still red');
    expect(window.buffer.normal.getLine(row)?.getCell(0)?.getFgColor()).toBe(1);
  });

  it('leaves an empty terminal and other output as they are', async () => {
    const { machine } = await both(log(1, 100));
    const paint = paintOf(machine);
    expect(rejoin(terminal(), paint).data).toBe(paint);
    expect(rejoin(machine, 'plain').data).toBe('plain');
  });

  it('joins after what still waits to be drawn, and before what comes later', async () => {
    const { machine, window } = await both(log(1, 200));
    const writer = createTerminalWriter(window, true);
    writer.inOrder(() => window.write(log(201, 260)));
    await write(machine, log(201, 280));
    writer.paint(paintOf(machine), undefined, ({ data }) => window.write(data));
    await write(machine, log(281, 290));
    writer.inOrder(() => window.write(log(281, 290)));
    writer.paint(paintOf(machine), undefined, ({ data }) => window.write(data));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await write(window, '');
    expect(shown(window)).toEqual(numbered(1, 290));
  });

  it('leaves someone who scrolled up where they are reading', async () => {
    const { machine, window } = await both(log(1, 500));
    window.scrollLines(-300);
    const at = window.buffer.active.viewportY;
    await write(machine, log(501, 600));
    expect(await comeBack(window, machine)).toBe(true);
    expect(window.buffer.active.viewportY).toBe(at);
    expect(shown(window)).toEqual(numbered(1, 600));
  });

  it.each([20, 60])('joins at the height the machine has by now: %i rows', async (rows) => {
    const { machine, window } = await both(log(1, 300));
    machine.resize(120, rows);
    await write(machine, log(301, 303));
    const size = { cols: 120, rows };
    createTerminalWriter(window, true).paint(paintOf(machine), size, ({ data }) =>
      window.write(data),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await write(window, '');
    expect(shown(window)).toEqual(numbered(1, 303));
  });

  /** Counts what is read, as time says more about the computer than about this. */
  function counted(text: string, reads: { count: number }): ArrayLike<string> {
    return new Proxy([...text], {
      get(target, key, all) {
        if (typeof key === 'string' && key !== 'length') reads.count++;
        return Reflect.get(target, key, all);
      },
    });
  }
  it.each([
    ['one character over and over', () => '#'],
    ['the same start again and again', (i: number) => (i % 50 === 49 ? 'b' : 'a')],
    ['ordinary text', (i: number) => `line ${i % 97} word`[i % 12] ?? ' '],
  ])('looks at each character only a few times: %s', (_, letter) => {
    for (const length of [2_000, 8_000]) {
      const sent = Array.from({ length }, (_, i) => letter(i)).join('');
      // The same, but for its last character, so that each place looks right until its end.
      const text = `${sent.slice(0, -1)}!${sent.slice(0, length / 2)}`;
      const reads = { count: 0 };
      expect(overlap(counted(text, reads), counted(sent, reads))).toBe(length / 2);
      expect(reads.count).toBeLessThan(12 * length);
    }
  });

  it('reads each line of the history once, however long it is', async () => {
    for (const lines of [500, 2000]) {
      const { machine, window } = await both(log(1, lines, (i) => `line ${i} word`));
      const { normal } = window.buffer;
      const getLine = vi.spyOn(normal, 'getLine');
      rejoin({ rows: window.rows, resize() {}, write() {}, buffer: { normal } }, paintOf(machine));
      expect(getLine.mock.calls.length).toBeLessThanOrEqual(normal.baseY);
      getLine.mockRestore();
    }
  });
});
