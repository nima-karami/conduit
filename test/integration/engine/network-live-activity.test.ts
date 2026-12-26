import { randomUUID } from 'node:crypto';
import { terminalDown } from '@conduit/protocol/network/channel-messages';
import { expect, it, vi } from 'vitest';
import { enrollEngine, startLiveNetworkCloud, unwrap } from './live-network-cloud';
import { agentOf, soon, startNetworkEngine } from './network-engine';

it('records real role changes, sharing and terminal control without session content', async () => {
  const live = await startLiveNetworkCloud();
  const alice = await live.user('Alice');
  const sam = await live.user('Sam');
  const net = { id: alice.network };
  const engine = await startNetworkEngine(live.origin, { listen: true });
  live.beforeClose(engine.stop);
  const machine = await enrollEngine(engine, live.origin, alice.api);
  const agent = await agentOf(engine);
  const member = unwrap(await alice.api.call('GET networks/:id/roles', { params: net })).find(
    ({ name }) => name === 'Member',
  );
  if (!member) throw Error('No Member role');
  const { url } = unwrap(
    await alice.api.call('POST networks/:id/invites', {
      params: net,
      body: { role: member.id, email: sam.email, shares: [] },
    }),
  );
  const token = new URL(url).pathname.split('/').at(-1);
  if (!token) throw Error('No invitation token');
  unwrap(
    await sam.api.call('POST invites/:token/answer', { params: { token }, body: { accept: true } }),
  );
  const reviewer = { name: 'Reviewer', maxLevel: 'control' as const, permissions: [] };
  const role = unwrap(
    await alice.api.call('POST networks/:id/roles', { params: net, body: reviewer }),
  );
  unwrap(
    await alice.api.call('PATCH networks/:id/people/:person', {
      params: { ...net, person: sam.id },
      body: { role: role.id },
    }),
  );
  unwrap(
    await alice.api.call('PUT networks/:id/roles/:role', {
      params: { ...net, role: role.id },
      body: { ...reviewer, name: 'Senior Reviewer', revision: role.revision },
    }),
  );
  expect(await sam.api.call('GET networks/:id/activity', { params: net })).toMatchObject({
    ok: false,
    error: 'no_access',
  });

  const on = { kind: 'session', machine, session: agent.session } as const;
  await vi.waitFor(async () => {
    expect(unwrap(await alice.api.call('GET directory')).sessions).toContainEqual(
      expect.objectContaining({ machine, session: agent.session }),
    );
  }, soon);
  const request = unwrap(
    await sam.api.call('POST access-requests', {
      body: { on, level: 'view' },
    }),
  );
  unwrap(
    await alice.api.call('POST access-requests/:id/answer', {
      params: { id: request.id },
      body: { level: 'view' },
    }),
  );
  const grant = unwrap(
    await alice.api.call('PUT grants', {
      body: { network: alice.network, to: sam.id, on, level: 'control', agentsToo: false },
    }),
  );
  const peer = sam.connect();
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const terminal = await vi.waitFor(() => peer.open(machine, 'terminal', agent.session), soon);
  const frames: unknown[] = [];
  terminal.onMessage((body) => {
    frames.push(terminalDown.parse(JSON.parse(body)));
  });
  await terminal.send(JSON.stringify({ t: 'attach', cols: 80, rows: 24 }));
  await vi.waitFor(
    () => expect(frames).toContainEqual(expect.objectContaining({ t: 'snapshot' })),
    soon,
  );
  await terminal.send(JSON.stringify({ t: 'take' }));
  await vi.waitFor(
    () => expect(frames).toContainEqual({ t: 'control', person: sam.id, you: true }),
    soon,
  );
  const marker = `private terminal text ${randomUUID()}`;
  await terminal.send(JSON.stringify({ t: 'input', data: marker }));
  await vi.waitFor(
    () =>
      expect(engine.fake.frames.some((frame) => Buffer.from(frame.payload).includes(marker))).toBe(
        true,
      ),
    soon,
  );
  const activity = () => alice.api.call('GET networks/:id/activity', { params: net }).then(unwrap);
  await terminal.send(JSON.stringify({ t: 'release' }));
  await vi.waitFor(async () => {
    expect((await activity()).filter(({ what }) => what === 'control-ended')).toHaveLength(1);
  }, soon);
  await terminal.send(JSON.stringify({ t: 'take' }));
  await vi.waitFor(async () => {
    expect((await activity()).filter(({ what }) => what === 'control-given')).toHaveLength(2);
  }, soon);
  unwrap(await alice.api.call('DELETE grants/:id', { params: { id: grant.id } }));

  unwrap(
    await alice.api.call('DELETE networks/:id/roles/:role', {
      params: { ...net, role: role.id },
      body: { replacement: member.id },
    }),
  );
  await vi.waitFor(async () => {
    const rows = await activity();
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          what: 'role-changed',
          who: alice.id,
          person: sam.id,
          role: role.id,
        }),
        expect.objectContaining({ what: 'role-edited', who: alice.id, role: role.id }),
        expect.objectContaining({
          what: 'shared',
          who: alice.id,
          person: sam.id,
          level: 'view',
          on,
        }),
        expect.objectContaining({
          what: 'shared',
          who: alice.id,
          person: sam.id,
          level: 'control',
          on,
        }),
        expect.objectContaining({
          what: 'role-changed',
          who: alice.id,
          person: sam.id,
          role: member.id,
        }),
        expect.objectContaining({ what: 'control-given', who: sam.id, on }),
        expect.objectContaining({ what: 'unshared', who: alice.id, person: sam.id, on }),
        expect.objectContaining({ what: 'control-ended', who: sam.id, on }),
      ]),
    );
    expect(rows.filter((row) => row.what === 'role-edited' && row.role === role.id)).toHaveLength(
      3,
    );
    expect(rows.filter(({ what }) => what === 'control-ended')).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(marker);
    expect(
      JSON.stringify(
        live.cloud.ctx.db.prepare('SELECT value FROM activity WHERE network=?').all(alice.network),
      ),
    ).not.toContain(marker);
  }, soon);
}, 90_000);
