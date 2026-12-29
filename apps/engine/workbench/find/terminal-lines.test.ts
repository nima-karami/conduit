import { FIND_LIMITS } from '@conduit/workspace/contracts/find';
import { expect, it } from 'vitest';
import { matchLines, terminalLines } from './terminal-lines';

const geometry = { cols: 10, rows: 4 };

it('joins a wrapped line and drops the blank rows below', async () => {
  const lines = await terminalLines([{ data: 'abcdefghij klmnop\r\nnext\r\n\r\n', geometry }]);
  expect(lines).toEqual(['abcdefghij klmnop', 'next']);
});

it('replays each segment at its own size', async () => {
  // The second paints at column 15, which a terminal of 10 columns would not have.
  const lines = await terminalLines([
    { data: 'one\r\n', geometry },
    { data: '\x1b[2;15Hfar', geometry: { cols: 20, rows: 4 } },
  ]);
  expect(lines).toEqual(['one', '              far']);
});

it('keeps the history below a full-screen program, then the screen as it is now', async () => {
  const lines = await terminalLines([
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
  const lines = await terminalLines([{ data: 'abcdefghi漢 end', geometry }]);
  expect(lines).toEqual(['abcdefghi漢 end']);
});

it('counts long lines that show the same as equal', () => {
  const lines = ['a', 'b'].map((end) => `needle${'x'.repeat(FIND_LIMITS.text)}${end}`);
  expect(matchLines(lines, 'needle').matches.map((match) => match.sameBelow)).toEqual([0, 1]);
});
