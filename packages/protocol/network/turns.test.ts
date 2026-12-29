import { describe, expect, it } from 'vitest';
import type { ChannelFrame } from './channel';
import { createTurns, type Turn } from './turns';

const data = (ch: number, seq: number, body = ''): ChannelFrame => ({
  t: 'data',
  ch,
  seq,
  more: false,
  body,
});
const MUCH = 'x'.repeat(60_000);
const nameOf = (frame: ChannelFrame) =>
  `${frame.t} ${frame.ch}${'seq' in frame ? `.${frame.seq}` : ''}`;
const name = (turn: Turn | undefined) => turn && nameOf(turn.frame);

function setup() {
  const turns = createTurns();
  const all = () => {
    const names: (string | undefined)[] = [];
    while (turns.size) names.push(name(turns.next(false)));
    return names;
  };
  const window = (ch: number, count: number, first = 0) => {
    for (let seq = 1; seq <= count; seq++)
      turns.add(data(ch, seq), { kind: 'rpc', first: seq === first });
  };
  return { turns, all, window };
}

it('sends confirmations, then terminals, then a clicked file, then the others in turn', () => {
  const { turns, all, window } = setup();
  window(1, 3);
  window(3, 2);
  window(5, 2, 2);
  turns.add(data(7, 1), { kind: 'terminal' });
  turns.add({ t: 'ack', ch: 1, seq: 9 }, { kind: 'rpc' });
  expect(all()).toEqual([
    'ack 1.9',
    'data 7.1',
    'data 5.1',
    'data 5.2',
    'data 1.1',
    'data 3.1',
    'data 1.2',
    'data 3.2',
    'data 1.3',
  ]);
  expect(turns.next(false)).toBeUndefined();
});

it('keeps the order within a channel from its opening to its close', () => {
  const { turns, all } = setup();
  turns.add({ t: 'open', ch: 1, kind: 'rpc', name: 'a', protocol: 1 }, { kind: 'rpc' });
  turns.add(data(1, 1), { kind: 'rpc' });
  turns.add(data(1, 2), { kind: 'rpc', first: true });
  turns.add({ t: 'close', ch: 1, error: null }, { kind: 'rpc' });
  expect(all()).toEqual(['open 1', 'data 1.1', 'data 1.2', 'close 1']);
});

it('lets every channel send within its bound, whatever terminals and clicks do', () => {
  const { turns } = setup();
  let seq = 0;
  const channels = [1, 3, 5];
  for (const ch of channels) turns.add(data(ch, 1), { kind: 'rpc' });
  const left = new Map<number, number>();
  for (let sent = 1; left.size < channels.length; sent++) {
    // Two terminals print without end, and one window gets click after click.
    for (const ch of [101, 103]) turns.add(data(ch, ++seq), { kind: 'terminal' });
    turns.add(data(201, ++seq), { kind: 'rpc', first: true });
    const ch = turns.next(false)?.frame.ch ?? 0;
    if (channels.includes(ch)) left.set(ch, sent);
    expect(sent).toBeLessThanOrEqual(36 * 4);
  }
});

