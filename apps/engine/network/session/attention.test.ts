import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Directory } from '@conduit/protocol/network/directory';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createWorkerPresence } from './attention';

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
    show(true);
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
