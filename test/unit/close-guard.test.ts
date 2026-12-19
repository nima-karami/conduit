import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACK_TIMEOUT_MS,
  armCloseFallback,
  CLOSE_DESTROY_GRACE_MS,
  type CloseGuardDeps,
  createCloseGuard,
  createQuitGrant,
  GRANT_TTL_MS,
  type GuardAsk,
  type GuardReason,
  openWindowIds,
  SHOWN_TIMEOUT_MS,
} from '../../src/close-guard';

type Call = [string, ...unknown[]];

function setup(
  ids: number[] = [1, 2],
  opts: { resumeReenters: boolean } = { resumeReenters: true },
) {
  const live = [...ids];
  const calls: Call[] = [];
  const countedFor: GuardReason[] = [];
  const boxes: { id: number; signal: AbortSignal; resolve: (v: boolean) => void }[] = [];
  const deps: CloseGuardDeps = {
    windowIds: () => [...live],
    prepare: (id) => calls.push(['prepare', id]),
    focus: (id) => calls.push(['focus', id]),
    counts: (id, reason) => {
      countedFor.push(reason);
      return { running: id * 10, busy: id };
    },
    ask: (id, ask) => calls.push(['ask', id, { ...ask }]),
    abort: (id, requestId) => calls.push(['abort', id, requestId]),
    confirmUnresponsive: (id, signal) =>
      new Promise<boolean>((resolve) => {
        calls.push(['confirmUnresponsive', id]);
        boxes.push({ id, signal, resolve });
      }),
    proceedApp: (reason) => calls.push(['proceedApp', reason]),
    proceedWindow: (id) => calls.push(['proceedWindow', id]),
    resumeWindowClose: (id) => {
      calls.push(['resumeWindowClose', id]);
      if (opts.resumeReenters) guard.requestWindowClose(id);
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    log: (message) => calls.push(['log', message]),
  };
  const guard = createCloseGuard(deps);
  const of = (name: string) => calls.filter((c) => c[0] === name);
  const asks = () => of('ask').map((c) => ({ id: c[1] as number, ask: c[2] as GuardAsk }));
  const lastAskOf = (id: number) => {
    const found = asks().filter((a) => a.id === id);
    const last = found[found.length - 1];
    if (!last) throw new Error(`window ${id} was never asked`);
    return last.ask;
  };
  const answer = (id: number, proceed: boolean) =>
    guard.onDecision(id, lastAskOf(id).requestId, proceed);
  const show = (id: number) => {
    const { requestId } = lastAskOf(id);
    guard.onAck(id, requestId);
    guard.onShown(id, requestId);
  };
  const gone = (id: number) => {
    live.splice(live.indexOf(id), 1);
    guard.onWindowGone(id);
  };
  const add = (id: number) => {
    live.push(id);
    guard.onWindowCreated(id);
  };
  return { guard, calls, countedFor, of, asks, lastAskOf, answer, show, gone, add, boxes };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createCloseGuard — counts', () => {
  it('asks for them with the reason, so a close that ends nothing can count nothing', () => {
    const { guard, countedFor, answer } = setup([1]);
    guard.requestWindowClose(1);
    answer(1, false);
    guard.requestAppQuit('quit');
    expect(countedFor).toEqual(['windowClose', 'quit']);
  });
});

