import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Directory } from '@conduit/protocol/network/directory';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createWorkerPresence, SETTLE_MS } from './attention';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const settle = () => vi.advanceTimersByTimeAsync(SETTLE_MS);

it('remembers that it told a lead before restarting, then tells it once when its worker comes back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-presence-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'activity.sqlite');
  using db = new DatabaseSync(file);
  const from = { machine: randomUUID(), session: 'a' };
  const to = { machine: randomUUID(), session: 'b' };
  const leads = { kind: 'leads', from, to, state: 'active', lastActivity: 1 } as const;
  const links = [leads, { ...leads, task: randomUUID() }];
  const worker = {
    id: to.machine,
    owner: randomUUID(),
    name: 'Worker',
    system: 'linux',
    form: 'lite',
    version: '1',
    lastSeen: 1,
    remoteAccess: true,
    access: 'owner',
    agents: [],
  } as const;
  const tell = vi.fn(async () => null);
  const warn = vi.fn();
  let presence = createWorkerPresence(db, from.machine, tell, warn);
  function show(online: boolean) {
    const machines: Directory['machines'] = [{ ...worker, agents: [], online }];
    presence.update(machines, links);
  }
  show(true);
  show(false);
  show(false);
  await settle();
  await vi.waitFor(() =>
    expect(tell).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        from: to,
        to: from.session,
        text: expect.stringContaining('is offline'),
      }),
    ),
  );
  presence.close();
  db.close();
  using reopened = new DatabaseSync(file);
  presence = createWorkerPresence(reopened, from.machine, tell, warn);
  show(false);
  show(true);
  show(true);
  await settle();
  await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(2));
  expect(tell).toHaveBeenLastCalledWith(
    expect.objectContaining({
      from: to,
      to: from.session,
      text: expect.stringContaining('is back online'),
    }),
  );
  expect(warn).not.toHaveBeenCalled();
  presence.close();
});

it('tells the lead later when the notice could not be saved at first', async () => {
  using db = new DatabaseSync(':memory:');
  const from = { machine: 'lead-machine', session: 'lead' };
  const to = { machine: 'worker-machine', session: 'worker' };
  const link = { kind: 'leads', from, to, state: 'active', lastActivity: 1 } as const;
  const worker = {
    id: to.machine,
    owner: 'owner',
    name: 'Worker',
    system: 'linux',
    form: 'lite',
    version: '1',
    lastSeen: 1,
    remoteAccess: true,
    access: 'owner',
    agents: [],
    online: false,
  } as const;
  const tell = vi.fn(async () => null);
  const warn = vi.fn();
  const presence = createWorkerPresence(db, from.machine, tell, warn);
  // Refuses like a full disk does.
  db.exec(
    "CREATE TRIGGER full BEFORE INSERT ON worker_offline BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  presence.update([{ ...worker, agents: [] }], [link]);
  await settle();
  expect(warn).toHaveBeenCalledOnce();
  expect(tell).not.toHaveBeenCalled();
  // Other news meanwhile, which fails too, doesn't cancel the next try.
  expect(() => presence.update([{ ...worker, agents: [] }], [link])).toThrow('full');
  db.exec('DROP TRIGGER full');
  await settle();
  expect(tell).toHaveBeenCalledOnce();
  presence.close();
});

it('sends a notice queued mid-delivery and stops retrying once the lead has ended', async () => {
  using db = new DatabaseSync(':memory:');
  const from = { machine: 'lead-machine', session: 'lead' };
  const to = { machine: 'worker-machine', session: 'worker' };
  const link = { kind: 'leads', from, to, state: 'active', lastActivity: 1 } as const;
  const worker = {
    id: to.machine,
    owner: 'owner',
    name: 'Worker',
    system: 'linux',
    form: 'lite',
    version: '1',
    lastSeen: 1,
    remoteAccess: true,
    access: 'owner',
    agents: [],
  } as const;
  let finish!: () => void;
  const held = new Promise<null>((resolve) => {
    finish = () => resolve(null);
  });
  const tell = vi
    .fn<import('../tasks/agent-network').AgentPort['deliver']>(async () => 'session_ended')
    .mockImplementationOnce(() => held);
  const presence = createWorkerPresence(db, from.machine, tell, vi.fn());
  const show = (online: boolean) => presence.update([{ ...worker, agents: [], online }], [link]);
  try {
    show(false);
    await settle();
    show(true);
    await settle();
    expect(tell).toHaveBeenCalledOnce();
    finish();
    await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(2));
    expect(tell).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: expect.stringContaining('back online') }),
    );
    expect(db.prepare('SELECT id FROM worker_presence_notices').all()).toEqual([]);
    show(true);
    expect(tell).toHaveBeenCalledTimes(2);
  } finally {
    finish();
    presence.close();
  }
});

it('tells a lead once about a sleeping laptop that wakes for a second every minute', async () => {
  using db = new DatabaseSync(':memory:');
  const from = { machine: 'lead-machine', session: 'lead' };
  const to = { machine: 'worker-machine', session: 'worker' };
  const link = { kind: 'leads', from, to, state: 'active', lastActivity: 1 } as const;
  const worker = {
    id: to.machine,
    owner: 'owner',
    name: 'Worker',
    system: 'darwin',
    form: 'full',
    version: '1',
    lastSeen: 1,
    remoteAccess: true,
    access: 'owner',
  } as const;
  const tell = vi.fn<import('../tasks/agent-network').AgentPort['deliver']>(async () => null);
  const presence = createWorkerPresence(db, from.machine, tell, vi.fn());
  onTestFinished(() => presence.close());
  const show = (online: boolean) => presence.update([{ ...worker, agents: [], online }], [link]);
  const texts = () => tell.mock.calls.map(([message]) => message.text);

  show(true);
  await settle();
  show(false);
  await vi.advanceTimersByTimeAsync(3000);
  show(true);
  await settle();
  expect(texts()).toEqual([]);

  for (let minute = 0; minute < 5; minute++) {
    show(false);
    await vi.advanceTimersByTimeAsync(54_000);
    show(true);
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(texts()).toEqual([expect.stringContaining('is offline')]);

  await settle();
  expect(texts()).toEqual([
    expect.stringContaining('is offline'),
    expect.stringContaining('is back online'),
  ]);
});
