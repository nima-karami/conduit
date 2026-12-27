import { expect, it, vi } from 'vitest';
import type { EnsureHello } from './ensure-server';
import { goBack } from './go-back';

const HELLO = { serverVersion: '0.86.0-preview.2', pid: 1 } as EnsureHello;
function world(o: {
  running?: boolean;
  hangs?: boolean;
  refuses?: string;
  stopsAfter?: number;
  returnsAt?: number;
  supervisorStays?: boolean;
}) {
  let now = 0;
  let stoppedAt = o.running ? Number.POSITIVE_INFINITY : 0;
  const up = () => now < stoppedAt || (o.returnsAt !== undefined && now >= o.returnsAt);
  const restore = vi.fn(() => ['sessions.json']);
  const restart = vi.fn(async () => {
    if (o.refuses) return o.refuses;
    stoppedAt = now + (o.stopsAfter ?? 1_000);
    return null;
  });
  const deps = {
    hello: async () => (up() && !o.hangs ? HELLO : null),
    // The supervisor outlives its engine a little.
    supervisorLive: async () => o.supervisorStays || up() || now < stoppedAt + 500,
    restart,
    restore,
    sleep: async (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
  return { deps, restore, restart, stopped: () => now >= stoppedAt + 500 };
}

it('stops the engine as an update does, and only then puts files back', async () => {
  const w = world({ running: true });
  w.restore.mockImplementation(() => {
    expect(w.stopped()).toBe(true);
    return ['sessions.json'];
  });
  const result = await goBack(w.deps);
  expect(result.ok).toBe(true);
  expect(result.lines.join(' ')).toContain('Put back from the backup: sessions.json.');
  expect(w.restart).toHaveBeenCalledTimes(1);
});

it('puts files back also when nothing runs any more', async () => {
  const w = world({});
  // Past the moment the fake supervisor takes to end.
  await w.deps.sleep(1_000);
  expect((await goBack(w.deps)).ok).toBe(true);
  expect(w.restart).not.toHaveBeenCalled();
  expect(w.restore).toHaveBeenCalledTimes(1);
});

it.each([
  ['the engine refuses', { running: true, refuses: 'not now' }, 'refused to stop: not now'],
  ['the engine does not answer', { running: true, hangs: true }, "doesn't answer"],
  ['the engine does not end', { running: true, stopsAfter: 60_000 }, "didn't stop"],
  ['its supervisor does not end', { running: true, supervisorStays: true }, "didn't stop"],
  ['an open app starts it again', { running: true, returnsAt: 4_000 }, 'still open'],
])('changes no file when %s', async (_name, options, said) => {
  const w = world(options);
  const result = await goBack(w.deps);
  expect(result.ok).toBe(false);
  expect(result.lines.join(' ')).toContain(said);
  expect(w.restore).not.toHaveBeenCalled();
});
