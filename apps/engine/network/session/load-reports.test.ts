import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createCapacityReport, createLoadReports } from './load-reports';
import type { MachineMeter } from './machine-meter';

type Load = Awaited<ReturnType<MachineMeter['load']>>;
type Answer = { ok: true; value: object } | { ok: false; error: string };
const wanted: Answer = { ok: true, value: { wanted: true } };
const unwanted: Answer = { ok: true, value: { wanted: false } };
const load = { processor: 40, processorRecent: 20, memoryUsed: 3, memoryTotal: 8, starting: 0 };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function setup() {
  let on = true;
  const call = vi.fn(
    async (_route: string, _request: { body: unknown; signal: AbortSignal }) => wanted,
  );
  const read = vi.fn(async (): Promise<Load> => load);
  const listeners = new Set<() => void>();
  const reports = createLoadReports({ call } as never, () => on, {
    load: read,
    onAgentStarted(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  onTestFinished(() => reports.close());
  return {
    reports,
    call,
    read,
    remote(next: boolean) {
      on = next;
    },
    agentStarts() {
      for (const listener of listeners) listener();
    },
  };
}

it('asks for no numbers and posts nothing until somebody looks, also when an agent starts', async () => {
  const t = setup();
  t.agentStarts();
  await pass(60_000);
  expect(t.read).not.toHaveBeenCalled();
  expect(t.call).not.toHaveBeenCalled();
});

it('posts at once, then every five seconds', async () => {
  const t = setup();
  t.reports.wanted();
  await pass(0);
  expect(t.call).toHaveBeenCalledExactlyOnceWith('POST engine-load', {
    body: load,
    signal: expect.any(AbortSignal),
  });
  await pass(4999);
  expect(t.call).toHaveBeenCalledOnce();
  await pass(1);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it('does nothing when asked again while it runs', async () => {
  const t = setup();
  t.reports.wanted();
  t.reports.wanted();
  await pass(1000);
  t.reports.wanted();
  await pass(4000);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it.each<[string, Answer]>([
  ['nobody looks any more', unwanted],
  ['a post fails', { ok: false, error: 'cloud_unreachable' }],
])('stops when %s, and the next event starts it', async (_, answer) => {
  const t = setup();
  t.call.mockResolvedValueOnce(answer as typeof wanted);
  t.reports.wanted();
  await pass(60_000);
  expect(t.call).toHaveBeenCalledOnce();
  t.reports.wanted();
  await pass(0);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it.each<[string, (read: ReturnType<typeof setup>['read']) => void]>([
  ['there are no numbers', (read) => read.mockResolvedValueOnce(null)],
  ['the reading fails', (read) => read.mockRejectedValueOnce(new Error('no'))],
])('stops when %s, and the next event starts it', async (_, fail) => {
  const t = setup();
  fail(t.read);
  t.reports.wanted();
  await pass(60_000);
  expect(t.call).not.toHaveBeenCalled();
  t.reports.wanted();
  await pass(0);
  expect(t.call).toHaveBeenCalledOnce();
});

it('posts right away when an agent starts between two posts', async () => {
  const t = setup();
  t.reports.wanted();
  await pass(2000);
  t.agentStarts();
  await pass(0);
  expect(t.call).toHaveBeenCalledTimes(2);
  await pass(4999);
  expect(t.call).toHaveBeenCalledTimes(2);
  await pass(1);
  expect(t.call).toHaveBeenCalledTimes(3);
});

it('posts once more when an agent starts within 20 seconds of the last post, though nobody looks now', async () => {
  const t = setup();
  t.call.mockResolvedValue(unwanted as typeof wanted);
  t.reports.wanted();
  await pass(19_999);
  t.agentStarts();
  await pass(60_000);
  expect(t.call).toHaveBeenCalledTimes(2);
  t.agentStarts();
  await pass(60_000);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it('posts again when an agent starts while a post is under way', async () => {
  const t = setup();
  let answer: (value: typeof wanted) => void = () => {};
  t.call.mockImplementationOnce(
    () =>
      new Promise((done) => {
        answer = done;
      }),
  );
  t.reports.wanted();
  await pass(0);
  t.agentStarts();
  expect(t.call).toHaveBeenCalledOnce();
  answer(unwanted as typeof wanted);
  await pass(0);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it('measures and posts nothing while remote access is off', async () => {
  const t = setup();
  t.remote(false);
  t.reports.wanted();
  await pass(60_000);
  expect(t.read).not.toHaveBeenCalled();
  t.remote(true);
  t.reports.wanted();
  await pass(1000);
  t.remote(false);
  t.agentStarts();
  await pass(60_000);
  expect(t.call).toHaveBeenCalledOnce();
});

it.each<[string, (t: ReturnType<typeof setup>) => void]>([
  ['it was closed', (t) => t.reports.close()],
  ['remote access was turned off', (t) => t.remote(false)],
])('posts nothing when %s during a reading', async (_, stop) => {
  const t = setup();
  let finish: (value: Load) => void = () => {};
  t.read.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  t.reports.wanted();
  await pass(1000);
  stop(t);
  finish(load);
  await pass(60_000);
  expect(t.call).not.toHaveBeenCalled();
});

it('ends at once on close, and nothing starts it again', async () => {
  const t = setup();
  t.reports.wanted();
  await pass(1000);
  t.reports.close();
  await pass(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(t.call.mock.calls[0][1].signal.aborted).toBe(true);
  t.reports.wanted();
  t.agentStarts();
  await pass(60_000);
  expect(t.call).toHaveBeenCalledOnce();
});

const capacity = { processors: 4, memory: 8, arch: 'x64' };
it.each<[string, () => Promise<Answer>]>([
  ['an older Cloud refuses it', async () => ({ ok: false, error: 'invalid' })],
  ['it is lost', () => Promise.reject(new Error('no'))],
])('says what the machine has once, and again with the next heartbeat when %s', async (_, fail) => {
  const call = vi.fn(async (): Promise<Answer> => ({ ok: true, value: {} }));
  const report = createCapacityReport({ call } as never, { capacity: () => capacity });
  onTestFinished(() => report.close());
  call.mockImplementationOnce(fail);
  // A second page or heartbeat while the first is under way sends nothing.
  await Promise.all([report.reported(), report.reported()]);
  expect(call).toHaveBeenCalledExactlyOnceWith('PUT engine-capacity', {
    body: capacity,
    signal: expect.any(AbortSignal),
  });
  await report.reported();
  expect(call).toHaveBeenCalledTimes(2);
  await report.reported();
  expect(call).toHaveBeenCalledTimes(2);
});
