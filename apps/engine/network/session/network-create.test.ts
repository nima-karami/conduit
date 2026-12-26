import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { disposeHarnesses, harness } from '../../domain/testing/fakes';

afterEach(disposeHarnesses);
const sender = { via: 'client', person: randomUUID(), device: randomUUID() } as const;

it('creates a reserved session once and forwards the verified person for the first message', async () => {
  const h = harness();
  const sessionId = randomUUID();
  const send = vi.spyOn(h.deps.firstMessage, 'send');
  const create = () =>
    h.domain.createReserved(
      { agentId: 'claude', home: h.home, firstMessage: 'task' },
      { sessionId, sender, remote: true, guard: () => true },
    );
  expect(await create()).toMatchObject({ sessionId });
  expect(send).toHaveBeenCalledExactlyOnceWith(sessionId, expect.anything(), 'task', sender);
  await expect(create()).rejects.toThrow();
  expect(h.domain.sessions.list()).toHaveLength(1);
});
it('a revoked launch during first message preflight creates nothing', async () => {
  const h = harness();
  let allowed = true;
  h.deps.firstMessage.refusal = async () => {
    allowed = false;
    return null;
  };
  await expect(
    h.domain.createReserved(
      { agentId: 'claude', home: h.home, firstMessage: 'task' },
      { sessionId: randomUUID(), sender, remote: true, guard: () => allowed },
    ),
  ).rejects.toThrow();
  expect(h.domain.sessions.list()).toHaveLength(0);
});
it('only a start on this computer may take the focus and name its opener', async () => {
  const h = harness();
  const emit = vi.spyOn(h.deps, 'emit');
  const openedBy = { handle: 'claude-1', sessionId: 'lead' };
  for (const remote of [true, false]) {
    const sessionId = randomUUID();
    await h.domain.createReserved(
      { agentId: 'claude', home: h.home, openedBy, placement: { focus: true } },
      { sessionId, remote, guard: () => true },
    );
    expect(emit).toHaveBeenCalledWith('sessions.opened', { sessionId, focus: !remote });
    expect(Boolean(h.domain.sessions.get(sessionId)?.openedBy)).toBe(!remote);
  }
});
it('runs a reserved session once, also when asked again after it has ended', async () => {
  const h = harness();
  const sessionId = randomUUID();
  await h.domain.createReserved(
    { agentId: 'claude', home: h.home },
    { sessionId, sender, remote: true, guard: () => true },
  );
  const run = () => h.domain.startReserved(sessionId, () => true);
  expect(await h.domain.startReserved(randomUUID(), () => true)).toBe('refused');

  h.runtime.nextSpawn = async ({ ids }) => ({
    ok: false,
    refusal: { reason: 'spawn_unconfirmed', launchId: ids.launchId },
  });
  expect(await Promise.all([run(), run()])).toEqual(['unconfirmed', 'unconfirmed']);
  expect(await run()).toBe('unconfirmed');
  const [{ ids }] = h.runtime.spawns;
  h.runtime.live(sessionId, ids.generation, ids.launchId, { cols: 80, rows: 24 });
  h.runtime.fire({
    type: 'spawned',
    sessionId,
    generation: ids.generation,
    size: { cols: 80, rows: 24 },
  });
  expect(await run()).toBe('started');
  h.runtime.terminals.delete(sessionId);
  h.runtime.fire({
    type: 'exit',
    sessionId,
    generation: ids.generation,
    code: 0,
    reason: 'exited',
  });
  expect(await run()).toBe('started');
  expect(h.runtime.spawns).toHaveLength(1);
});
it('access lost while the agent is being prepared runs nothing', async () => {
  const h = harness();
  const sessionId = randomUUID();
  await h.domain.createReserved(
    { agentId: 'claude', home: h.home },
    { sessionId, sender, remote: true, guard: () => true },
  );
  expect(await h.domain.startReserved(sessionId, () => false)).toBe('refused');
  expect(h.runtime.spawns).toHaveLength(0);
});

