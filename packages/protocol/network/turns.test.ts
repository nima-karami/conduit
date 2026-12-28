import { expect, it } from 'vitest';
import type { ChannelFrame } from './channel';
import { createTurns } from './turns';

const data = (ch: number, seq: number): ChannelFrame => ({
  t: 'data',
  ch,
  seq,
  more: false,
  body: '',
});
const name = (frame: ChannelFrame | undefined) =>
  frame && `${frame.t} ${frame.ch}${'seq' in frame ? `.${frame.seq}` : ''}`;

function setup() {
  const turns = createTurns();
  const all = () => {
    const names: (string | undefined)[] = [];
    while (turns.size) names.push(name(turns.next()));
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
  expect(turns.next()).toBeUndefined();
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
    const { ch } = turns.next() ?? { ch: 0 };
    if (channels.includes(ch)) left.set(ch, sent);
    expect(sent).toBeLessThanOrEqual(36 * 4);
  }
});

it('lets a quiet terminal pass a loud one', () => {
  const { turns } = setup();
  for (let seq = 1; seq <= 50; seq++) turns.add(data(1, seq), { kind: 'terminal' });
  turns.next();
  turns.add(data(3, 1), { kind: 'terminal' });
  expect([name(turns.next()), name(turns.next())]).toContain('data 3.1');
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
  expect(names.slice(0, 3)).toEqual(['open 1', 'open 3', 'open 5']);
  expect(names.slice(3).sort()).toEqual(['close 5', 'data 1.1', 'data 3.1', 'data 9.1']);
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
  expect(name(turns.next())).toBe('data 1.1');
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
