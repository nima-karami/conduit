import { setTimeout as wait } from 'node:timers/promises';
import { withTrace } from '@conduit/node-support/trace';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { createLoadTimes, timedReach } from './load-times';
import { localReach, type Reach } from './reach';

const slow = (ms: number, over: Partial<Reach> = {}): Reach =>
  timedReach({ ...localReach(() => []), opens: () => wait(ms, true), ...over });
const content: HostToWebview = {
  type: 'fileContent',
  doc: {
    path: '/marker/a.md',
    content: 'x',
    language: 'markdown',
    truncated: false,
    binary: false,
  },
};
function setup() {
  const log = { info: vi.fn(), warn: vi.fn() };
  return { log, loads: createLoadTimes(log) };
}
afterEach(() => void vi.restoreAllMocks());
const timesOf = (message: HostToWebview) => ('times' in message ? message.times : undefined);
const trace = 'c3'.repeat(16);

it('keeps the checks and the read apart', async () => {
  const { loads } = setup();
  const reach = slow(60);
  const times = await withTrace(trace, () =>
    loads.request({}, async () => {
      // Side by side they take as long as one.
      await Promise.all([reach.opens('/a'), reach.opens('/a'), reach.opens('/a')]);
      await wait(120);
      return timesOf(loads.answered(content));
    }),
  );
  expect(times?.trace).toBe(trace);
  expect(times?.accessMs).toBeGreaterThanOrEqual(55);
  expect(times?.accessMs).toBeLessThan(115);
  expect(times?.readMs).toBeGreaterThanOrEqual(115);
});

it('counts what is read inside a check as reading', async () => {
  const { loads } = setup();
  const reach = slow(0, {
    reads: async (folder, read) => {
      await wait(50);
      return read(folder);
    },
  });
  const times = await loads.request({}, async () => {
    await reach.reads('/a', () => wait(100, []));
    return timesOf(loads.answered({ type: 'dirEntries', path: '/a', entries: [] }));
  });
  expect(times?.accessMs).toBeLessThan(95);
  expect(times?.readMs).toBeGreaterThanOrEqual(95);
});

it('keeps two requests at the same time apart', async () => {
  const { loads } = setup();
  const run = (ms: number) =>
    loads.request({}, async () => {
      await slow(ms).opens('/a');
      return timesOf(loads.answered(content))?.accessMs ?? -1;
    });
  const [short, long] = await Promise.all([run(20), run(150)]);
  expect(long).toBeGreaterThanOrEqual(145);
  expect(short).toBeLessThan(long);
});

it('says nothing about how long a refusal took', async () => {
  const { loads } = setup();
  const refused: HostToWebview[] = [
    { ...content, doc: { ...content.doc, error: 'You do not have access to this file.' } },
    { type: 'dirEntries', path: '/a', entries: [], unread: true },
    { type: 'fileDiff', doc: { path: '/a', head: '', work: '', binary: false, error: 'No' } },
  ];
  await loads.request({}, async () => {
    for (const message of refused) expect(loads.answered(message)).toBe(message);
  });
});

it('gives no times to what comes without a request, or after one', async () => {
  const { loads } = setup();
  expect(loads.answered(content)).toBe(content);
  let later: Promise<HostToWebview> | undefined;
  await loads.request({}, async () => {
    later = wait(5).then(() => loads.answered(content));
  });
  expect(await later).toBe(content);
});

it('gives no times when the computer slept meanwhile', async () => {
  const { loads } = setup();
  const now = Date.now();
  await loads.request({}, async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now + 3_600_000);
    expect(loads.answered(content)).toBe(content);
  });
});

it('writes a line for its own slow part, and one for all that was fast', async () => {
  const { loads, log } = setup();
  const answer = (ms: number, message: object = {}) =>
    loads.request(message, async () => {
      await wait(ms);
      loads.answered(content);
    });
  await answer(0);
  await answer(0, { auto: true });
  expect(log.warn).not.toHaveBeenCalled();
  await answer(550);
  expect(log.warn).toHaveBeenCalledExactlyOnceWith(
    'load',
    'answered slowly',
    expect.objectContaining({ kind: 'markdown', bytes: 1, failed: false }),
  );
  loads.close();
  expect(log.info).toHaveBeenCalledExactlyOnceWith(
    'load',
    'answers summed up',
    expect.objectContaining({ kind: 'markdown', count: 1 }),
  );
  expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toContain('marker');
});