describe('createCloseGuard — app quit', () => {
  it('asks focused-first, one at a time', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    expect(t.asks().map((a) => a.id)).toEqual([1]);
    t.answer(1, true);
    expect(t.asks().map((a) => a.id)).toEqual([1, 2]);
    expect(t.asks().map((a) => a.ask)).toEqual([
      { requestId: 1, reason: 'quit', running: 10, busy: 1 },
      { requestId: 2, reason: 'quit', running: 20, busy: 2 },
    ]);
  });

  it('prepares each window before asking', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.answer(1, true);
    const order = t.calls
      .filter((c) => c[0] === 'prepare' || c[0] === 'ask')
      .map((c) => [c[0], c[1]]);
    expect(order).toEqual([
      ['prepare', 1],
      ['ask', 1],
      ['prepare', 2],
      ['ask', 2],
    ]);
  });

  it('firstId moves to the front', () => {
    const t = setup([1, 2, 3]);
    t.guard.requestAppQuit('update', 2);
    t.answer(2, true);
    t.answer(1, true);
    expect(t.asks().map((a) => a.id)).toEqual([2, 1, 3]);
  });

  it('all proceed → proceedApp once', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.answer(1, true);
    t.answer(2, true);
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'quit']]);
    expect(t.guard.pending()).toBe(false);
  });

  it('cancel in window 2 aborts window 1 only', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    const reqIdOf1 = t.lastAskOf(1).requestId;
    t.answer(1, true);
    t.answer(2, false);
    expect(t.of('abort')).toEqual([['abort', 1, reqIdOf1]]);
    expect(t.of('proceedApp')).toEqual([]);
    expect(t.guard.pending()).toBe(false);
  });

  it('no windows → proceedApp immediately', () => {
    const t = setup([]);
    t.guard.requestAppQuit('update');
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'update']]);
    expect(t.of('ask')).toEqual([]);
    expect(t.guard.pending()).toBe(false);
  });

  it('requestIds are host-unique and monotonic across guards', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.answer(1, false);
    t.guard.requestWindowClose(2);
    t.answer(2, false);
    t.guard.requestAppQuit('quit');
    expect(t.asks().map((a) => a.ask.requestId)).toEqual([1, 2, 3]);
  });

  it('window gone mid-ask → proceed; gone before its turn → skipped', () => {
    const t = setup([1, 2, 3]);
    t.guard.requestAppQuit('quit');
    t.gone(2);
    t.gone(1);
    expect(t.asks().map((a) => a.id)).toEqual([1, 3]);
    t.answer(3, true);
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'quit']]);
  });

  it('a gone window is not told to abort when a later window cancels', () => {
    const t = setup([1, 2, 3]);
    t.guard.requestAppQuit('quit');
    t.gone(1);
    t.answer(2, true);
    t.gone(2);
    t.answer(3, false);
    expect(t.of('abort')).toEqual([]);
  });

  it('unlockAnswered skips a proceeder that has gone since', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.answer(1, true);
    t.answer(2, true);
    t.gone(1);
    t.guard.unlockAnswered();
    expect(t.of('abort')).toEqual([['abort', 2, 2]]);
  });

  it('window created mid app guard is appended', () => {
    const t = setup([1]);
    t.guard.requestAppQuit('quit');
    t.add(5);
    t.answer(1, true);
    expect(t.asks().map((a) => a.id)).toEqual([1, 5]);
    expect(t.of('proceedApp')).toEqual([]);
    t.answer(5, true);
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'quit']]);
  });

  it('a window created outside an app guard is not asked', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.add(5);
    t.answer(1, true);
    expect(t.asks().map((a) => a.id)).toEqual([1]);
  });

  it('update during app guard upgrades the reason', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.guard.requestAppQuit('update');
    t.answer(1, true);
    expect(t.lastAskOf(1).reason).toBe('quit');
    expect(t.lastAskOf(2).reason).toBe('update');
    t.answer(2, true);
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'update']]);
  });

  it('unlockAnswered aborts the last app attempt’s proceeders', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.answer(1, true);
    t.answer(2, true);
    t.guard.unlockAnswered();
    expect(t.of('abort')).toEqual([
      ['abort', 1, 1],
      ['abort', 2, 2],
    ]);
    t.guard.unlockAnswered();
    expect(t.of('abort')).toHaveLength(2);
  });

  it('unlockAnswered after a cancelled attempt aborts nobody new', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.answer(1, true);
    t.answer(2, true);
    t.guard.requestAppQuit('quit');
    t.answer(1, false);
    t.guard.unlockAnswered();
    expect(t.of('abort')).toEqual([]);
  });
});

