import {
  capCounts,
  createCountCap,
  refuseHugeRepeats,
  type TerminalSize,
} from '@conduit/workspace/terminal-counts';
import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';

const ESC = '\x1b';
const CSI = `${ESC}[`;
const FINALS = [...'bILMSTZ'];
const SIZE: TerminalSize = { cols: 9, rows: 4, scrollback: 6 };

const open = ({ cols, rows, scrollback }: TerminalSize) =>
  new Terminal({ cols, rows, scrollback, allowProposedApi: true });
const write = (term: Terminal, data: string) => new Promise<void>((done) => term.write(data, done));

/** Everything a reader of the terminal can see: each line with its cells, and the cursor. */
function state(term: Terminal) {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let y = 0; y < buffer.length; y += 1) {
    const line = buffer.getLine(y);
    let text = line?.isWrapped ? '+' : '|';
    for (let x = 0; x < term.cols; x += 1) {
      const cell = line?.getCell(x);
      const looks = cell && [
        cell.isBold(),
        cell.isDim(),
        cell.isItalic(),
        cell.isUnderline(),
        cell.isInverse(),
      ];
      text += `${cell?.getChars()},${cell?.getWidth()},${cell?.getFgColor()},${cell?.getBgColor()},${looks};`;
    }
    lines.push(text);
  }
  return { lines, x: buffer.cursorX, y: buffer.cursorY, base: buffer.baseY, type: buffer.type };
}

/** The same chunks, raw into one terminal and through the cap into another. */
async function both(chunks: string[], size: TerminalSize = SIZE) {
  const raw = open(size);
  const capped = open(size);
  const { cap } = createCountCap(size);
  for (const chunk of chunks) {
    await write(raw, chunk);
    const pieces = cap(chunk);
    for (const piece of pieces.slice(0, -1)) capped.write(piece);
    await write(capped, pieces.at(-1) ?? '');
  }
  return { raw: state(raw), capped: state(capped) };
}

function random(seed: number) {
  let s = seed;
  const next = (n: number) => {
    s = (Math.imul(s, 48271) >>> 0) % 0x7fffffff;
    return s % n;
  };
  return { next, pick: <T>(of: readonly T[]) => of[next(of.length)] as T };
}

type Random = ReturnType<typeof random>;

function counted({ next, pick }: Random): string {
  const count = pick([next(12), next(60), next(400), next(3000)]);
  const digits = pick(['', '000']) + count;
  const inside = pick(['', '', '\r', '\n', '\b', '\x07', '\x7f', '\ufeff']);
  const at = next(digits.length + 1);
  const params = digits.slice(0, at) + inside + digits.slice(at) + pick(['', '', ';7', ':3', ';']);
  return pick([CSI, CSI, CSI, '\x9b', `${ESC}\n[`]) + params + pick(FINALS);
}

function operation(r: Random): string {
  const { next, pick } = r;
  switch (next(9)) {
    case 0:
      return pick(['a', 'bc ', 'defghijkl', '\u4e00', '\u4e8c\u4e09', 'e\u0301', '\u{1f600}']);
    case 1:
      return pick(['\r\n', '\n', '\r', '\t', '\b', `${ESC}M`, `${ESC}D`, `${ESC}H`, `${CSI}3g`]);
    case 2:
      return `${CSI}${1 + next(6)};${1 + next(11)}${pick(['H', 'r'])}`;
    case 3:
      return (
        CSI +
        pick([
          '?6h',
          '?6l',
          '4h',
          '4l',
          '?7h',
          '?7h',
          '?7l',
          '?1049h',
          '?1049l',
          '2J',
          '31m',
          '1m',
          '4;7m',
          'm',
        ])
      );
    case 4:
      return pick([
        `${ESC}]0;t[9999b\x07`,
        `${ESC}P+q[9999L${ESC}\\`,
        `${ESC}_[9999S${ESC}\\`,
        `${CSI}?9999S`,
        `${CSI}>9999T`,
        `${CSI}9999$L`,
        `${CSI}9999 @`,
        `${ESC}(B[9999M`,
        `${CSI}99\u00e999L`,
        `${CSI}9999\x18M`,
      ]);
    case 5:
      return `${pick(['a', 'z', '\u4e00'])}${counted(r)}`;
    default:
      return counted(r);
  }
}

