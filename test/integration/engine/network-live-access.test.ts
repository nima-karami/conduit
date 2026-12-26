import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Channel } from '@conduit/protocol/network/channel';
import { terminalDown, type terminalUp } from '@conduit/protocol/network/channel-messages';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { enrollEngine, startLiveNetworkCloud, unwrap } from './live-network-cloud';
import { agentOf, soon, startNetworkEngine, workbench } from './network-engine';

const withinFiveSeconds = { timeout: 5000, interval: 25 };

async function openTerminal(peer: NetworkPeer, machine: string, session: string) {
  const terminal = await peer.open(machine, 'terminal', session);
  const messages: z.infer<typeof terminalDown>[] = [];
  const closed = vi.fn(() => performance.now());
  terminal.onMessage((body) => {
    messages.push(terminalDown.parse(JSON.parse(body)));
  });
  terminal.onClose(closed);
  await say(terminal, { t: 'attach', cols: 80, rows: 24 });
  await vi.waitFor(
    () => expect(messages).toContainEqual(expect.objectContaining({ t: 'snapshot' })),
    soon,
  );
  return { terminal, messages, closed };
}

const say = (terminal: Channel, frame: z.infer<typeof terminalUp>) =>
  terminal.send(JSON.stringify(frame));

it('applies space View and direct Control, then closes open views on person, device and machine removal', async () => {
  const { origin, user, beforeClose } = await startLiveNetworkCloud();
  const alice = await user('Alice');
  const sam = await user('Sam');
  const net = { id: alice.network };
  const primary = await startNetworkEngine(origin, { listen: true });
  const another = await startNetworkEngine(origin, { listen: true });
  const guestEngine = await startNetworkEngine(origin, { listen: true });
  for (const engine of [primary, another, guestEngine]) beforeClose(engine.stop);
  const home = await enrollEngine(primary, origin, alice.api);
  const away = await enrollEngine(another, origin, alice.api);
  const guestMachine = await enrollEngine(guestEngine, origin, sam.api);
  const agent = await agentOf(primary);
  const privateAgent = await agentOf(primary);
  const session = agent.session;
  const guestAgent = await agentOf(guestEngine);
  const address = `${session}@${home}`;
  const remoteSession = { session_id: session, machine_id: home, handle: address };
  const listed = () => guestAgent.call('list_sessions', {});
  const read = () => guestAgent.call('read_screen', { session: address });
  const type = () => guestAgent.call('send_input', { session: address, text: 'guest agent input' });

  const role = unwrap(await alice.api.call('GET networks/:id/roles', { params: net })).find(
    ({ name }) => name === 'Member',
  );
  if (!role) throw Error('Missing Member role');
  const roleId = role.id;
  async function admit(api: CloudCaller) {
    const { url } = unwrap(
      await alice.api.call('POST networks/:id/invites', {
        params: net,
        body: { role: roleId, email: sam.email, shares: [] },
      }),
    );
    const token = new URL(url).pathname.split('/').at(-1);
    if (!token) throw Error('Missing invitation token');
    expect(
      unwrap(
        await api.call('POST invites/:token/answer', {
          params: { token },
          body: { accept: true },
        }),
      ),
    ).toMatchObject({ network: alice.network, waiting: false });
  }
  await admit(sam.api);
  unwrap(
    await sam.api.call('POST networks/:id/machines', {
      params: net,
      body: { machines: [guestMachine] },
    }),
  );
  const space = unwrap(
    await alice.api.call('POST spaces', { body: { network: alice.network, name: 'Shared shop' } }),
  );
  unwrap(
    await alice.api.call('PUT spaces/:id/people', {
      params: { id: space.id },
      body: { people: [sam.id] },
    }),
  );
  await vi.waitFor(async () => {
    expect(unwrap(await alice.api.call('GET directory')).sessions).toContainEqual(
      expect.objectContaining({ machine: home, session }),
    );
  }, soon);
  unwrap(
    await alice.api.call('PUT spaces/:id/sessions', {
      params: { id: space.id },
      body: { machine: home, session, in: true, people: [sam.id] },
    }),
  );
  const access = async (api: CloudCaller, level: 'view' | 'control' | 'owner') => {
    await vi.waitFor(async () => {
      expect(unwrap(await api.call('GET directory')).sessions).toContainEqual(
        expect.objectContaining({ machine: home, session, access: level }),
      );
    }, soon);
  };
  await access(sam.api, 'view');
  const guestPeer = sam.connect();
  await vi.waitFor(() => expect(guestPeer.state()).toBe('online'), soon);
  expect(await listed()).not.toMatchObject({
    structuredContent: {
      sessions: expect.arrayContaining([expect.objectContaining(remoteSession)]),
    },
  });
  expect(await read()).toHaveProperty('isError', true);
  expect(unwrap(await sam.api.call('GET directory')).machines.some(({ id }) => id === home)).toBe(
    false,
  );
  const where = unwrap(await sam.api.call('GET peers/:id', { params: { id: home } }));
  expect(where.connections.length).toBeGreaterThan(0);
  const privateTerminal = await guestPeer.open(home, 'terminal', privateAgent.session);
  const denied = vi.fn();
  privateTerminal.onClose(denied);
  await say(privateTerminal, { t: 'attach', cols: 80, rows: 24 }).catch(() => {});
  await vi.waitFor(() => expect(denied).toHaveBeenCalledWith('no_access'), soon);
  const guestWorkbench = await workbench(guestPeer, home);
  expect(await guestWorkbench.ask('machine.settings')).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  // Reading ahead is a read, unlike the other file calls.
  expect(
    await guestWorkbench.ask('readTree', { path: primary.work, maxBytes: 100_000 }),
  ).toMatchObject({ value: { ok: true } });
  expect(await guestWorkbench.ask('previewOrigin', dirname(primary.work))).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  const shared = await openTerminal(guestPeer, home, session);
  await say(shared.terminal, { t: 'input', data: 'viewer input' });
  await vi.waitFor(
    () => expect(shared.messages).toContainEqual({ t: 'refused', error: 'no_access' }),
    soon,
  );

  const browse = async () =>
    (await workbench(guestPeer, home)).ask('folders.list', {
      path: primary.work,
      hidden: false,
    });
  const refuseFolders = async () => {
    const search = randomUUID();
    for (const [method, args] of [
      ['folders.list', { path: primary.work, hidden: false }],
      ['folders.recent', {}],
      ['folders.details', { paths: [primary.work] }],
      ['folders.search', { id: search, under: primary.work, text: 'project', hidden: false }],
      ['folders.cancelSearch', { id: search }],
      ['folders.create', { parent: primary.work, name: 'Denied folder' }],
    ] as const)
      expect(await guestWorkbench.ask(method, args), method).toMatchObject({
        ok: false,
        error: 'no_access',
      });
  };
  await refuseFolders();
  const grant = async (
    on: { kind: 'session'; machine: string; session: string } | { kind: 'machine'; id: string },
    level: 'view' | 'control' | 'control-start',
    agentsToo = true,
  ) =>
    unwrap(
      await alice.api.call('PUT grants', {
        body: { on, level, to: sam.id, network: alice.network, agentsToo },
      }),
    );
  const onSession = { kind: 'session', machine: home, session } as const;
  await grant(onSession, 'view', false);
  expect(await read()).toHaveProperty('isError', true);
  await grant(onSession, 'view');
  await vi.waitFor(async () => {
    expect(await listed()).toMatchObject({
      structuredContent: {
        sessions: expect.arrayContaining([
          expect.objectContaining({
            ...remoteSession,
            machine: expect.any(String),
          }),
        ]),
      },
    });
  }, soon);
  expect(await read()).toMatchObject({
    structuredContent: { session: expect.any(String), rows: expect.any(Array) },
  });
  expect(
    await guestAgent.call('read_screen', { session: `${privateAgent.session}@${home}` }),
  ).toHaveProperty('isError', true);
  expect(
    await guestAgent.call('open_terminal', {
      machine: home,
      path: primary.work,
      command: 'sh',
    }),
  ).toHaveProperty('isError', true);
  expect(await type()).toHaveProperty('isError', true);
  expect(await guestAgent.call('list_machines', {})).not.toMatchObject({
    structuredContent: {
      machines: expect.arrayContaining([expect.objectContaining({ machine_id: home })]),
    },
  });
  expect(
    await guestAgent.call('send_message', { to: [address], body: 'Blocked at View' }),
  ).toHaveProperty('isError', true);
  await grant(onSession, 'control');
  await access(sam.api, 'control');
  await refuseFolders();
  await vi.waitFor(
    async () =>
      expect(await type()).toMatchObject({
        structuredContent: { sent_chars: 'guest agent input'.length },
      }),
    soon,
  );
  const message = 'Read by the agent whose session was shared';
  expect(
    await guestAgent.call('send_message', { to: [address], body: message }),
  ).not.toHaveProperty('isError', true);
  await vi.waitFor(async () => {
    expect(await agent.call('read_inbox', { unread_only: false })).toMatchObject({
      structuredContent: {
        messages: expect.arrayContaining([
          expect.objectContaining({
            body: expect.stringContaining(message),
          }),
        ]),
      },
    });
  }, soon);
  await vi.waitFor(async () => {
    await say(shared.terminal, { t: 'take' });
    expect(shared.messages).toContainEqual({ t: 'control', person: sam.id, you: true });
  }, soon);
  const typed = `typed-by-sam-${randomUUID()}`;
  await say(shared.terminal, { t: 'input', data: typed });
  await vi.waitFor(() => {
    expect(primary.fake.frames.some((frame) => Buffer.from(frame.payload).includes(typed))).toBe(
      true,
    );
  }, soon);

  expect(
    await agent.call('open_terminal', { machine: away, path: another.work, command: 'sh' }),
  ).toMatchObject({
    structuredContent: { session_id: expect.any(String) },
  });
  expect(another.fake.calls.some((call) => call.method === 'terminal.run')).toBe(true);
  const onlyShared = unwrap(await sam.api.call('GET directory'));
  expect(onlyShared.machines.map(({ id }) => id)).not.toContain(away);
  expect(onlyShared.machines.map(({ id }) => id)).not.toContain(home);
  const onMachine = { kind: 'machine', id: home } as const;
  for (const level of ['view', 'control'] as const) {
    await grant(onMachine, level);
    await vi.waitFor(async () => {
      const directory = unwrap(await sam.api.call('GET directory'));
      expect(directory.machines).toContainEqual(
        expect.objectContaining({ id: home, access: level }),
      );
    }, soon);
    await refuseFolders();
  }
  await grant({ kind: 'machine', id: home }, 'control-start');
  await vi.waitFor(async () => expect(await browse()).toMatchObject({ value: { ok: true } }), soon);

  async function lost(view: Awaited<ReturnType<typeof openTerminal>>, removedAt: number) {
    await vi.waitFor(() => expect(view.closed).toHaveBeenCalledOnce(), withinFiveSeconds);
    expect(view.closed.mock.results[0].value - removedAt).toBeLessThanOrEqual(5000);
    await expect(say(view.terminal, { t: 'input', data: 'after removal' })).rejects.toThrow();
  }
  const memberRemovedAt = performance.now();
  unwrap(
    await alice.api.call('DELETE networks/:id/people/:person', {
      params: { ...net, person: sam.id },
    }),
  );
  await lost(shared, memberRemovedAt);
  await vi.waitFor(async () => {
    expect(await listed()).not.toMatchObject({
      structuredContent: {
        sessions: expect.arrayContaining([expect.objectContaining(remoteSession)]),
      },
    });
    expect(await read()).toHaveProperty('isError', true);
  }, withinFiveSeconds);
  expect(unwrap(await alice.api.call('GET directory')).machines.map(({ id }) => id)).not.toContain(
    guestMachine,
  );
  expect(
    unwrap(await sam.api.call('GET directory')).sessions.map(({ session }) => session),
  ).not.toContain(session);

  const secondLogin = await user('Sam');
  expect(secondLogin.id).toBe(sam.id);
  await admit(secondLogin.api);
  await grant(onSession, 'control');
  await access(secondLogin.api, 'control');
  const secondPeer = secondLogin.connect();
  await vi.waitFor(() => expect(secondPeer.state()).toBe('online'), soon);
  const revoked = await openTerminal(secondPeer, home, session);
  const deviceRemovedAt = performance.now();
  unwrap(await sam.api.call('DELETE devices/:id', { params: { id: secondLogin.device } }));
  await lost(revoked, deviceRemovedAt);

  await access(sam.api, 'control');
  const last = await openTerminal(guestPeer, home, session);
  const machineRemovedAt = performance.now();
  unwrap(await alice.api.call('DELETE devices/:id', { params: { id: home } }));
  await lost(last, machineRemovedAt);
  expect(unwrap(await alice.api.call('GET directory')).machines.map(({ id }) => id)).not.toContain(
    home,
  );
}, 90_000);