describe('createCloseGuard — per-ask states', () => {
  it('no ACK in 3000 ms → abort to it, then proceed + log', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    vi.advanceTimersByTime(ACK_TIMEOUT_MS - 1);
    expect(t.of('abort')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.of('abort')).toEqual([['abort', 1, 1]]);
    expect(t.of('log')).toHaveLength(1);
    expect(t.asks().map((a) => a.id)).toEqual([1, 2]);
    const abortAt = t.calls.findIndex((c) => c[0] === 'abort');
    const secondAskAt = t.calls.findIndex((c) => c[0] === 'ask' && c[1] === 2);
    expect(abortAt).toBeLessThan(secondAskAt);
  });

  it('ACK then silence 12 000 ms → abort to it, then proceed', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    vi.advanceTimersByTime(ACK_TIMEOUT_MS - 1);
    t.guard.onAck(1, 1);
    vi.advanceTimersByTime(SHOWN_TIMEOUT_MS - 1);
    expect(t.of('proceedWindow')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.of('abort')).toEqual([['abort', 1, 1]]);
    expect(t.of('log')).toHaveLength(1);
    expect(t.of('proceedWindow')).toEqual([['proceedWindow', 1]]);
  });

  it('a timed-out window is not aborted again when a later window cancels', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    vi.advanceTimersByTime(ACK_TIMEOUT_MS);
    t.answer(2, false);
    expect(t.of('abort')).toEqual([['abort', 1, 1]]);
  });

  it('shown waits forever', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.show(1);
    vi.advanceTimersByTime(60_000);
    expect(t.of('proceedWindow')).toEqual([]);
    expect(t.of('abort')).toEqual([]);
    expect(t.guard.pending()).toBe(true);
  });

  it('a decision straight from asked settles and cancels the ACK timer', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.answer(1, true);
    vi.advanceTimersByTime(60_000);
    expect(t.of('proceedWindow')).toEqual([['proceedWindow', 1]]);
    expect(t.of('abort')).toEqual([]);
  });

  it('unresponsive when shown → native box; true proceeds', async () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.show(1);
    t.guard.onUnresponsive(1);
    expect(t.of('confirmUnresponsive')).toEqual([['confirmUnresponsive', 1]]);
    t.boxes[0]?.resolve(true);
    await vi.runAllTimersAsync();
    expect(t.of('proceedWindow')).toEqual([['proceedWindow', 1]]);
  });

  it('unresponsive box answered Wait keeps waiting for the dialog', async () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.show(1);
    t.guard.onUnresponsive(1);
    t.boxes[0]?.resolve(false);
    await vi.runAllTimersAsync();
    expect(t.of('proceedWindow')).toEqual([]);
    t.answer(1, true);
    expect(t.of('proceedWindow')).toEqual([['proceedWindow', 1]]);
  });

  it('unresponsive while asked/acked opens no box', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.guard.onUnresponsive(1);
    t.guard.onAck(1, 1);
    t.guard.onUnresponsive(1);
    expect(t.of('confirmUnresponsive')).toEqual([]);
  });

  it('a second unresponsive while a box is open opens no second box', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.show(1);
    t.guard.onUnresponsive(1);
    t.guard.onUnresponsive(1);
    expect(t.of('confirmUnresponsive')).toHaveLength(1);
  });

  it('decision beats a pending box and aborts its signal', async () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.show(1);
    t.guard.onUnresponsive(1);
    const box = t.boxes[0];
    t.answer(1, false);
    expect(box?.signal.aborted).toBe(true);
    t.guard.requestWindowClose(2);
    t.show(2);
    box?.resolve(true);
    await vi.runAllTimersAsync();
    expect(t.of('proceedApp')).toEqual([]);
    expect(t.of('proceedWindow')).toEqual([]);
    expect(t.guard.pending()).toBe(true);
  });

  it('window gone beats a pending box and aborts its signal', async () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.show(1);
    t.guard.onUnresponsive(1);
    const box = t.boxes[0];
    t.gone(1);
    expect(box?.signal.aborted).toBe(true);
    expect(t.asks().map((a) => a.id)).toEqual([1, 2]);
    t.show(2);
    box?.resolve(true);
    await vi.runAllTimersAsync();
    expect(t.asks().map((a) => a.id)).toEqual([1, 2]);
    expect(t.of('proceedApp')).toEqual([]);
  });

  it('stale requestId and a foreign window’s decision are ignored', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.guard.onDecision(1, 99, false);
    t.guard.onDecision(2, 1, false);
    t.guard.onAck(1, 99);
    t.guard.onShown(1, 99);
    vi.advanceTimersByTime(ACK_TIMEOUT_MS - 1);
    expect(t.of('abort')).toEqual([]);
    expect(t.asks().map((a) => a.id)).toEqual([1]);
    t.answer(1, true);
    t.guard.onDecision(1, 1, false);
    t.answer(2, true);
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'quit']]);
    expect(t.of('abort')).toEqual([]);
  });
});

