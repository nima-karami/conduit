// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lacksLines } from '@conduit/workspace/second-screen';
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '../log';
import { catchBroken } from './terminal-net';

const later = () => new Promise((done) => setTimeout(done, 20));

function open(cols = 80, rows = 24) {
  const term = new Terminal({ cols, rows, scrollback: 10_000, allowProposedApi: true });
  const onBroken = vi.fn();
  catchBroken(term, onBroken);
  const write = (data: string) => new Promise<void>((done) => term.write(data, done));
  return { term, onBroken, write };
}

afterEach(() => vi.restoreAllMocks());

describe('catchBroken', () => {
  it('tells once of an error while drawing, without what was drawn, and draws no more', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { term, onBroken } = open();
    term.parser.registerCsiHandler({ final: 'y' }, () => {
      throw new TypeError('a private word');
    });
    term.write('before\x1b[1y after');
    term.write('more\x1b[1y');
    await later();
    term.write('even more');
    term.resize(60, 20);
    await later();
    expect(onBroken).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|before|more/);
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('before');
  });

  it('tells of an error in what follows a write', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { term, onBroken } = open();
    term.write('text', () => {
      throw new Error('callback');
    });
    await later();
    expect(onBroken).toHaveBeenCalledOnce();
  });

  it('tells of a screen that lacks lines before the next write can throw', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { term, onBroken, write } = open();
    await write('text');
    const inner = term as unknown as {
      _core: { buffers: { normal: { lines: { length: number } } } };
    };
    inner._core.buffers.normal.lines.length -= 3;
    term.resize(70, 24);
    expect(onBroken).toHaveBeenCalledOnce();
  });

  it('leaves an xterm that is built differently as it is, and says so once', () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const resize = vi.fn();
    for (let i = 0; i < 2; i++) {
      const term = { rows: 24, resize } as unknown as Terminal;
      catchBroken(term, () => {});
      term.resize(80, 24);
    }
    expect(resize).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledOnce();
  });
});

it('a full reset before the paint leaves no line of what came before it', async () => {
  const { term, write } = open(20, 4);
  const paint = '\x18\x1b[!p\x1b[H\x1b[2Jone\r\ntwo\r\n';
  await write(`${'stray\r\n'.repeat(12)}`);
  await write(`\x1bc${paint}`);
  const { active } = term.buffer;
  const lines = Array.from({ length: active.length }, (_, y) =>
    active.getLine(y)?.translateToString(true),
  );
  expect(lines).toEqual(['one', 'two', '', '']);
});

const SIZES = [
  [120, 50],
  [90, 18],
  [140, 44],
  [70, 12],
  [100, 30],
  [100, 55],
  [61, 21],
  [150, 38],
  [80, 24],
  [110, 48],
] as const;

type Recorded = { cols: number; rows: number; events: [number, string, string][] };
const recording = (name: string): string[] => {
  const file = join(__dirname, `../../../test/fixtures/typing-echo/${name}.json`);
  const { events }: Recorded = JSON.parse(readFileSync(file, 'utf8'));
  return events.flatMap(([, kind, data]) => (kind === 'out' ? [data] : []));
};
const scrolling = (rows: number) => `\x1b[1;${rows - 1}r\x1b[${rows - 1};1H\r\ntext\x1b[r`;

describe('ten sizes in a terminal that was higher before', () => {
  it.each([
    ['Claude Code', () => recording('claude-working')],
    ['Codex', () => recording('codex-working')],
    ['an editor', () => ['\x1b[?1049h', ...Array.from({ length: 200 }, () => scrolling(12))]],
    ['a pager', () => ['\x1b[?1049h', ...Array.from({ length: 200 }, (_, i) => `\r\nline ${i}`)]],
    ['a shell', () => Array.from({ length: 200 }, (_, i) => `${'x'.repeat((i * 37) % 400)}\r\n`)],
  ])('%s never has to be made anew', async (_name, output) => {
    const { term, onBroken, write } = open(100, 60);
    const parts = output();
    term.resize(100, 30);
    const step = Math.ceil(parts.length / (SIZES.length + 1));
    for (const [i, [cols, rows]] of SIZES.entries()) {
      await write(parts.slice(i * step, (i + 1) * step).join(''));
      term.resize(cols, rows);
      expect(lacksLines(term)).toBe(false);
      expect(term.buffer.alternate.baseY).toBe(0);
    }
    await write(parts.slice(SIZES.length * step).join(''));
    expect(onBroken).not.toHaveBeenCalled();
  });
});