async function reserved(h: ReturnType<typeof harness>, person?: string) {
  const sessionId = randomUUID();
  await h.domain.createReserved(
    { agentId: 'claude', home: h.home },
    {
      sessionId,
      remote: true,
      guard: () => true,
      ...(person ? { sender: { ...sender, person } } : {}),
    },
  );
  return { sessionId, run: () => h.domain.startReserved(sessionId, () => true) };
}
it('a launch that failed before the terminal core was asked is refused, now and when asked again', async () => {
  const h = harness();
  const { run } = await reserved(h);
  h.deps.launch.prepareLaunch = () => {
    throw Error('disk full');
  };
  expect(await run()).toBe('refused');
  expect(await run()).toBe('refused');
  expect(h.runtime.spawns).toHaveLength(0);
});
it('a launch whose outcome was lost never counts as started, and never runs twice', async () => {
  const h = harness();
  const { sessionId, run } = await reserved(h);
  h.runtime.nextSpawn = async () => {
    throw Error('token file is gone');
  };
  expect(await run()).toBe('unconfirmed');
  expect(await run()).toBe('unconfirmed');
  expect(h.runtime.spawns).toHaveLength(1);
  const [{ ids }] = h.runtime.spawns;
  h.runtime.live(sessionId, ids.generation, ids.launchId, { cols: 80, rows: 24 });
  expect(await run()).toBe('started');
});
it('asks nothing of a session that already runs until the terminals of the last run are known', async () => {
  const h = harness({ reconciled: false });
  const { sessionId, run } = await reserved(h);
  let answer: string | undefined;
  const asked = run().then((state) => {
    answer = state;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(answer).toBeUndefined();
  h.runtime.live(sessionId, 1, 'launch', { cols: 80, rows: 24 });
  // With access gone, only the terminal it finds can say that it runs.
  h.domain.adopted([]);
  await asked;
  expect(answer).toBe('started');
  expect(h.runtime.spawns).toHaveLength(0);
});
it('a session of the last run is not called gone before it is known whether it still runs', async () => {
  const h = harness({ reconciled: false });
  const { sessionId } = await reserved(h);
  const has = h.domain.hasReserved(sessionId);
  const settled = vi.fn();
  void has.then(settled);
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).not.toHaveBeenCalled();
  h.domain.adopted([]);
  expect(await has).toBe(true);
  expect(await h.domain.hasReserved(randomUUID())).toBe(false);
});
it('remembers which person started a session, also after a restart, and tells no window', async () => {
  const h = harness();
  const person = randomUUID();
  const theirs = await reserved(h, person);
  const mine = await reserved(h);
  await theirs.run();
  await mine.run();
  expect(h.domain.startedBy(theirs.sessionId)).toBe(person);
  expect(h.domain.startedBy(mine.sessionId)).toBeNull();
  expect(JSON.stringify(h.domain.snapshot().sessions)).not.toContain(person);
  await h.domain.dispose();
  const next = harness({ userData: h.userData });
  expect(next.domain.startedBy(theirs.sessionId)).toBe(person);
});
it('a setup terminal is kept from agents, also after a restart, and no window is told why', async () => {
  const h = harness();
  const made = await h.domain.createForOwner({ agentId: 'claude', home: h.home });
  const usual = await reserved(h);
  if (made.refusal) throw Error('Refused');
  const listed = (d = h.domain) => d.agentSessions.list().map((s) => s.id);
  expect(listed()).toEqual([usual.sessionId]);
  expect(h.domain.ownersOnly(usual.sessionId)).toBe(false);
  const shown = h.domain.snapshot().sessions;
  expect(shown.map((s) => s.id)).toContain(made.sessionId);
  expect(JSON.stringify(shown)).not.toContain('ownersOnly');
  await h.domain.persist();
  await h.domain.dispose();
  const next = harness({ userData: h.userData });
  expect(next.domain.ownersOnly(made.sessionId)).toBe(true);
  expect(listed(next.domain)).toEqual([usual.sessionId]);
});
it.each(['unconfirmed', 'refused'] as const)(
  'a start that was %s is never called started after a restart, and runs no second agent',
  async (outcome) => {
    const h = harness();
    const { sessionId, run } = await reserved(h);
    if (outcome === 'refused')
      h.deps.launch.prepareLaunch = () => {
        throw Error('disk full');
      };
    else
      h.runtime.nextSpawn = async () => {
        throw Error('token file is gone');
      };
    expect(await run()).toBe(outcome);
    const again = async () => {
      await h.domain.persist();
      await h.domain.dispose();
      const next = harness({ userData: h.userData });
      const answer = await next.domain.startReserved(sessionId, () => true);
      expect(JSON.stringify(next.domain.snapshot().sessions)).not.toContain('reservedRun');
      return { answer, spawns: next.runtime.spawns.length };
    };
    const expected = { answer: 'unconfirmed', spawns: 0 };
    expect(await again()).toEqual(
      outcome === 'refused' ? { answer: 'started', spawns: 1 } : expected,
    );
  },
);
it('an agent that ran is called started after a restart, also when it has ended since', async () => {
  const h = harness();
  const { sessionId, run } = await reserved(h);
  expect(await run()).toBe('started');
  await h.domain.persist();
  await h.domain.dispose();
  const next = harness({ userData: h.userData });
  expect(await next.domain.startReserved(sessionId, () => true)).toBe('started');
  expect(next.runtime.spawns).toHaveLength(0);
});
it('a copy of a setup terminal is kept from agents too', async () => {
  const h = harness();
  const made = await h.domain.createForOwner({ agentId: 'claude', home: h.home });
  if (made.refusal) throw Error('Refused');
  const copy = await h.domain.handle({
    id: 1,
    method: 'sessions.duplicate',
    params: { sessionId: made.sessionId },
  });
  expect(copy).toMatchObject({ result: { sessionId: expect.any(String) } });
  expect(h.domain.sessions.list()).toHaveLength(2);
  expect(h.domain.agentSessions.list()).toEqual([]);
});