describe('createCloseGuard — window close', () => {
  it('window guard proceed → proceedWindow; cancel → nothing', () => {
    const t = setup([1, 2]);
    t.guard.requestWindowClose(2);
    expect(t.asks()).toEqual([
      { id: 2, ask: { requestId: 1, reason: 'windowClose', running: 20, busy: 2 } },
    ]);
    t.answer(2, true);
    expect(t.of('proceedWindow')).toEqual([['proceedWindow', 2]]);
    t.guard.requestWindowClose(1);
    t.answer(1, false);
    expect(t.of('proceedWindow')).toEqual([['proceedWindow', 2]]);
    expect(t.of('abort')).toEqual([]);
    expect(t.of('proceedApp')).toEqual([]);
    expect(t.guard.pending()).toBe(false);
  });

  it('window close of X during window guard for W is queued (S4)', () => {
    const t = setup([1, 2, 3]);
    t.guard.requestWindowClose(1);
    t.guard.requestWindowClose(2);
    t.guard.requestWindowClose(2);
    t.guard.requestWindowClose(3);
    expect(t.of('focus')).toEqual([]);
    t.gone(3);
    t.answer(1, true);
    expect(t.of('resumeWindowClose')).toEqual([['resumeWindowClose', 2]]);
    t.answer(2, true);
    expect(t.of('resumeWindowClose')).toEqual([['resumeWindowClose', 2]]);
    expect(t.guard.pending()).toBe(false);
  });

  it('queue drains one item at a time', () => {
    const t = setup([1, 2, 3]);
    t.guard.requestWindowClose(1);
    t.guard.requestWindowClose(2);
    t.guard.requestWindowClose(3);
    t.answer(1, false);
    expect(t.of('resumeWindowClose')).toEqual([['resumeWindowClose', 2]]);
    expect(t.asks().map((a) => a.id)).toEqual([1, 2]);
    t.answer(2, true);
    expect(t.of('resumeWindowClose')).toEqual([
      ['resumeWindowClose', 2],
      ['resumeWindowClose', 3],
    ]);
    expect(t.asks().map((a) => a.id)).toEqual([1, 2, 3]);
  });

  it('a queued item whose resume starts no guard lets the next one run', () => {
    const t = setup([1, 2, 3], { resumeReenters: false });
    t.guard.requestWindowClose(1);
    t.guard.requestWindowClose(2);
    t.guard.requestWindowClose(3);
    t.answer(1, false);
    expect(t.of('resumeWindowClose')).toEqual([
      ['resumeWindowClose', 2],
      ['resumeWindowClose', 3],
    ]);
  });

  it('update during window guard is queued then run', () => {
    for (const proceed of [true, false]) {
      const t = setup([1, 2]);
      t.guard.requestWindowClose(1);
      t.guard.requestAppQuit('update', 2);
      expect(t.asks().map((a) => a.id)).toEqual([1]);
      t.answer(1, proceed);
      expect(t.asks().map((a) => [a.id, a.ask.reason])).toEqual([
        [1, 'windowClose'],
        [2, 'update'],
      ]);
    }
  });

  it('a later queued update replaces the earlier one', () => {
    const t = setup([1, 2, 3]);
    t.guard.requestWindowClose(1);
    t.guard.requestAppQuit('update', 2);
    t.guard.requestAppQuit('update', 3);
    t.answer(1, false);
    expect(t.asks().map((a) => a.id)).toEqual([1, 3]);
    t.answer(3, true);
    t.answer(1, true);
    t.answer(2, true);
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'update']]);
    expect(t.guard.pending()).toBe(false);
    expect(t.asks().map((a) => a.id)).toEqual([1, 3, 1, 2]);
  });

  it('app guard proceed clears the queue; cancel drains it', () => {
    for (const proceed of [true, false]) {
      const t = setup([1, 2]);
      t.guard.requestWindowClose(1);
      t.guard.requestAppQuit('update');
      t.guard.requestWindowClose(2);
      t.answer(1, false);
      expect(t.lastAskOf(1).reason).toBe('update');
      expect(t.of('resumeWindowClose')).toEqual([]);
      t.answer(1, proceed);
      if (proceed) t.answer(2, true);
      expect(t.of('proceedApp')).toEqual(proceed ? [['proceedApp', 'update']] : []);
      expect(t.of('resumeWindowClose')).toEqual(proceed ? [] : [['resumeWindowClose', 2]]);
      expect(t.guard.pending()).toBe(!proceed);
      if (proceed) {
        t.guard.requestWindowClose(1);
        t.answer(1, false);
        expect(t.of('resumeWindowClose')).toEqual([]);
      }
    }
  });
});

