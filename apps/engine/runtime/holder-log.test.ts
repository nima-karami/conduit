import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHolderLog } from './holder-log';

const BOOTED = Date.UTC(2026, 0, 2);
const AFTER = BOOTED + 60_000;
const at = (ms: number) => new Date(ms).toISOString();

function setup() {
  const records = { ended: vi.fn(), restarted: vi.fn(), core: vi.fn() };
  return { records, log: createHolderLog(records, () => BOOTED) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('writes one record for terminals that ended together', () => {
  const { records, log } = setup();
  log.ended({ word: 'holder_lost', startedMs: AFTER, endedMs: AFTER + 5 });
  vi.advanceTimersByTime(500);
  log.ended({ word: 'holder_lost' });
  log.ended({ word: 'holder_lost', startedMs: AFTER, endedMs: AFTER + 3 });
  expect(records.ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(records.ended).toHaveBeenCalledExactlyOnceWith({
    reason: 'holder_lost',
    sessions: 3,
    endedAt: at(AFTER + 3),
  });
  log.flush();
  expect(records.ended).toHaveBeenCalledOnce();
});

it('does not take the time of the next core for the time of the end', () => {
  const { records, log } = setup();
  log.ended({ word: 'stopped_by_restart', startedMs: AFTER, endedMs: AFTER + 9 });
  log.flush();
  expect(records.ended).toHaveBeenCalledExactlyOnceWith({
    reason: 'stopped_by_restart',
    sessions: 1,
    endedBefore: at(AFTER + 9),
  });
});

it('tells a restarted computer from a lost holder', () => {
  const { records, log } = setup();
  log.ended({ word: 'stopped_by_restart', startedMs: BOOTED - 5, endedMs: AFTER });
  log.flush();
  expect(records.ended).not.toHaveBeenCalled();
  expect(records.restarted).toHaveBeenCalledOnce();
});

it.each([undefined, 'exited', 'killed', 'signaled', 'server_stop'])(
  'says nothing for %s',
  (word) => {
    const { records, log } = setup();
    log.ended({ word });
    log.flush();
    expect(records.ended).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it('names the core and the holder again only when one of them changed', () => {
  const { records, log } = setup();
  const status = { version: '1', pid: 10, live: 0, finished: 0 };
  log.core(status);
  log.core({ ...status, live: 2, holder: { pid: 11, instance: 'a' } });
  log.core({ ...status, live: 3, holder: { pid: 11, instance: 'a' } });
  log.core({ ...status, holder: { pid: 11, instance: 'b' } });
  expect(records.core.mock.calls).toEqual([
    [{ corePid: 10 }],
    [{ corePid: 10, holderPid: 11, holder: 'a' }],
    [{ corePid: 10, holderPid: 11, holder: 'b' }],
  ]);
});
