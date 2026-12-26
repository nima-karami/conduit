import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLoadReports } from './load-reports';

type Answer = { ok: true; value: { wanted: boolean } } | { ok: false; error: string };
const wanted: Answer = { ok: true, value: { wanted: true } };
const memory = { used: 3, total: 8 };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  let answer = wanted;
  let on = true;
  let busy = 0;
  let time = 0;
  const call = vi.fn(async (_route: string, _request: { body: unknown; signal: AbortSignal }) => {
    return answer;
  });
  let counting = true;
  const processors = vi.fn(() => {
    if (counting) time += 100;
    return { idle: time - busy, total: time };
  });
  const read = vi.fn(async (): Promise<typeof memory | null> => memory);
  const reports = createLoadReports(
    { call } as unknown as Parameters<typeof createLoadReports>[0],
    () => on,
    { processors, memory: read },
  );
  return {
    reports,
    call,
    processors,
    read,
    /** From now on the processors count only what a test says they ran. */
    stopCounting() {
      counting = false;
    },
    ran(total: number, used: number) {
      time += total;
      busy += used;
    },
    answers(next: Answer) {
      answer = next;
    },
    remote(next: boolean) {
      on = next;
    },
    sent: () => call.mock.calls.map(([, request]) => request.body),
  };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

it('neither measures nor posts until somebody looks', async () => {
  const t = setup();
  await pass(60_000);
  expect(t.processors).not.toHaveBeenCalled();
  expect(t.read).not.toHaveBeenCalled();
  expect(t.call).not.toHaveBeenCalled();
});

it('posts after a second, then every five, the time since the last sample', async () => {
  const t = setup();
  t.stopCounting();
  t.reports.wanted();
  t.ran(100, 40);
  await pass(999);
  expect(t.call).not.toHaveBeenCalled();
  await pass(1);
  expect(t.call).toHaveBeenLastCalledWith('POST engine-load', expect.anything());
  expect(t.sent()).toEqual([{ processor: 40, memoryUsed: 3, memoryTotal: 8 }]);
  t.ran(200, 20);
  await pass(4999);
  expect(t.call).toHaveBeenCalledOnce();
  await pass(1);
  expect(t.sent()[1]).toEqual({ processor: 10, memoryUsed: 3, memoryTotal: 8 });
});

it('skips a sample that measured nothing, and measures again at the next interval', async () => {
  const t = setup();
  t.stopCounting();
  t.reports.wanted();
  await pass(1000);
  expect(t.call).not.toHaveBeenCalled();
  t.ran(100, 40);
  await pass(5000);
  expect(t.sent()).toEqual([{ processor: 40, memoryUsed: 3, memoryTotal: 8 }]);
});

it('does nothing when asked again while it runs', async () => {
  const t = setup();
  t.reports.wanted();
  t.reports.wanted();
  await pass(1000);
  t.reports.wanted();
  await pass(5000);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it.each<[string, Answer]>([
  ['nobody looks any more', { ok: true, value: { wanted: false } }],
  ['a post fails', { ok: false, error: 'cloud_unreachable' }],
])('stops when %s, and the next event starts it', async (_, answer) => {
  const t = setup();
  t.answers(answer);
  t.reports.wanted();
  await pass(60_000);
  expect(t.call).toHaveBeenCalledOnce();
  expect(t.read).toHaveBeenCalledOnce();
  t.answers(wanted);
  t.reports.wanted();
  await pass(1000);
  expect(t.call).toHaveBeenCalledTimes(2);
});

it('sends nothing when the memory can’t be read', async () => {
  const t = setup();
  t.read.mockResolvedValueOnce(null);
  t.reports.wanted();
  await pass(60_000);
  expect(t.call).not.toHaveBeenCalled();
  t.reports.wanted();
  await pass(1000);
  expect(t.call).toHaveBeenCalledOnce();
});

it('starts again after a reading threw', async () => {
  const t = setup();
  t.read.mockRejectedValueOnce(new Error('no'));
  t.reports.wanted();
  await pass(1000);
  t.reports.wanted();
  await pass(1000);
  expect(t.call).toHaveBeenCalledOnce();
});

it('measures and posts nothing while remote access is off', async () => {
  const t = setup();
  t.remote(false);
  t.reports.wanted();
  await pass(60_000);
  expect(t.processors).not.toHaveBeenCalled();
  t.remote(true);
  t.reports.wanted();
  await pass(1000);
  t.remote(false);
  await pass(60_000);
  expect(t.call).toHaveBeenCalledOnce();
});

it.each<[string, (t: ReturnType<typeof setup>) => void]>([
  ['it was closed', (t) => t.reports.close()],
  ['remote access was turned off', (t) => t.remote(false)],
])('posts nothing when %s during a sample', async (_, stop) => {
  const t = setup();
  let finish: (value: typeof memory) => void = () => {};
  t.read.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  t.reports.wanted();
  await pass(1000);
  stop(t);
  finish(memory);
  await pass(60_000);
  expect(t.call).not.toHaveBeenCalled();
});

it('ends at once on close, and no event starts it again', async () => {
  const t = setup();
  t.reports.wanted();
  await pass(1000);
  t.reports.close();
  expect(vi.getTimerCount()).toBe(0);
  expect(t.call.mock.calls[0][1].signal.aborted).toBe(true);
  t.reports.wanted();
  await pass(60_000);
  expect(t.call).toHaveBeenCalledOnce();
});