describe('createCloseGuard — re-entrancy', () => {
  it('re-trigger re-probes a shown ask', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.show(1);
    const first = t.lastAskOf(1);
    t.calls.length = 0;
    t.guard.requestAppQuit('quit');
    t.guard.requestWindowClose(1);
    t.guard.requestAppQuit('update');
    expect(t.calls.filter((c) => c[0] === 'ask' || c[0] === 'focus')).toEqual([
      ['ask', 1, first],
      ['focus', 1],
      ['ask', 1, first],
      ['focus', 1],
      ['ask', 1, first],
      ['focus', 1],
    ]);
    t.answer(1, true);
    expect(t.lastAskOf(2)).toEqual({ requestId: 2, reason: 'update', running: 20, busy: 2 });
  });

  it('re-trigger re-probes a shown window ask', () => {
    const t = setup([1, 2]);
    t.guard.requestWindowClose(1);
    t.show(1);
    const first = t.lastAskOf(1);
    t.calls.length = 0;
    t.guard.requestWindowClose(1);
    t.guard.requestAppQuit('quit');
    expect(t.calls.filter((c) => c[0] === 'ask' || c[0] === 'focus')).toEqual([
      ['ask', 1, first],
      ['focus', 1],
      ['ask', 1, first],
      ['focus', 1],
    ]);
  });

  it('re-trigger while asked/acked only focuses', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.guard.requestAppQuit('quit');
    t.guard.onAck(1, 1);
    t.guard.requestWindowClose(2);
    expect(t.of('ask')).toHaveLength(1);
    expect(t.of('focus')).toEqual([
      ['focus', 1],
      ['focus', 1],
    ]);
  });
});

describe('openWindowIds', () => {
  const live = () => true;
  it('leaves out a window whose close already proceeded (S4: it is not asked again)', () => {
    expect(openWindowIds([1, 2, 3], live, new Set([1]))).toEqual([2, 3]);
  });

  it('leaves out a destroyed window', () => {
    expect(openWindowIds([1, 2, 3], (id) => id !== 2, new Set())).toEqual([1, 3]);
  });

  it('puts the focused window first', () => {
    expect(openWindowIds([1, 2, 3], live, new Set(), 3)).toEqual([3, 1, 2]);
  });

  it('a focused window that is closing does not come back', () => {
    expect(openWindowIds([1, 2], live, new Set([2]), 2)).toEqual([1]);
  });

  it('a queued close behind a window still ending its sessions finds itself the last window', () => {
    // Mirrors the host: proceedWindow only marks the window closing (its removals are in flight),
    // so it is still live when the guard drains its sibling's queued close.
    const ending = new Set<number>();
    const seen: number[][] = [];
    const asked: [number, GuardAsk][] = [];
    const windowIds = () => openWindowIds([1, 2], live, ending);
    const guard = createCloseGuard({
      windowIds,
      prepare: () => {},
      focus: () => {},
      counts: () => ({ running: 0, busy: 0 }),
      ask: (id, ask) => asked.push([id, ask]),
      abort: () => {},
      confirmUnresponsive: async () => true,
      proceedApp: () => {},
      proceedWindow: (id) => ending.add(id),
      resumeWindowClose: () => seen.push(windowIds()),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      log: () => {},
    });
    guard.requestWindowClose(1);
    guard.requestWindowClose(2);
    expect(asked.map(([id]) => id)).toEqual([1]);
    guard.onDecision(1, asked[0]?.[1].requestId ?? -1, true);
    expect(seen).toEqual([[2]]);
  });
});

