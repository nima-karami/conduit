import { FIND_LIMITS, terminalRowLines } from '@conduit/workspace/contracts/find';
import { Terminal } from '@xterm/headless';
import { expect, it } from 'vitest';
import { matchLines, terminalLines } from './terminal-lines';
import { createLinesHandler, type FromLinesWorker } from './terminal-lines-worker';

const geometry = { cols: 10, rows: 4 };
const linesOf = async (ring: Parameters<typeof terminalLines>[0]) =>
  (await terminalLines(ring)).lines;

it('joins a wrapped line and drops the blank rows below', async () => {
  const lines = await linesOf([{ data: 'abcdefghij klmnop\r\nnext\r\n\r\n', geometry }]);
  expect(lines).toEqual(['abcdefghij klmnop', 'next']);
});

it('replays each segment at its own size', async () => {
  // The second paints at column 15, which a terminal of 10 columns would not have.
  const lines = await linesOf([
    { data: 'one\r\n', geometry },
    { data: '\x1b[2;15Hfar', geometry: { cols: 20, rows: 4 } },
  ]);
  expect(lines).toEqual(['one', '              far']);
});

it('cuts a count by the size that the terminal has after a resize', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => `r${i + 1}`).join('\r\n');
  const lines = await linesOf([
    { data: '', geometry: { cols: 80, rows: 4 } },
    { data: `${rows}\x1b[H\x1b[8M`, geometry: { cols: 80, rows: 10 } },
  ]);
  expect(lines).toEqual(['r9', 'r10']);
});

it('keeps the lines of the terminals searched last, up to a total', async () => {
  const replies: FromLinesWorker[] = [];
  const handle = createLinesHandler((message) => {
    if (!('begun' in message)) replies.push(message);
  }, 25);
  let id = 0;
  const search = async (session: string, data?: string) => {
    const ring = data === undefined ? {} : { ring: [{ data, geometry }] };
    await handle({ type: 'search', id: ++id, session, ...ring, term: 'x' });
    const last = replies.at(-1);
    return last && 'matches' in last ? last.matches.length : last;
  };
  expect(await search('a', 'x23456789')).toBe(1);
  expect(await search('b', 'x23456789')).toBe(1);
  expect(await search('a')).toBe(1);
  expect(await search('c', 'x23456789')).toBe(1);
  expect(await search('a')).toBe(1);
  expect(await search('b')).toEqual({ id, missing: true });
  // Too long to keep, and searched all the same.
  expect(await search('d', 'x2345678\r\n'.repeat(4))).toBe(4);
  expect(await search('d')).toEqual({ id, missing: true });
});

it('keeps the history below a full-screen program, then the screen as it is now', async () => {
  const lines = await linesOf([
    { data: 'before\r\n\x1b[?1049h\x1b[Hfirst\x1b[2J\x1b[Hsecond', geometry },
  ]);
  expect(lines).toEqual(['before', 'second']);
});

it('matches the newest first, with how many of the same line are below', () => {
  const lines = ['A needle', 'other', 'A needle', 'needle'];
  expect(matchLines(lines, 'Needle').matches).toEqual([
    { text: 'needle', at: [0, 6], sameBelow: 0 },
    { text: 'A needle', at: [2, 8], sameBelow: 0 },
    { text: 'A needle', at: [2, 8], sameBelow: 1 },
  ]);
  expect(matchLines(lines, 'Needle', true).matches).toEqual([]);
});

it('stops at 200 and says that there is more, and cuts a long line around its match', () => {
  const many = matchLines(Array(FIND_LIMITS.place + 1).fill('x'), 'x');
  expect(many.matches).toHaveLength(FIND_LIMITS.place);
  expect(many.more).toBe(true);
  const [long] = matchLines([`${'a'.repeat(1000)}needle${'b'.repeat(1000)}`], 'needle').matches;
  expect(long.text).toHaveLength(FIND_LIMITS.text);
  expect(long.text.slice(...long.at)).toBe('needle');
});

it('leaves out the cell that a wide character left empty at the end of a row', async () => {
  const lines = await linesOf([{ data: 'abcdefghi漢 end', geometry }]);
  expect(lines).toEqual(['abcdefghi漢 end']);
});

it('counts long lines that show the same as equal', () => {
  const lines = ['a', 'b'].map((end) => `needle${'x'.repeat(FIND_LIMITS.text)}${end}`);
  expect(matchLines(lines, 'needle').matches.map((match) => match.sameBelow)).toEqual([0, 1]);
});

it('keeps fewer rows the wider the terminal was at its widest', async () => {
  const fed = (cols: number) =>
    linesOf([
      {
        data: Array.from({ length: 4100 }, (_, i) => `line ${i}`).join('\r\n'),
        geometry: { cols: 80, rows: 24 },
      },
      { data: '', geometry: { cols, rows: 24 } },
    ]);
  // Four million cells: 4000 rows of 1000 columns above the screen.
  expect(await fed(1000)).toHaveLength(4024);
  expect(await fed(400)).toHaveLength(4100);
});

