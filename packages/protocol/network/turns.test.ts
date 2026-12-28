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