describe('createCloseGuard — repeat request while shown', () => {
  it('repeat quit while shown opens the Close anyway box once', () => {
    const t = setup([1, 2]);
    t.guard.requestAppQuit('quit');
    t.show(1);
    t.guard.requestAppQuit('quit');
    t.guard.requestAppQuit('quit');
    expect(t.of('confirmUnresponsive')).toEqual([['confirmUnresponsive', 1]]);
  });

  it('repeat quit while the box is open does not open a second box', () => {
    const t = setup([1]);
    t.guard.requestAppQuit('quit');
    t.show(1);
    t.guard.requestAppQuit('quit');
    t.guard.requestAppQuit('quit');
    expect(t.of('confirmUnresponsive')).toHaveLength(1);
  });

  it('Close anyway on a repeat quit settles the ask as proceed', async () => {
    const t = setup([1]);
    t.guard.requestAppQuit('quit');
    t.show(1);
    t.guard.requestAppQuit('quit');
    t.boxes[0]?.resolve(true);
    await vi.runAllTimersAsync();
    expect(t.of('proceedApp')).toEqual([['proceedApp', 'quit']]);
    expect(t.guard.pending()).toBe(false);
  });

  it('Wait on a repeat quit leaves the dialog ask up and proceeds nothing', async () => {
    const t = setup([1]);
    t.guard.requestAppQuit('quit');
    t.show(1);
    t.guard.requestAppQuit('quit');
    t.boxes[0]?.resolve(false);
    await vi.runAllTimersAsync();
    expect(t.of('proceedApp')).toEqual([]);
    expect(t.of('abort')).toEqual([]);
    expect(t.guard.pending()).toBe(true);
    t.guard.requestAppQuit('quit');
    expect(t.of('confirmUnresponsive')).toHaveLength(2);
  });

  it('repeat quit before shown opens no box', () => {
    const t = setup([1]);
    t.guard.requestAppQuit('quit');
    t.guard.requestAppQuit('quit');
    t.guard.onAck(1, 1);
    t.guard.requestAppQuit('quit');
    expect(t.of('confirmUnresponsive')).toEqual([]);
    expect(t.of('focus')).toHaveLength(2);
  });

  it('repeat window close while shown opens the Close anyway box once', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.show(1);
    t.guard.requestWindowClose(1);
    t.guard.requestWindowClose(1);
    expect(t.of('confirmUnresponsive')).toEqual([['confirmUnresponsive', 1]]);
  });

  it('Close anyway on a repeat window close proceeds the window', async () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.show(1);
    t.guard.requestWindowClose(1);
    t.boxes[0]?.resolve(true);
    await vi.runAllTimersAsync();
    expect(t.of('proceedWindow')).toEqual([['proceedWindow', 1]]);
    expect(t.guard.pending()).toBe(false);
  });

  it('Wait on a repeat window close leaves the dialog ask up', async () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.show(1);
    t.guard.requestWindowClose(1);
    t.boxes[0]?.resolve(false);
    await vi.runAllTimersAsync();
    expect(t.of('proceedWindow')).toEqual([]);
    expect(t.guard.pending()).toBe(true);
  });

  it('repeat window close before shown opens no box', () => {
    const t = setup([1]);
    t.guard.requestWindowClose(1);
    t.guard.requestWindowClose(1);
    t.guard.onAck(1, 1);
    t.guard.requestWindowClose(1);
    expect(t.of('confirmUnresponsive')).toEqual([]);
  });
});