it('finds a long term far along a very long line, soon', () => {
  const term = 'n'.repeat(1000);
  const start = performance.now();
  const found = matchLines([`${'x'.repeat(100_000)}${term}`], term);
  expect(performance.now() - start).toBeLessThan(WITHIN_MS);
  expect(found).toMatchObject({ matches: [{ sameBelow: 0 }], more: false });
});

it.each([
  ['rows fell out of the top', 1100, true],
  ['all of them are kept', 900, false],
])('says whether there is more to a terminal than was searched: %s', async (_, count, more) => {
  const data = Array.from({ length: count }, (_, i) => `line ${i}`).join('\r\n');
  const replies: FromLinesWorker[] = [];
  const handle = createLinesHandler((message) => {
    if (!('begun' in message)) replies.push(message);
  });
  // Four million cells: 1000 rows of 4000 columns above the screen.
  const ring = [{ data, geometry: { cols: 4000, rows: 24 } }];
  await handle({ type: 'search', id: 1, session: 'a', ring, term: 'nowhere' });
  // The lines are kept, and so is what they lack.
  await handle({ type: 'search', id: 2, session: 'a', term: 'nowhere' });
  expect(replies).toEqual([
    { id: 1, matches: [], more },
    { id: 2, matches: [], more },
  ]);
});

it('forgets the rows that fell out before the pane was emptied', async () => {
  const data = Array.from({ length: 1100 }, (_, i) => `line ${i}`).join('\r\n');
  const ring = [
    { data, geometry: { cols: 4000, rows: 24 } },
    { data: '\r\nafter', clear: true as const },
  ];
  expect((await terminalLines(ring)).lost).toBe(false);
});

/** The sequences that xterm does a step for with every one of their count. */
const COUNTED = [...'bLMSTIZ'];
const screen = { cols: 80, rows: 24 };
/** With their counts as they are, these take 12 s and more, also on an idle computer. */
const WITHIN_MS = 6000;

it.each(COUNTED)(
  'takes no longer for a larger count than the screen can use: %s',
  async (final) => {
    const start = performance.now();
    // A repeat fills the whole history with its character, as xterm does, so each is much more work.
    const times = final === 'b' ? 2 : 20;
    await terminalLines([{ data: `abc\x1b[100000000${final}`.repeat(times), geometry: screen }]);
    expect(performance.now() - start).toBeLessThan(WITHIN_MS);
  },
);

it.each(COUNTED)('shows what xterm shows for a count of four digits: %s', async (final) => {
  // Within the screen for a repeat, past it for the rest.
  const count = final === 'b' ? 1900 : 2000;
  const data = `one\r\ntwo\r\nthree\x1b[2;2H\x1b[${count}${final}end`;
  const terminal = new Terminal({ ...screen, allowProposedApi: true });
  await new Promise<void>((done) => terminal.write(data, done));
  const shown = terminalRowLines(terminal.buffer.active).map((line) => line.text);
  while (shown.length && !shown[shown.length - 1]) shown.pop();
  expect(await linesOf([{ data, geometry: screen }])).toEqual(shown);
});

it('shows a repeat longer than the screen as long as xterm makes it', async () => {
  const [line] = await linesOf([{ data: 'x\x1b[5000bend', geometry: screen }]);
  expect(line).toBe(`${'x'.repeat(5001)}end`);
});

it.each([
  ['with a second parameter', [{ data: 'x\x1b[100000000;1b', geometry: screen }]],
  [
    'cut in two by a resize',
    [
      { data: 'x\x1b[10000', geometry: screen },
      { data: '0000b', geometry: { cols: 90, rows: 24 } },
    ],
  ],
])(
  'takes no longer for a large count %s',
  async (_, ring) => {
    const start = performance.now();
    await terminalLines(ring);
    expect(performance.now() - start).toBeLessThan(WITHIN_MS);
  },
  60_000,
);

it('takes no longer for many counts of three digits than the screen can use', async () => {
  const start = performance.now();
  await terminalLines([{ data: 'x\x1b[999L'.repeat(8000), geometry: screen }]);
  expect(performance.now() - start).toBeLessThan(4000);
}, 200_000);

it('replays the sizes of a terminal that an editor ran in without losing its rows', async () => {
  const at = (cols: number, rows: number, data: string) => ({ data, geometry: { cols, rows } });
  const long = (length: number) => `${'x'.repeat(length)}\r\n`;
  const lines = await linesOf([
    at(29, 10, 'before\r\n'),
    at(5, 6, `\x1b[?1049h${long(40)}\x1b[2;5r`),
    at(17, 10, long(100)),
    at(5, 11, `${long(55)}\x1b[r\x1b[11;1Hlast`),
  ]);
  expect(lines.join('')).toContain('before');
  expect(lines.at(-1)).toBe('last');
});
