import { randomUUID } from 'node:crypto';
import { heartbeat } from '@conduit/protocol/network/cloud-api';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHeartbeat, heartbeatPages } from './heartbeat';

const machine = {
  name: 'Tower',
  form: 'lite',
  version: '1',
  agents: [],
  remoteAccess: true,
} as const;
it('a session name is never taken from a prompt or a path, and every harness fits across pages', () => {
  const sessions = Array.from({ length: 1201 }, (_, index) => ({
    id: `s${index}`,
    name: index ? 'a\0b' : '',
    prompt: 'private input',
    cwd: '/private/path',
    harness: 'other',
    state: 'idle' as const,
    space: null,
    controller: null,
    openedBy: null,
    lastActivity: 12,
  }));
  const pages = heartbeatPages({ ...machine, agents: [] }, sessions, []);
  expect(pages.map((x) => x.sessions.length)).toEqual([500, 500]);
  expect(pages.map((x) => x.last)).toEqual([false, true]);
  expect(new Set(pages.map((x) => x.report)).size).toBe(1);
  expect(pages[0].sessions[0]).toMatchObject({ session: 's0', title: 'Session', harness: 'other' });
  expect(pages[0].sessions[1].title).toBe('a b');
  expect(JSON.stringify(pages)).not.toContain('private');
  for (const page of pages) expect(heartbeat.safeParse(page).success).toBe(true);
});
it('says how many turns a session has finished, and nothing else about them', () => {
  const session = {
    id: 's1',
    name: 'Build',
    harness: 'other',
    state: 'idle' as const,
    space: null,
    controller: null,
    openedBy: null,
    lastActivity: 12,
    turns: 3,
    finishedMessage: 'private answer',
  };
  const [page] = heartbeatPages({ ...machine, agents: [] }, [session], []);
  expect(page.sessions[0].turns).toBe(3);
  expect(JSON.stringify(page)).not.toContain('private');
});
it('ends the prior report even if the last session has closed', () => {
  expect(heartbeatPages({ ...machine, agents: [] }, [], [])).toMatchObject([
    { last: true, sessions: [] },
  ]);
});
it('keeps active sessions ahead of ended sessions and drops the oldest over 1000', () => {
  const sessions = Array.from({ length: 1002 }, (_, i) => ({
    id: 's' + i,
    name: 'test',
    harness: 'other',
    state: i === 0 ? ('working' as const) : ('ended' as const),
    space: null,
    controller: null,
    openedBy: null,
    lastActivity: i,
  }));
  const ids = heartbeatPages({ ...machine, agents: [] }, sessions, []).flatMap((p) =>
    p.sessions.map((row) => row.session),
  );
  expect(ids).toHaveLength(1000);
  expect(ids.slice(0, 2)).toEqual(['s0', 's1001']);
  expect(ids.at(-1)).toBe('s3');
});