describe('terminal counts', () => {
  it('leaves the same screen, cursor and history for any stream, however it is cut', async () => {
    let reduced = 0;
    const run = async (seed: number) => {
      const r = random(seed);
      const size = { cols: 2 + r.next(10), rows: 1 + r.next(6), scrollback: r.pick([0, 0, 3, 40]) };
      const stream = Array.from({ length: 60 }, () => operation(r)).join('');
      const chunks: string[] = [];
      for (let at = 0; at < stream.length; ) {
        const length = 1 + r.next(r.pick([3, 20, 200]));
        chunks.push(stream.slice(at, at + length));
        at += length;
      }
      const { raw, capped } = await both(chunks, size);
      expect(capped, `seed ${seed}`).toEqual(raw);
      if (capCounts(stream, size).join('') !== stream) reduced += 1;
    };
    // xterm answers from a timer, so all at once takes no longer than one.
    await Promise.all(Array.from({ length: 250 }, (_, i) => run(i + 1)));
    expect(reduced).toBeGreaterThan(200);
  }, 60_000);

  it.each(FINALS)(
    'gives %s the same result at and around its bound',
    async (final) => {
      for (const size of [
        SIZE,
        { cols: 8, rows: 3, scrollback: 0 },
        { ...SIZE, cols: 11 },
        { ...SIZE, cols: 1 },
      ]) {
        for (const lead of ['', `${CSI}?7l`, `${CSI}4h`, `${CSI}2;3r`]) {
          // Small counts, then around the screen and the history, then around a repeat's bound.
          const counts = [0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 30, 60];
          for (let count = 81; count < 320; count += 3) counts.push(count);
          await Promise.all(
            counts.map(async (count) => {
              const { raw, capped } = await both(
                [`one\r\ntwo\r\n${lead}\u4e00${CSI}${count}`, `${final}end`],
                size,
              );
              expect(capped, `${count} ${lead.slice(1)}`).toEqual(raw);
            }),
          );
        }
      }
    },
    60_000,
  );

  it.each(FINALS)('keeps %s within what the terminal can use, in every form', (final) => {
    const forms = [
      `${CSI}2000000000${final}`,
      `\x9b2000000000${final}`,
      `${CSI}0002000000000${final}`,
      `${CSI}2000000000;1${final}`,
      `${CSI}2000000000:1${final}`,
      `${CSI}20000\n00000${final}`,
      `${CSI}99999999999999999999${final}`,
      `${CSI}20000\ufeff00000${final}`,
      `${CSI}20000\x7f00000${final}`,
      `${ESC}\r\x7f[2000000000${final}`,
    ];
    const { cols, rows, scrollback } = SIZE;
    const most = final === 'b' ? (2 * rows + scrollback + 4) * cols * 2 : Math.max(cols, rows);
    for (const form of forms) {
      for (let at = 0; at <= form.length; at += 1) {
        const { cap } = createCountCap(SIZE);
        const out = [form.slice(0, at), form.slice(at)].flatMap((c) => cap(c)).join('');
        // The count xterm acts on is the one of the last sequence.
        const sent = out.slice(out.lastIndexOf('['), -1).slice(1);
        expect(Number(sent)).toBeLessThanOrEqual(most);
      }
    }
  });

  it('holds nothing back', () => {
    const { cap } = createCountCap(SIZE);
    for (const chunk of ['a', ESC, '[', '12', '34', 'text', '\x9b', '5']) {
      expect(cap(chunk).join('')).toBe(chunk);
    }
  });

  it('cuts its output so that no piece holds many sequences', () => {
    const data = `${CSI}9L`.repeat(1000);
    const pieces = capCounts(data, SIZE);
    for (const piece of pieces) expect(piece.split(ESC).length).toBeLessThanOrEqual(70);
    expect(pieces.join('')).toBe(`${CSI}9${CSI}4L`.repeat(1000));
  });

  it('gives a long repeat a piece of its own', () => {
    const size = { cols: 200, rows: 50, scrollback: 0 };
    const pieces = capCounts(`x${CSI}5000b`.repeat(20), size);
    for (const piece of pieces) expect(piece.split('b').length).toBeLessThanOrEqual(2);
  });

  it('keeps what the second screen hides after a size that no output came at', async () => {
    const screen = `${CSI}?1049hq\r\na${CSI}95b`;
    const after = async (steps: (string | number)[], capped: boolean) => {
      const start = { cols: 5, rows: 3, scrollback: 0 };
      const term = open(start);
      const counts = createCountCap(start);
      for (const step of steps) {
        if (typeof step === 'number') {
          term.resize(5, step);
          counts.resize({ cols: 5, rows: step });
          continue;
        }
        for (const piece of capped ? counts.cap(step) : [step]) await write(term, piece);
      }
      return state(term);
    };
    for (const steps of [
      [8, 1, screen, 8],
      ['z', 1, 8, 1, screen, 8],
      [1, screen, 3],
    ])
      expect(await after(steps, true)).toEqual(await after(steps, false));
  });

  it('cuts long text without a sequence', () => {
    const data = 'line\n'.repeat(5000);
    const pieces = capCounts(data, SIZE);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(4096);
    expect(pieces.join('')).toBe(data);
  });

  it('leaves out only a large repeat of an over-long cell', async () => {
    const long = (marks: number) => `e${'\u0301'.repeat(marks)}`;
    const after = async (data: string, refuse = true) => {
      const term = open({ ...SIZE, cols: 90 });
      if (refuse) refuseHugeRepeats(term);
      await write(term, data);
      return state(term);
    };
    const kept = [
      `${long(2)}${CSI}60b`,
      `${long(7)}${CSI}60b`,
      `${long(8)}${CSI}3b`,
      `${long(8)}a${CSI}60b`,
      `x${long(8)}\ra${CSI}60b`,
      `${long(900)}${CSI}b`,
    ];
    for (const data of kept) expect(await after(data)).toEqual(await after(data, false));
    const refused = [
      `${long(5000)}${CSI}b`,
      `${long(100)}${CSI}60b`,
      `${long(100)}a\u4e00\b\b${CSI}60b`,
    ];
    for (const data of refused)
      expect(await after(data)).toEqual(await after(data.slice(0, data.lastIndexOf(ESC))));
  });
});
