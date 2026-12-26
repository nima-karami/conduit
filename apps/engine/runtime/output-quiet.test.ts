import { describe, expect, it } from 'vitest';
import type { RuntimeEvent } from '../../../packages/workspace/contracts/terminal-runtime';
import { createOutputQuiet, type OutputQuietDeps } from './output-quiet';

interface FakeTimer {
  at: number;
  fn: () => void;
  cancelled: boolean;
}

function harness() {
  let now = 0;
  let listener: ((e: RuntimeEvent) => void) | null = null;
  let unsubscribes = 0;
  let clockReads = 0;
  const timers: FakeTimer[] = [];
  const deps: OutputQuietDeps = {
    on: (l) => {
      listener = l;
      return () => {
        unsubscribes += 1;
        listener = null;
      };
    },
    now: () => {
      clockReads += 1;
      return now;
    },
    setTimer: (ms, fn) => {
      const timer: FakeTimer = { at: now + ms, fn, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      const timer = handle as FakeTimer | undefined;
      if (timer) timer.cancelled = true;
    },
  };
  const quiet = createOutputQuiet(deps);
  const emit = (sessionId: string) =>
    listener?.({ type: 'data', sessionId, generation: 1, data: 'x' });
  const exit = (sessionId: string) =>
    listener?.({ type: 'exit', sessionId, generation: 1, code: 0, reason: 'exited' });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.cancelled = true;
      due.fn();
    }
    now = end;
  };
  const track = (p: Promise<void>) => {
    const rec: { done: boolean; at: number } = { done: false, at: -1 };
    void p.then(() => {
      rec.done = true;
      rec.at = now;
    });
    return rec;
  };
  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };
  return {
    quiet,
    emit,
    advance,
    track,
    settle,
    now: () => now,
    setNow: (ms: number) => {
      now = ms;
    },
    exit,
    unsubscribes: () => unsubscribes,
    attached: () => listener !== null,
    clockReads: () => clockReads,
  };
}

describe('createOutputQuiet', () => {
  it('only tracks output while that session has a pending wait', async () => {
    const h = harness();
    const waiting = h.quiet.wait('a', 300, 5000);
    const reads = h.clockReads();
    for (let i = 0; i < 100; i += 1) h.emit(`inactive-${i}`);
    expect(h.clockReads()).toBe(reads);

    h.emit('a');
    h.advance(300);
    await waiting;
    const settledReads = h.clockReads();
    h.emit('a');
    expect(h.clockReads()).toBe(settledReads);
  });

  it('silence before the first output is not quiet: with no output it resolves at maxMs', async () => {
    const h = harness();
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    h.advance(4999);
    await h.settle();
    expect(rec.done).toBe(false);
    h.advance(1);
    await h.settle();
    expect(rec).toEqual({ done: true, at: 5000 });
  });

  it('a late first echo starts the quiet window', async () => {
    const h = harness();
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    h.advance(800);
    h.emit('a');
    h.advance(299);
    await h.settle();
    expect(rec.done).toBe(false);
    h.advance(1);
    await h.settle();
    expect(rec).toEqual({ done: true, at: 1100 });
  });

  it('data pushes it out', async () => {
    const h = harness();
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    h.advance(200);
    h.emit('a');
    h.advance(299);
    await h.settle();
    expect(rec.done).toBe(false);
    h.advance(1);
    await h.settle();
    expect(rec).toEqual({ done: true, at: 500 });
  });

  it('output from before the call does not count as the echo', async () => {
    const h = harness();
    h.emit('a');
    h.advance(1000);
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    h.advance(300);
    await h.settle();
    expect(rec.done).toBe(false);
    h.emit('a');
    h.advance(300);
    await h.settle();
    expect(rec).toEqual({ done: true, at: 1600 });
  });

  it('resolves at maxMs under constant output', async () => {
    const h = harness();
    const rec = h.track(h.quiet.wait('a', 300, 1000));
    for (let i = 0; i < 10; i += 1) {
      h.emit('a');
      h.advance(100);
    }
    await h.settle();
    expect(rec).toEqual({ done: true, at: 1000 });
  });

  it('a spinner that ran before the write and stops at it is not the echo', async () => {
    const h = harness();
    for (let i = 0; i < 5; i += 1) {
      h.emit('a');
      h.advance(80);
    }
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    h.advance(1000);
    await h.settle();
    expect(rec.done).toBe(false);
    h.emit('a');
    h.advance(300);
    await h.settle();
    expect(rec).toEqual({ done: true, at: 1700 });
  });

  it('an agent printing without pause from before the write holds Enter no longer than maxMs', async () => {
    const h = harness();
    h.emit('a');
    h.advance(50);
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    for (let i = 0; i < 50; i += 1) {
      h.emit('a');
      h.advance(99);
      await h.settle();
      expect(rec.done).toBe(false);
      h.advance(1);
    }
    await h.settle();
    expect(rec).toEqual({ done: true, at: 5050 });
  });

  it("other sessions' data is ignored", async () => {
    const h = harness();
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    h.emit('b');
    h.advance(300);
    await h.settle();
    expect(rec.done).toBe(false);
    h.emit('a');
    h.advance(300);
    await h.settle();
    expect(rec).toEqual({ done: true, at: 600 });
  });

  it('an exit forgets the session last data, so a clock step back cannot delay a later wait', async () => {
    const h = harness();
    h.advance(1000);
    h.emit('a');
    h.exit('a');
    h.setNow(500);
    const rec = h.track(h.quiet.wait('a', 300, 5000));
    h.emit('a');
    h.advance(300);
    await h.settle();
    expect(rec).toEqual({ done: true, at: 800 });
  });

  it('dispose unsubscribes', async () => {
    const h = harness();
    h.quiet.dispose();
    expect(h.unsubscribes()).toBe(1);
    expect(h.attached()).toBe(false);
  });
});
