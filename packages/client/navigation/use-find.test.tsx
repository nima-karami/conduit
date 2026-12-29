// @vitest-environment jsdom
import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { FindHit, FindReply, FindRequest } from '@conduit/workspace/contracts/find';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FindAsk, type Found, useFind } from './use-find';

const BENCH = '11111111-1111-4111-8111-111111111111';

interface Asked {
  machine: string | null;
  request: FindRequest;
  answer: (reply: Partial<FindReply>) => Promise<void>;
  fail: (error?: Error) => Promise<void>;
}

let asked: Asked[] = [];
let found: Found;
let root: Root;

const find = (machine: string | null, request: FindRequest) =>
  new Promise<FindReply>((resolve, reject) => {
    asked.push({
      machine,
      request,
      answer: (reply) => act(async () => resolve({ hits: [], skipped: 0, ...reply })),
      fail: (error = new Error('unreachable')) => act(async () => reject(error)),
    });
  });

const hit = (text: string): FindHit => ({
  kind: 'terminal',
  session: 's1',
  sameBelow: 0,
  text,
  at: [0, 2],
});

function Probe({ ask }: { ask: FindAsk | null }) {
  found = useFind(ask, find);
  return null;
}

const ask = (term: string, machines: (string | null)[] = [null]): FindAsk => ({
  kind: 'terminal',
  term,
  targets: machines.map((machine) => ({ machine })),
});
const show = (value: FindAsk | null) => act(async () => root.render(<Probe ask={value} />));
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const requests = () => asked.map(({ machine, request }) => [machine, request.do]);
const texts = () => found.hits.map((h) => (h.kind === 'files' ? h.rel : h.text));

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('useFind', () => {
  it('starts one search on each machine for ten quick keystrokes', async () => {
    for (let length = 2; length <= 11; length += 1) {
      await show(ask('connection refused'.slice(0, length), [null, BENCH]));
      await wait(40);
    }
    expect(asked).toEqual([]);
    await wait(250);
    expect(requests()).toEqual([
      [null, 'start'],
      [BENCH, 'start'],
    ]);
    const ids = asked.map(({ request }) => request.id);
    expect(new Set(ids).size).toBe(1);
    expect(asked[0]?.request).toMatchObject({ query: { kind: 'terminal', term: 'connection ' } });
  });

  it('waits less for one machine than for every machine', async () => {
    await show(ask('ab'));
    await wait(119);
    expect(asked).toEqual([]);
    await wait(1);
    expect(asked).toHaveLength(1);
    await show(ask('cd', [null, BENCH]));
    await wait(249);
    expect(asked.filter(({ request }) => request.do === 'start')).toHaveLength(1);
    await wait(1);
    expect(asked.filter(({ request }) => request.do === 'start')).toHaveLength(3);
  });

  it('stops every machine still searching when the bar closes, and no other', async () => {
    await show(ask('ab', [null, BENCH]));
    await wait(250);
    await asked[0]?.answer({ hits: [hit('ab')], end: 'all' });
    await act(async () => root.render(null));
    expect(requests().slice(2)).toEqual([[BENCH, 'stop']]);
    expect(asked[2]?.request.id).toBe(asked[1]?.request.id);
  });

  it('never shows the answer of an earlier question', async () => {
    await show(ask('ab'));
    await wait(120);
    await show(ask('abc'));
    await wait(120);
    await asked[0]?.answer({ hits: [hit('ab late')], end: 'all' });
    expect(texts()).toEqual([]);
    await asked.at(-1)?.answer({ hits: [hit('abc')], end: 'all' });
    expect(texts()).toEqual(['abc']);
  });

  it('keeps the rows before for 150 ms, then waits', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({ hits: [hit('ab')], end: 'all' });
    await show(ask('abc'));
    await wait(149);
    expect([texts(), found.waiting]).toEqual([['ab'], false]);
    await wait(1);
    expect([texts(), found.waiting]).toEqual([[], true]);
  });

  it('merges parts as they come, asking for the next only when more is wanted', async () => {
    await show(ask('ab', [null, BENCH]));
    await wait(250);
    await asked[0]?.answer({ hits: [hit('one')] });
    await asked[1]?.answer({ hits: [hit('two')] });
    expect(texts()).toEqual(['one', 'two']);
    expect(found.hits.map((h) => h.session)).toEqual(['s1', qualify(BENCH, 's1')]);
    expect([asked.length, found.settled]).toEqual([2, false]);
    await act(async () => {
      found.more();
      found.more();
    });
    expect(requests().slice(2)).toEqual([
      [null, 'next'],
      [BENCH, 'next'],
    ]);
    await asked[2]?.answer({ hits: [hit('three')], end: 'limit' });
    await asked[3]?.answer({ end: 'all' });
    expect(texts()).toEqual(['one', 'two', 'three']);
    expect([found.settled, found.partial]).toEqual([true, true]);
  });

  it('asks on by itself while there is nothing to show', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({});
    expect(requests()).toEqual([
      [null, 'start'],
      [null, 'next'],
    ]);
    // No earlier rows can stand in, so it waits at once; the look has its own delay.
    expect(found.waiting).toBe(true);
  });

  it('names a machine that can not be reached, and one that is too old to ask', async () => {
    const OLD = '22222222-2222-4222-8222-222222222222';
    await show(ask('ab', [null, BENCH, OLD]));
    await wait(250);
    await asked[1]?.fail(new ChannelClosed('machine_offline'));
    await asked[2]?.fail(new ChannelClosed('machine_needs_update'));
    await asked[0]?.answer({ end: 'all' });
    expect([found.offline, found.old, found.settled]).toEqual([[BENCH], [OLD], true]);
  });

  it('keeps the old rows and says so for an expression that is not valid', async () => {
    await show({ ...ask('ab'), regex: true });
    await wait(120);
    await asked[0]?.answer({ hits: [hit('ab')], end: 'all' });
    await show({ ...ask('ab('), regex: true });
    await wait(120);
    await asked.at(-1)?.answer({ end: 'invalid' });
    expect([texts(), found.invalid, found.waiting]).toEqual([['ab'], true, false]);
  });

  it('drops everything when there is nothing to ask', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({ hits: [hit('ab')], end: 'all' });
    await show(null);
    expect([texts(), found.waiting]).toEqual([[], false]);
  });
});