describe('while confirmations, new channels, terminals and clicks never stop', () => {
  /** Tells after how many frames each of these has left. */
  function framesUntil(wanted: ChannelFrame[], kind: 'terminal' | 'rpc', loud = 4, first = false) {
    const { turns } = setup();
    let seq = 0;
    let opened = 1001;
    const more = () => {
      for (let i = 0; i < loud; i++) {
        turns.add({ t: 'ack', ch: 101 + i, seq: ++seq }, { kind: 'terminal' });
        turns.add(data(101 + i, ++seq), { kind: 'terminal' });
        turns.add(data(301 + i, ++seq, MUCH), { kind: 'terminal' });
      }
      opened += 2;
      turns.add({ t: 'open', ch: opened, kind: 'rpc', name: 'x', protocol: 1 }, { kind: 'rpc' });
      turns.add(data(201, ++seq), { kind: 'rpc', first: true });
    };
    for (let i = 0; i < 20; i++) more();
    for (const frame of wanted) turns.add(frame, { kind, first });
    const names: (string | undefined)[] = wanted.map(nameOf);
    const left: number[] = [];
    for (let sent = 1; left.length < wanted.length && sent <= 1000; sent++) {
      const at = names.indexOf(name(turns.next(false)));
      if (at >= 0) left[at] = sent;
      more();
    }
    return left;
  }

  it('sends a key within 3 frames for each terminal', () => {
    const [key] = framesUntil([data(1, 1)], 'terminal');
    expect(key).toBeLessThanOrEqual(3 * 5);
  });
  it('sends what a terminal prints within 11 frames for each that prints much', () => {
    const [printed] = framesUntil([data(1, 1, MUCH)], 'terminal');
    expect(printed).toBeLessThanOrEqual(11 * 5);
  });
  it('sends a file that was clicked within 12 frames for each channel', () => {
    const [file] = framesUntil([data(1, 1)], 'rpc', 4, true);
    expect(file).toBeLessThanOrEqual(12 * 2);
  });
  it('sends a file within 36 frames for each channel', () => {
    const [file] = framesUntil([data(1, 1)], 'rpc');
    expect(file).toBeLessThanOrEqual(36 * 2);
  });
  it('opens a channel, and only then sends what it says', () => {
    const open = { t: 'open', ch: 1, kind: 'terminal', name: 'x', protocol: 1 } as const;
    const [opened, said] = framesUntil([open, data(1, 1)], 'terminal');
    expect(opened).toBeLessThanOrEqual(5);
    expect(said).toBeGreaterThan(opened);
    expect(said).toBeLessThanOrEqual(opened + 3 * 5);
  });
  it('confirms within 5 frames for each confirmation that waits', () => {
    const { turns } = setup();
    for (let i = 0; i < 10; i++) turns.add({ t: 'ack', ch: 1 + i, seq: 1 }, { kind: 'terminal' });
    let sent = 0;
    for (let left = 0, seq = 0; left < 10; sent++) {
      expect(sent).toBeLessThan(5 * 10);
      turns.add(data(101, ++seq), { kind: 'terminal' });
      turns.add(data(201, seq), { kind: 'rpc', first: true });
      const open = { t: 'open', ch: 1001 + 2 * seq, kind: 'rpc', name: 'x', protocol: 1 } as const;
      turns.add(open, { kind: 'rpc' });
      if (turns.next(false)?.frame.t === 'ack') left++;
    }
  });
});

it.each([
  ['a file', 'rpc', ''],
  ['what a terminal prints', 'terminal', MUCH],
] as const)('lets %s wait for a place that is not kept for what is small', (_, kind, body) => {
  const { turns } = setup();
  turns.add(data(1, 1, body), { kind });
  expect(turns.urgent).toBe(false);
  expect(turns.next(true)).toBeUndefined();
  turns.add(data(3, 1), { kind: 'terminal' });
  expect(turns.urgent).toBe(true);
  expect(turns.next(true)).toMatchObject({ frame: { ch: 3 }, large: false });
  expect(turns.next(true)).toBeUndefined();
  expect(turns.size).toBe(1);
  expect(turns.next(false)).toMatchObject({ frame: { ch: 1 }, large: true });
});

it.each([
  [60_000, 2],
  [16_000, 5],
  [3000, 8],
])(
  'lets terminals print about as much as a file sends: %i characters, %i in a row',
  (length, row) => {
    const { turns } = setup();
    let printed = 0;
    for (let seq = 1; seq <= 90; seq++) {
      turns.add(data(1, seq), { kind: 'rpc' });
      turns.add(data(3, seq, 'x'.repeat(length)), { kind: 'terminal' });
      if (turns.next(false)?.frame.ch === 3) printed++;
    }
    expect(printed / (90 - printed)).toBeCloseTo(row, 0);
  },
);

it('does not count places kept for what is small, so a key still goes before the next file', () => {
  const { turns } = setup();
  turns.add(data(1, 1), { kind: 'rpc', first: true });
  for (let seq = 1; seq <= 40; seq++) {
    turns.add({ t: 'ack', ch: 101, seq }, { kind: 'terminal' });
    turns.add(data(101, seq), { kind: 'terminal' });
    expect(name(turns.next(true))).toContain(' 101');
  }
  const names = Array.from({ length: 9 }, () => name(turns.next(false)));
  expect(names.indexOf('data 1.1')).toBe(8);
});

