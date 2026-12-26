import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createActivity } from './activity';

it('retries control changes in order with stable ids across restart and never logs owner launches', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const db = new DatabaseSync(':memory:');
  const owner = randomUUID(),
    who = randomUUID(),
    machine = randomUUID();
  const send = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: 'cloud_unreachable' })
    .mockResolvedValue({ ok: true, value: undefined });
  let activity = createActivity(db, machine, owner, send);
  onTestFinished(() => {
    activity.close();
    db.close();
    vi.useRealTimers();
  });
  activity.record('abc', owner, 'session-started');
  activity.record('abc', who, 'control-given');
  activity.record('abc', who, 'control-ended');
  await vi.advanceTimersByTimeAsync(400);
  expect(send).toHaveBeenCalledTimes(1);
  const first = send.mock.calls[0][0];
  expect(first).toEqual({ id: expect.any(String), who, session: 'abc', what: 'control-given' });
  activity.close();
  activity = createActivity(db, randomUUID(), owner, send);
  await vi.advanceTimersByTimeAsync(120000);
  expect(send).toHaveBeenCalledTimes(1);
  activity.close();
  activity = createActivity(db, machine, owner, send);
  await vi.advanceTimersByTimeAsync(120000);
  expect(send.mock.calls.map(([body]) => body)).toEqual([
    first,
    first,
    { ...first, id: expect.any(String), what: 'control-ended' },
  ]);
});

it('a rejected event cannot loop or block later control changes', async ({ onTestFinished }) => {
  vi.useFakeTimers();
  const db = new DatabaseSync(':memory:');
  const owner = randomUUID(),
    machine = randomUUID();
  const send = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: 'no_access' })
    .mockResolvedValue({ ok: true, value: {} });
  const activity = createActivity(db, machine, owner, send);
  onTestFinished(() => {
    activity.close();
    db.close();
    vi.useRealTimers();
  });
  activity.record('abc', randomUUID(), 'control-ended');
  activity.record('abc', owner, 'control-given');
  await vi.advanceTimersByTimeAsync(180000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].what).toBe('control-given');
  expect(vi.getTimerCount()).toBe(0);
});

it('says a session was started once the Cloud has heard of it, and gives up if it never does', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const db = new DatabaseSync(':memory:');
  let known = false;
  const send = vi.fn(async (_event: { session: string }) =>
    known ? { ok: true as const, value: {} } : { ok: false as const, error: 'no_access' as const },
  );
  const activity = createActivity(db, randomUUID(), randomUUID(), send);
  onTestFinished(() => {
    activity.close();
    db.close();
    vi.useRealTimers();
  });
  const left = () => db.prepare('SELECT session,rejected FROM engine_activity').all();
  activity.record('new', randomUUID(), 'session-started');
  await vi.advanceTimersByTimeAsync(5000);
  known = true;
  await vi.advanceTimersByTimeAsync(5000);
  expect(left()).toEqual([]);
  known = false;
  activity.record('gone', randomUUID(), 'session-started');
  await vi.advanceTimersByTimeAsync(180000);
  expect(left()).toEqual([{ session: 'gone', rejected: 'no_access' }]);
  expect(vi.getTimerCount()).toBe(0);
});

it('a storage fault does not block control and retries the same activity from memory', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const db = new DatabaseSync(':memory:');
  const send = vi.fn().mockResolvedValue({ ok: true, value: {} });
  const fault = vi.fn();
  const activity = createActivity(db, randomUUID(), randomUUID(), send, fault);
  onTestFinished(() => {
    activity.close();
    db.close();
    vi.useRealTimers();
  });
  db.exec(
    "CREATE TRIGGER full BEFORE INSERT ON engine_activity BEGIN SELECT RAISE(ABORT,'full'); END",
  );
  expect(() => activity.record('abc', randomUUID(), 'control-given')).not.toThrow();
  expect(fault).toHaveBeenCalled();
  db.exec('DROP TRIGGER full');
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenCalledOnce();
});

function pretendCloud(known: (session: string) => boolean) {
  vi.useFakeTimers();
  const db = new DatabaseSync(':memory:');
  const send = vi.fn(async (event: Parameters<Parameters<typeof createActivity>[3]>[0]) =>
    known(event.session)
      ? { ok: true as const, value: {} }
      : { ok: false as const, error: 'no_access' as const },
  );
  const owner = randomUUID();
  const activity = createActivity(db, randomUUID(), owner, send);
  onTestFinished(() => {
    activity.close();
    db.close();
    vi.useRealTimers();
  });
  const sent = (session: string) =>
    send.mock.calls.map(([event]) => event).filter((event) => event.session === session);
  const rejected = () =>
    db.prepare('SELECT session FROM engine_activity WHERE rejected IS NOT NULL').all();
  return { activity, send, sent, rejected, owner };
}
it('an entry the Cloud refuses for now holds up only its own session', async () => {
  const known = new Set(['abc']);
  const c = pretendCloud((session) => known.has(session));
  for (const session of ['short-1', 'short-2', 'short-3'])
    c.activity.record(session, randomUUID(), 'session-started');
  await vi.advanceTimersByTimeAsync(1000);
  // Also what comes while the others wait.
  c.activity.record('abc', randomUUID(), 'control-given');
  c.activity.record('short-3', randomUUID(), 'control-given');
  await vi.advanceTimersByTimeAsync(100);
  expect(c.sent('abc')).toHaveLength(1);
  expect(c.sent('short-3').map((event) => event.what)).toEqual(['session-started']);
  known.add('short-3');
  await vi.advanceTimersByTimeAsync(5000);
  expect(c.sent('short-3').slice(-2)).toMatchObject([
    { what: 'session-started' },
    { what: 'control-given' },
  ]);
  await vi.advanceTimersByTimeAsync(60_000);
  // Each has all of its own tries.
  expect(c.sent('short-1')).toHaveLength(15);
  expect(c.sent('short-2')).toHaveLength(15);
  expect(c.rejected()).toEqual([{ session: 'short-1' }, { session: 'short-2' }]);
  expect(vi.getTimerCount()).toBe(0);
});
it('starts and stops have an id of their session, so telling them again adds nothing', async () => {
  const c = pretendCloud(() => true);
  const who = randomUUID();
  for (let i = 0; i < 2; i++) {
    c.activity.record('abc', who, 'session-started');
    c.activity.record('abc', c.owner, 'session-stopped');
    c.activity.record('abc', who, 'control-given');
    await vi.advanceTimersByTimeAsync(100);
  }
  c.activity.record('other', who, 'session-started');
  await vi.advanceTimersByTimeAsync(100);
  const ids = (what: string) =>
    new Set(c.sent('abc').flatMap((event) => (event.what === what ? [event.id] : [])));
  expect(ids('session-started').size).toBe(1);
  expect(ids('session-stopped').size).toBe(1);
  expect(ids('control-given').size).toBe(2);
  expect(ids('session-started')).not.toEqual(ids('session-stopped'));
  expect(ids('session-started')).not.toContain(c.sent('other')[0].id);
});