it('a share revoked while the Engine is down does not return when it restarts', async () => {
  const { origin, user, beforeClose } = await startLiveNetworkCloud();
  const alice = await user('Owner');
  const guest = await user('Guest');
  const engine = await startNetworkEngine(origin, { listen: true });
  beforeClose(engine.stop);
  const machine = await enrollEngine(engine, origin, alice.api);
  const { session } = await agentOf(engine);
  const described = expect.objectContaining({ machine, session });
  await vi.waitFor(async () => {
    expect(unwrap(await alice.api.call('GET directory')).sessions).toContainEqual(described);
  }, soon);

  const params = { id: alice.network };
  const role = unwrap(await alice.api.call('GET networks/:id/roles', { params })).find(
    ({ name }) => name === 'Member',
  );
  if (!role) throw Error('Missing Member role');
  const { url } = unwrap(
    await alice.api.call('POST networks/:id/invites', {
      params,
      body: { role: role.id, email: guest.email, shares: [] },
    }),
  );
  const token = new URL(url).pathname.split('/').at(-1);
  if (!token) throw Error('Missing invitation token');
  unwrap(
    await guest.api.call('POST invites/:token/answer', {
      params: { token },
      body: { accept: true },
    }),
  );
  const grant = unwrap(
    await alice.api.call('PUT grants', {
      body: {
        network: alice.network,
        to: guest.id,
        on: { kind: 'session', machine, session },
        level: 'view',
        agentsToo: false,
      },
    }),
  );
  await vi.waitFor(async () => {
    expect(unwrap(await guest.api.call('GET directory')).sessions).toContainEqual(described);
  }, soon);
  const peer = guest.connect();
  await openTerminal(peer, machine, session);
  await engine.restart(async () => {
    unwrap(await alice.api.call('DELETE grants/:id', { params: { id: grant.id } }));
  });
  await vi.waitFor(async () => {
    const directory = unwrap(await alice.api.call('GET directory'));
    expect(directory.machines).toContainEqual(
      expect.objectContaining({ id: machine, online: true }),
    );
    expect(directory.sessions).toContainEqual(described);
  }, soon);
  expect(unwrap(await guest.api.call('GET directory')).sessions).not.toContainEqual(described);
  await expect(peer.open(machine, 'terminal', session)).rejects.toThrow();
}, 90000);