it('confirms with one frame all that a channel took meanwhile', () => {
  const { turns, all } = setup();
  for (const [ch, seq] of [
    [1, 1],
    [3, 1],
    [1, 2],
    [1, 5],
  ])
    turns.add({ t: 'ack', ch, seq }, { kind: 'terminal' });
  expect(turns.size).toBe(2);
  expect(all()).toEqual(['ack 1.5', 'ack 3.1']);
  expect(turns.size).toBe(0);
});

it('confirms what a channel took before it says that the channel is closed', () => {
  const { turns, all } = setup();
  for (let ch = 11; ch <= 19; ch++) turns.add({ t: 'ack', ch, seq: 1 }, { kind: 'terminal' });
  turns.add({ t: 'ack', ch: 1, seq: 1 }, { kind: 'terminal' });
  turns.add({ t: 'close', ch: 1, error: null }, { kind: 'terminal' });
  const names = all();
  expect(names).toHaveLength(11);
  expect(names.indexOf('ack 1.1')).toBeLessThan(names.indexOf('close 1'));
});

it('lets a quiet terminal pass a loud one', () => {
  const { turns } = setup();
  for (let seq = 1; seq <= 50; seq++) turns.add(data(1, seq), { kind: 'terminal' });
  turns.next(false);
  turns.add(data(3, 1), { kind: 'terminal' });
  expect([name(turns.next(false)), name(turns.next(false))]).toContain('data 3.1');
});

it('opens channels in the order of their numbers, whatever else waits', () => {
  const { turns, all } = setup();
  const open = (ch: number, kind: 'rpc' | 'terminal') =>
    turns.add({ t: 'open', ch, kind, name: 'x', protocol: 1 }, { kind });
  turns.add(data(9, 1), { kind: 'terminal' });
  open(1, 'rpc');
  turns.add(data(1, 1), { kind: 'rpc' });
  open(3, 'terminal');
  turns.add(data(3, 1), { kind: 'terminal' });
  open(5, 'rpc');
  turns.add({ t: 'close', ch: 5, error: 'no_access' }, { kind: 'rpc' });
  const names = all();
  // The other side ignores an `open` with a lower number than one it has seen.
  expect(names.filter((one) => one?.startsWith('open'))).toEqual(['open 1', 'open 3', 'open 5']);
  for (const [open, said] of [
    ['open 1', 'data 1.1'],
    ['open 3', 'data 3.1'],
    ['open 5', 'close 5'],
  ])
    expect(names.indexOf(open)).toBeLessThan(names.indexOf(said));
  expect(names).toHaveLength(7);
});

it('sends nothing that waits on a channel whose access ended, and all of one just closed', () => {
  const { turns, all, window } = setup();
  window(1, 5, 2);
  window(3, 2);
  turns.add({ t: 'close', ch: 1, error: 'no_access' }, { kind: 'rpc' });
  turns.add({ t: 'close', ch: 3, error: null }, { kind: 'rpc' });
  expect(all()).toEqual(['close 1', 'data 3.1', 'data 3.2', 'close 3']);
  expect(turns.size).toBe(0);
});

it('takes only the first close of a channel, and lets what waits before it go', () => {
  const { turns, all, window } = setup();
  window(1, 2);
  turns.add({ t: 'close', ch: 1, error: null }, { kind: 'terminal' });
  // The answer to what the other side sent before it knew.
  turns.add({ t: 'close', ch: 1, error: 'machine_offline' }, { kind: 'rpc' });
  turns.add({ t: 'close', ch: 1, error: 'no_access' }, { kind: 'rpc' });
  expect(turns.size).toBe(3);
  expect(all()).toEqual(['data 1.1', 'data 1.2', 'close 1']);
});

it('asks when each frame leaves whether what waits before a close may still go', () => {
  const { turns, all, window } = setup();
  let may = true;
  window(1, 4);
  turns.add({ t: 'close', ch: 1, error: null }, { kind: 'rpc', mayGo: () => may });
  expect(name(turns.next(false))).toBe('data 1.1');
  may = false;
  expect(all()).toEqual(['close 1']);
  expect(turns.size).toBe(0);
});

it('drops what waits on a channel the other side closed, and nothing else', () => {
  const { turns, all, window } = setup();
  window(1, 5, 2);
  window(3, 2);
  turns.drop(1);
  turns.drop(9);
  expect(turns.size).toBe(2);
  expect(all()).toEqual(['data 3.1', 'data 3.2']);
});
