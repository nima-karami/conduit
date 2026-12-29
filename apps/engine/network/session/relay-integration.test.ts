import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { terminalDown } from '@conduit/protocol/network/channel-messages';
import { startTwoEngines, type TestEngine } from '@conduit/test-support/network/two-engines';
import { expect, it, type TestContext, vi } from 'vitest';
import { createSizeArbiter } from '../../runtime/size-owner';
import { createDesk } from './desk';
import { createSessionHost } from './host';

import { createMachineSettings } from './machine-settings';

async function setUp(onTestFinished: TestContext['onTestFinished']) {
  const { cloud, client, owner, engines, close } = await startTwoEngines();
  const dir = mkdtempSync(join(tmpdir(), 'relay-integration-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const databases: DatabaseSync[] = [];
  const relays: ReturnType<typeof createSessionHost>[] = [];
  onTestFinished(async () => {
    await Promise.all(relays.map((r) => r.close()));
    await close();
    for (const db of databases) db.close();
  });
  async function host({ device, connect, api }: TestEngine) {
    const machine = device.id;
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    const settings = createMachineSettings({
      file: join(dir, `${machine}.json`),
      owner: () => owner.id,
      name: machine,
      startsWithComputer: null,
      changed: () => relay.settingsChanged(),
    });
    const input = vi.fn(() => true);
    const apply = vi.fn();
    const sizeOwner = createSizeArbiter({
      enrolled: true,
      announce: vi.fn(),
      apply,
      currentSize: () => ({ cols: 80, rows: 24 }),
      now: Date.now,
      after(fn, ms) {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
    });
    const relay = createSessionHost({
      db,
      owner: owner.id,
      machine,
      issuer: cloud.origin,
      keys: async () => cloud.cloudKeys,
      cloud: api,
      connect,
      settings,
      reportRefused: vi.fn(),
      input,
      sizeOwner,
      form: 'full',
      version: '1',
      desk: createDesk(),
      here: vi.fn(),
      ended: async () => null,
      running: () => null,
      onOutput: () => () => {},
      observe: async () => ({ firstPaint: machine, size: { cols: 80, rows: 24 }, close: vi.fn() }),
      agents: () => [],
      remoteAsks: () => 0,
      sessions: () => [
        {
          id: 'abc',
          name: 'Session',
          harness: 'other',
          state: 'idle',
          space: null,
          openedBy: null,
          lastActivity: 0,
        },
      ],
      connections: () => [],
      reported: () => {},
      activeTask: () => false,
      ownersOnly: () => false,
      dropped: vi.fn(),
      resolve: vi.fn(),
      open: vi.fn(),
      ownPort: vi.fn(),
      signedOut: vi.fn(),
    });
    relays.push(relay);
    return { machine, input, apply, peer: relay.peer, access: relay.access, db, relay };
  }
  return { cloud, client, owner, engines, host };
}

it('routes an encrypted terminal to the right engine and keeps the other one usable during a disconnect', async ({
  onTestFinished,
}) => {
  const wall = Date.now;
  let offset = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => wall() + offset);
  onTestFinished(() => clock.mockRestore());
  const { cloud, client, owner, engines, host } = await setUp(onTestFinished);
  async function ready(engine: TestEngine) {
    const made = await host(engine);
    const { access, peer } = made;
    await vi.waitFor(
      () => {
        expect(peer.state()).toBe('online');
        expect(access.revoked(client.device)).toBe(false);
      },
      { timeout: 10000 },
    );
    return made;
  }
  const [a, b] = await Promise.all(engines.map(ready));
  async function attach(machine: string) {
    const channel = await client.open(machine, 'terminal', 'abc');
    const replies: ReturnType<typeof terminalDown.parse>[] = [];
    channel.onMessage((body) => {
      replies.push(terminalDown.parse(JSON.parse(body)));
    });
    await channel.send(JSON.stringify({ t: 'attach', cols: 90, rows: 30 }));
    await vi.waitFor(
      () => expect(replies).toContainEqual({ t: 'control', person: owner.id, you: true }),
      { timeout: 5000 },
    );
    expect(replies[0]).toMatchObject({ t: 'snapshot', data: expect.stringContaining(machine) });
    return channel;
  }
  offset = 3600000;
  const revoked = a.access.revoked(client.device);
  offset = 0;
  expect.soft(revoked).toBe(false);
  const rpc = await client.open(a.machine, 'rpc', 'workbench');
  const replies: unknown[] = [];
  rpc.onMessage((body) => {
    replies.push(JSON.parse(body));
  });
  const id = randomUUID();
  await rpc.send(JSON.stringify({ id, call: 'machine.settings', args: [] }));
  expect(replies).toContainEqual({
    id,
    ok: true,
    value: {
      ok: true,
      value: { name: a.machine, startsWithComputer: null, remoteAccess: true, update: null },
    },
  });
  rpc.close();
  const first = await attach(a.machine);
  const second = await attach(b.machine);
  const lost = new Promise((resolve) => first.onClose(resolve));
  cloud.goOffline(a.machine);
  expect(await lost).toBe('machine_offline');
  await second.send(JSON.stringify({ t: 'input', data: 'test' }));
  expect(a.input).not.toHaveBeenCalled();
  expect(b.input).toHaveBeenCalledTimes(1);
  expect(b.apply).toHaveBeenCalledWith('abc', { cols: 90, rows: 30 });
  cloud.goOnline(a.machine);
  await vi.waitFor(() => expect(a.peer.state()).toBe('online'), { timeout: 15000 });
  const back = await attach(a.machine);
  await back.send(JSON.stringify({ t: 'input', data: 'returned' }));
  expect(a.input).toHaveBeenCalledTimes(1);
  const visitor = cloud.person('Visitor');
  cloud.addMember(owner.network, visitor.id);
  const guest = cloud.connect(await cloud.device(visitor.id, 'client'));
  const grant = (session: string) => ({
    by: owner.id,
    network: owner.network,
    to: visitor.id,
    agentsToo: false,
    level: 'view' as const,
    on: { kind: 'session' as const, machine: b.machine, session },
  });
  cloud.setGrants([grant('abc'), grant('other')]);
  await vi.waitFor(
    () => {
      expect(guest.state()).toBe('online');
      expect(
        b.access.decide(
          { via: 'client', device: guest.device, person: visitor.id },
          'view',
          grant('abc').on,
        ).ok,
      ).toBe(true);
    },
    { timeout: 10000 },
  );
  const watching = await guest.open(b.machine, 'terminal', 'abc');
  const seen = vi.fn();
  watching.onMessage((text) => {
    seen(terminalDown.parse(JSON.parse(text)));
  });
  await watching.send(JSON.stringify({ t: 'attach', cols: 90, rows: 30 }));
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({ t: 'snapshot' }));
  const ended = vi.fn();
  watching.onClose(ended);
  const revokedAt = performance.now();
  // The second grant keeps the peer online, so only the Engine can end this stream.
  cloud.setGrants([grant('other')]);
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce(), { timeout: 5000, interval: 10 });
  expect(performance.now() - revokedAt).toBeLessThanOrEqual(5000);
  await second.send(JSON.stringify({ t: 'input', data: 'still here' }));
  expect(b.input).toHaveBeenCalledTimes(2);
  const office = await client.open(b.machine, 'rpc', 'workbench');
  const answers: unknown[] = [];
  office.onMessage((body) => {
    answers.push(JSON.parse(body));
  });
  const gone = new Promise((resolve) => office.onClose(resolve));
  const off = randomUUID();
  const change = { set: 'remoteAccess', to: false };
  // The person sees that it worked, and only then the machine is gone.
  await office
    .send(JSON.stringify({ id: off, call: 'machine.change', args: [change] }))
    .catch(() => {});
  expect(await gone).toBe('remote_off');
  expect(answers).toMatchObject([{ id: off, ok: true, value: { value: { remoteAccess: false } } }]);
  await expect(second.send(JSON.stringify({ t: 'input', data: 'too late' }))).rejects.toThrow();
  expect(b.input).toHaveBeenCalledTimes(2);
  back.close();
  await vi.waitFor(
    () =>
      expect(cloud.activity).toContainEqual(
        expect.objectContaining({
          machine: b.machine,
          session: 'abc',
          who: owner.id,
          what: 'control-ended',
        }),
      ),
    5000,
  );
  await b.relay.close();
  second.close();
}, 45000);

it('answers what arrives before the first access list does', async ({ onTestFinished }) => {
  const { client, engines, host } = await setUp(onTestFinished);
  const listed = Promise.withResolvers<void>();
  const { api } = engines[0];
  const { machine, peer, access } = await host({
    ...engines[0],
    api: {
      ...api,
      async call(...request: Parameters<typeof api.call>) {
        const answer = await api.call(...request);
        if (request[0] === 'POST heartbeat') await listed.promise;
        return answer;
      },
    } as typeof api,
  });
  await vi.waitFor(() => expect(peer.state()).toBe('online'), { timeout: 10000 });
  const rpc = await client.open(machine, 'rpc', 'workbench');
  const replies: unknown[] = [];
  rpc.onMessage((body) => {
    replies.push(JSON.parse(body));
  });
  const id = randomUUID();
  const sent = rpc.send(JSON.stringify({ id, call: 'machine.settings', args: [] }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(replies).toEqual([]);
  expect(access.revoked(client.device)).toBe(true);
  listed.resolve();
  await vi.waitFor(() => expect(replies).toMatchObject([{ id, ok: true }]), { timeout: 3000 });
  await sent;
}, 20000);