describe('when the machine reports', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(1);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  function setup() {
    const answers: ((ok: boolean, error: string) => void)[] = [];
    const refused = vi.fn();
    const call = vi.fn(
      (_route: string, _request: { signal: AbortSignal }) =>
        new Promise((resolve) =>
          answers.push((ok, error) =>
            resolve(ok ? { ok, value: { snapshot: '' } } : { ok, error }),
          ),
        ),
    );
    const apply = vi.fn(async () => ({ ok: true }));
    const beat = createHeartbeat(
      { call } as never,
      { apply } as never,
      () => heartbeatPages({ ...machine, agents: [] }, [], []),
      () => {},
      refused,
    );
    onTestFinished(() => beat.close());
    const answer = async (ok = true, error = 'cloud_unreachable') => {
      answers.shift()?.(ok, error);
      await vi.advanceTimersByTimeAsync(0);
    };
    return { beat, call, answer, refused };
  }
  it('new access is asked for at once, and an ordinary change is reported a second later', async () => {
    const { beat, call, answer } = setup();
    void beat.start();
    await answer();
    beat.changed();
    await vi.advanceTimersByTimeAsync(999);
    expect(call).toHaveBeenCalledTimes(1);
    beat.accessChanged();
    expect(call).toHaveBeenCalledTimes(2);
    await answer();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('access that changes during a report is asked for as soon as that ends', async () => {
    const { beat, call, answer } = setup();
    void beat.start();
    beat.accessChanged();
    expect(call).toHaveBeenCalledTimes(1);
    await answer();
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('changed access is tried once while reports fail, and does not shorten the next pause', async () => {
    const { beat, call, answer } = setup();
    void beat.start();
    await answer(false);
    beat.accessChanged();
    expect(call).toHaveBeenCalledTimes(2);
    await answer(false);
    await vi.advanceTimersByTimeAsync(1999);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(3);
  });
  it('a line that is back ends the pause, and pauses start short again', async () => {
    const { beat, call, answer } = setup();
    void beat.start();
    for (const pause of [1000, 2000, 4000, 8000, 8000]) {
      await answer(false);
      await vi.advanceTimersByTimeAsync(pause - 1);
      const before = call.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      expect(call).toHaveBeenCalledTimes(before + 1);
    }
    await answer(false);
    beat.online();
    expect(call).toHaveBeenCalledTimes(7);
    await answer(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(call).toHaveBeenCalledTimes(8);
  });
  it.each([true, false])('a line that is back during a report brings one more: %s', async (ok) => {
    const { beat, call, answer } = setup();
    void beat.start();
    beat.online();
    beat.online();
    await answer(ok);
    expect(call).toHaveBeenCalledTimes(2);
    await answer();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('says once when it cannot build the report locally', async () => {
    const refused = vi.fn();
    const beat = createHeartbeat(
      {} as never,
      {} as never,
      () => {
        throw new Error('private path');
      },
      () => {},
      refused,
    );
    onTestFinished(() => beat.close());
    await beat.start();
    await beat.start();
    expect(refused.mock.calls).toEqual([['read_failed']]);
  });

  it('says why a report was refused, at most once a minute, and not that the Cloud is away', async () => {
    const { beat, answer, refused } = setup();
    void beat.start();
    await answer(false);
    expect(refused).not.toHaveBeenCalled();
    const again = async (error: string) => {
      beat.accessChanged();
      await answer(false, error);
    };
    await again('invalid');
    await again('limit');
    expect(refused.mock.calls).toEqual([['invalid']]);
    beat.accessChanged();
    await vi.advanceTimersByTimeAsync(59_999);
    beat.close();
    expect(refused).toHaveBeenCalledOnce();
  });
  it('a report without an answer is given up after 10 seconds', async () => {
    const { beat, call } = setup();
    void beat.start();
    await vi.advanceTimersByTimeAsync(9999);
    expect(call.mock.calls[0][1].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    // By that name the log tells it from a stop.
    expect(call.mock.calls[0][1].signal.reason.name).toBe('TimeoutError');
    await vi.advanceTimersByTimeAsync(1000);
    expect(call).toHaveBeenCalledTimes(2);
  });
});

it('says once for all sessions of a space who may see them, and nothing for the others', () => {
  const [bob, carol, shop] = [randomUUID(), randomUUID(), randomUUID()];
  const session = (id: string, space: string | null, agreed?: string[]) => ({
    id,
    name: 'test',
    harness: 'other',
    state: 'idle' as const,
    space,
    controller: null,
    openedBy: null,
    lastActivity: 1,
    agreed,
  });
  const sessions = [
    session('a', shop, [bob, carol]),
    session('b', shop, [carol, bob]),
    session('c', shop, [bob]),
    session('d', shop, []),
    session('e', null, [bob]),
  ];
  const [page] = heartbeatPages({ ...machine, agents: [] }, sessions, []);
  expect(page.agreed).toEqual([
    { people: [bob, carol].sort(), sessions: ['a', 'b'] },
    { people: [bob], sessions: ['c'] },
  ]);
});

it('carries the counts of waiting questions, within what the Cloud takes', () => {
  const session = {
    id: 's1',
    name: 'Build',
    harness: 'other',
    state: 'needs_you' as const,
    space: null,
    controller: null,
    openedBy: null,
    lastActivity: 12,
    asks: 1001,
  };
  const [page] = heartbeatPages({ ...machine, agents: [], asks: 2 }, [session], []);
  expect(page.machine.asks).toBe(2);
  expect(page.sessions[0].asks).toBe(1000);
});