describe('armCloseFallback', () => {
  function fakeWindow() {
    let destroyed = false;
    const closedListeners: (() => void)[] = [];
    const w = {
      id: 7,
      isDestroyed: () => destroyed,
      destroy: vi.fn(() => {
        destroyed = true;
      }),
      once: (_event: 'closed', fn: () => void) => closedListeners.push(fn),
    };
    const closed = () => {
      destroyed = true;
      for (const fn of closedListeners.splice(0)) fn();
    };
    return { w, closed };
  }
  const deps = () => {
    const log = vi.fn();
    return {
      log,
      setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
  };

  it('destroys a window still open after the grace period, with one warn line', () => {
    const { w } = fakeWindow();
    const d = deps();
    armCloseFallback(w, d);
    vi.advanceTimersByTime(CLOSE_DESTROY_GRACE_MS - 1);
    expect(w.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(w.destroy).toHaveBeenCalledTimes(1);
    expect(d.log).toHaveBeenCalledTimes(1);
    expect(d.log.mock.calls[0]?.[0]).toContain('window 7');
  });

  it('a disarmed fallback never destroys the window', () => {
    const { w } = fakeWindow();
    const disarm = armCloseFallback(w, deps());
    disarm();
    vi.advanceTimersByTime(CLOSE_DESTROY_GRACE_MS);
    expect(w.destroy).not.toHaveBeenCalled();
  });

  it('a window that closes in time is not destroyed', () => {
    const { w, closed } = fakeWindow();
    const d = deps();
    armCloseFallback(w, d);
    vi.advanceTimersByTime(CLOSE_DESTROY_GRACE_MS - 1000);
    closed();
    vi.advanceTimersByTime(60_000);
    expect(w.destroy).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
  });

  it('an already-destroyed window is not destroyed again or logged', () => {
    const { w } = fakeWindow();
    const d = deps();
    armCloseFallback(w, d);
    w.destroy();
    w.destroy.mockClear();
    vi.advanceTimersByTime(CLOSE_DESTROY_GRACE_MS);
    expect(w.destroy).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
  });
});

describe('createQuitGrant', () => {
  function grantSetup() {
    const onExpire = vi.fn();
    const grant = createQuitGrant({
      ttlMs: GRANT_TTL_MS,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      onExpire,
    });
    return { grant, onExpire };
  }

  it('grant: consume true once; false when not issued; expiry calls onExpire and consume is false after', () => {
    const a = grantSetup();
    expect(a.grant.consume()).toBe(false);
    a.grant.issue();
    expect(a.grant.consume()).toBe(true);
    expect(a.grant.consume()).toBe(false);
    vi.advanceTimersByTime(GRANT_TTL_MS * 2);
    expect(a.onExpire).not.toHaveBeenCalled();

    const b = grantSetup();
    b.grant.issue();
    vi.advanceTimersByTime(GRANT_TTL_MS - 1);
    expect(b.onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(b.onExpire).toHaveBeenCalledTimes(1);
    expect(b.grant.consume()).toBe(false);
  });

  it('re-issuing re-arms the TTL once', () => {
    const t = grantSetup();
    t.grant.issue();
    vi.advanceTimersByTime(GRANT_TTL_MS - 1);
    t.grant.issue();
    vi.advanceTimersByTime(GRANT_TTL_MS - 1);
    expect(t.onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(t.onExpire).toHaveBeenCalledTimes(1);
  });

  it('constants match D7', () => {
    expect([ACK_TIMEOUT_MS, SHOWN_TIMEOUT_MS, GRANT_TTL_MS, CLOSE_DESTROY_GRACE_MS]).toEqual([
      3000, 12_000, 5000, 5000,
    ]);
  });
});
