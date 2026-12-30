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

  it.each([
    ['timeout', 'offline'],
    ['remote_off', 'offline'],
    ['no_access', 'failed'],
    ['limit', 'failed'],
  ] as const)('reads a search that failed with %s as %s', async (code, as) => {
    await show(ask('ab', [BENCH]));
    await wait(120);
    await asked[0]?.fail(new ChannelClosed(code));
    expect([found.offline, found.failed]).toEqual(as === 'offline' ? [[BENCH], []] : [[], [BENCH]]);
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

  it('asks for every part of the file names, which are ordered by score', async () => {
    await show({ ...ask('ab'), kind: 'files' });
    await wait(120);
    await asked[0]?.answer({ hits: [hit('weak')] });
    expect(requests().slice(1)).toEqual([[null, 'next']]);
  });

  it('gives a machine 10 s in all for answers that hold nothing, and then stops it', async () => {
    await show(ask('ab'));
    await wait(120);
    for (let part = 0; part < 9; part += 1) {
      await wait(1000);
      await asked.at(-1)?.answer({});
    }
    expect([found.settled, asked.length]).toEqual([false, 10]);
    await wait(1000);
    expect([found.settled, found.partial, found.complete]).toEqual([true, true, false]);
    expect(requests().at(-1)).toEqual([null, 'stop']);
    const after = asked.length;
    await asked.at(-2)?.answer({ hits: [hit('late')] });
    expect([texts(), asked.length]).toEqual([[], after]);
  });

  it('does not count the time a person reads against the machine', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({ hits: [hit('ab one')] });
    await wait(15_000);
    await act(async () => found.more());
    await asked[1]?.answer({ hits: [hit('ab two')], end: 'all' });
    expect([texts(), found.partial]).toEqual([['ab one', 'ab two'], false]);
  });

  it('cuts a machine that never answers after 10 s', async () => {
    await show(ask('ab'));
    await wait(120);
    await wait(9_999);
    expect(found.settled).toBe(false);
    await wait(1);
    expect([found.settled, found.partial]).toEqual([true, true]);
  });

  it('keeps at most 1,000 hits of one machine, and asks it no further', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({ hits: Array.from({ length: 999 }, (_, i) => hit(`ab ${i}`)) });
    await act(async () => found.more());
    await asked[1]?.answer({ hits: [hit('ab a'), hit('ab b')] });
    expect([found.hits.length, found.partial, found.settled]).toEqual([1000, true, true]);
    await act(async () => found.more());
    expect(requests().slice(2)).toEqual([[null, 'stop']]);
  });

  it('keeps the best 1,000 file names of a machine, also one that comes after that many', async () => {
    const file = (rel: string, score: number): FindHit => ({
      kind: 'files',
      session: 's1',
      root: '/w',
      path: `/w/${rel}`,
      rel,
      score,
    });
    await show({ ...ask('ab', [null, BENCH]), kind: 'files' });
    await wait(250);
    await asked[1]?.answer({ hits: [file('elsewhere', 0)], end: 'all' });
    await asked[0]?.answer({ hits: Array.from({ length: 1000 }, (_, i) => file(`weak ${i}`, 1)) });
    await asked[2]?.answer({ hits: [file('exact', 9)], end: 'all' });
    expect(texts()).toContain('exact');
    expect(texts()).toContain('elsewhere');
    expect([found.hits.length, found.partial, found.settled]).toEqual([1001, true, true]);
  });

  it('says of an answer that breaks the maximums that the machine could not search', async () => {
    await show(ask('ab', [BENCH]));
    await wait(120);
    await asked[0]?.fail(new ChannelClosed('invalid'));
    expect([found.failed, found.offline, found.complete]).toEqual([[BENCH], [], false]);
  });

  it('counts a place that could not be searched as incomplete', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({ end: 'all', skipped: 1 });
    expect([found.partial, found.complete]).toEqual([true, false]);
  });

  it('says that the rows before are old, and with which words they were found', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({ hits: [hit('ab')], end: 'all' });
    expect(found.stale).toBe(false);
    await show(ask('abc'));
    expect([found.stale, found.words.term]).toEqual([true, 'ab']);
  });

  it('drops everything when there is nothing to ask', async () => {
    await show(ask('ab'));
    await wait(120);
    await asked[0]?.answer({ hits: [hit('ab')], end: 'all' });
    await show(null);
    expect([texts(), found.waiting]).toEqual([[], false]);
  });
});
