import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it, vi } from 'vitest';
import { createQuietThere } from './quiet-there';

const mac = '00000000-0000-4000-8000-00000000000b';
const pc = '00000000-0000-4000-8000-00000000000c';
const a = qualify(mac, 'one');
const b = qualify(pc, 'two');

function setup() {
  let now = 1_000;
  let timer: { fn: () => void; ms: number } | null = null;
  const changed = vi.fn();
  const needs = vi.fn();
  const there = createQuietThere({
    now: () => now,
    setTimer: (fn, ms) => {
      timer = { fn, ms };
      return timer;
    },
    clearTimer: () => {
      timer = null;
    },
    changed,
    needs,
  });
  const report = (windowId: number, sessions: object, machines = [mac]) =>
    there.report(windowId, { type: 'attention:quietThere', machines, sessions });
  return {
    there,
    changed,
    needs,
    report,
    last: () => changed.mock.lastCall?.[0],
    wait: () => timer?.ms,
    pass(ms: number) {
      now += ms;
      const due = timer;
      timer = null;
      due?.fn();
    },
  };
}

describe('quiet state of other machines, as the windows heard it', () => {
  it('hides only what every window that knows the machine says is quiet', () => {
    const t = setup();
    t.report(1, { [a]: 'muted' });
    expect(t.last()).toEqual({ [a]: 'muted' });
    t.report(2, {});
    expect(t.last()).toEqual({});
    t.report(2, { [b]: 'muted' }, [pc]);
    expect(t.last()).toEqual({ [a]: 'muted', [b]: 'muted' });
    t.report(2, { [a]: 50_000 });
    expect(t.last()).toEqual({ [a]: 50_000 });
    t.there.drop(2);
    expect(t.last()).toEqual({ [a]: 'muted' });
    t.there.drop(1);
    expect(t.last()).toEqual({});
  });

  it('ends a snooze by itself, looking at the clock every minute', () => {
    const t = setup();
    t.report(1, { [a]: 1_000 + 120_000 });
    expect(t.wait()).toBe(60_000);
    t.pass(60_000);
    expect(t.changed).toHaveBeenCalledOnce();
    // The computer slept.
    t.pass(3_600_000);
    expect(t.last()).toEqual({});
    expect(t.wait()).toBeUndefined();
  });

  it('skips the entries it cannot take, not the message, and keeps to its limits', () => {
    const t = setup();
    t.report(1, { [a]: 'muted', [b]: 'for ever', deploy: 'muted' }, [mac, 7 as never]);
    expect(t.last()).toEqual({ [a]: 'muted' });
    const many = Object.fromEntries(
      Array.from({ length: 1_500 }, (_, i) => [qualify(mac, `s${i}`), 'muted']),
    );
    t.report(1, many);
    expect(Object.keys(t.last())).toHaveLength(1_000);
    t.there.report(1, { type: 'attention:quietThere', sessions: 'x' });
    expect(Object.keys(t.last())).toHaveLength(1_000);
  });

  it('counts a message once that any window says needs you, until none says so', () => {
    const t = setup();
    const say = (windowId: number, ...needs: unknown[]) =>
      t.there.report(windowId, {
        type: 'attention:quietThere',
        machines: [mac],
        sessions: {},
        needs,
      });
    say(1, a, b, 'here', 7);
    expect(t.needs).toHaveBeenLastCalledWith([a, b]);
    say(2, a);
    say(1);
    expect(t.needs).toHaveBeenLastCalledWith([a]);
    t.there.drop(2);
    expect(t.needs).toHaveBeenLastCalledWith([]);
    expect(t.changed).not.toHaveBeenCalled();
  });
});
