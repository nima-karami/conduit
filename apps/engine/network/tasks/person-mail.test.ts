import { randomUUID } from 'node:crypto';
import { ATTACHMENT_MESSAGE_BYTES } from '@conduit/protocol/network/message-attachments';
import { postPersonMail } from '@conduit/protocol/network/post-person-mail';
import { sealMail } from '@conduit/protocol/network/seal-mail';
import { type AgentCall, MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import { expect, it, vi } from 'vitest';
import {
  agentOf,
  connectAgent,
  soon,
  startEngine,
  workbench,
} from '../../../../test/integration/engine/network-engine';

import { splitAttachments } from './attachment-transfer';
import { namedId } from './calls';

async function setup(guest = false) {
  const engine = await startEngine({ listen: true });
  const { machine } = await engine.join();
  const agent = await agentOf(engine);
  const person = guest ? engine.cloud.person('Pat') : engine.owner;
  const { client, api } = await engine.signIn(person.id);
  function share(level: 'view' | 'control') {
    engine.cloud.addMember(engine.owner.network, person.id);
    engine.cloud.setGrants([
      {
        to: person.id,
        by: engine.owner.id,
        network: engine.owner.network,
        level,
        agentsToo: false,
        on: { kind: 'session', machine, session: agent.session },
      },
    ]);
  }
  if (guest) share('control');
  const message = randomUUID();
  const command = { op: 'send', message, text: 'A letter from a person' } as const;
  const body = { session: agent.session, command };
  const expiresAt = Date.now() + MAIL_LIFETIME_MS - 120_000;
  const seal = async (payload: unknown = body, id = message) => {
    const result = await sealMail(
      { id, body: payload, expiresAt },
      { keys: client.keys, certificate: await engine.cloud.certificate(client.id) },
      await engine.cloud.certificate(machine),
      { issuer: engine.cloud.origin, cloudKeys: engine.cloud.cloudKeys, now: Date.now() },
    );
    if (!result.ok) throw Error(result.error);
    return result.value;
  };
  const read = (reader = agent) => reader.call('read_inbox', { unread_only: false });
  return { engine, machine, agent, api, client, message, body, command, seal, read, share };
}

it('keeps a person’s offline message sealed until the Engine delivers it once', async () => {
  const { engine, machine, api, message, seal, read } = await setup();
  const packet = await seal();
  engine.cloud.goOffline(machine);
  expect(await api.call('POST mail', { body: packet })).toMatchObject({ ok: true });
  expect(await read()).toMatchObject({ structuredContent: { messages: [] } });
  engine.cloud.goOnline(machine);
  const received = {
    structuredContent: { messages: [{ body: expect.stringContaining('A letter from a person') }] },
  };
  await vi.waitFor(async () => expect(await read()).toMatchObject(received), soon);
  await vi.waitFor(
    async () =>
      expect(await api.call('GET mail/returned')).toMatchObject({
        ok: true,
        value: [{ id: message, to: machine, why: 'delivered' }],
      }),
    soon,
  );
  expect(await read()).toMatchObject(received);
}, 45_000);

it('deduplicates an online message retried by mail on the same client device after an Engine restart', async () => {
  const { engine, machine, agent, client, api, message, command, seal, read } = await setup();
  const peer = await workbench(engine.cloud.connect(client), machine);
  const requestId = randomUUID();
  await peer.post({ type: 'mcp:personMessage', requestId, sessionId: agent.session, command });
  await vi.waitFor(
    () =>
      expect(peer.messages).toContainEqual(
        expect.objectContaining({
          type: 'mcp:personMessageResult',
          requestId,
          result: { ok: true, value: {} },
        }),
      ),
    soon,
  );
  await engine.restart(async () => {
    expect(await api.call('POST mail', { body: await seal() })).toMatchObject({ ok: true });
  });
  const reader = await connectAgent(engine, agent.session);
  await vi.waitFor(
    async () =>
      expect(await api.call('GET mail/returned')).toMatchObject({
        ok: true,
        value: [{ id: message, why: 'delivered' }],
      }),
    soon,
  );
  expect(await read(reader)).toMatchObject({
    structuredContent: { messages: [{ body: expect.stringContaining('A letter from a person') }] },
  });
}, 45_000);

it('refuses mail after the sender loses Control while the recipient is offline', async () => {
  const { engine, machine, api, message, seal, read, share } = await setup(true);
  const packet = await seal();
  engine.cloud.goOffline(machine);
  expect(await api.call('POST mail', { body: packet })).toMatchObject({ ok: true });
  share('view');
  engine.cloud.goOnline(machine);
  await vi.waitFor(
    async () =>
      expect(await api.call('GET mail/returned')).toMatchObject({
        ok: true,
        value: [{ id: message, why: 'refused' }],
      }),
    soon,
  );
  expect(await read()).toMatchObject({ structuredContent: { messages: [] } });
}, 45_000);

it('drops a removed client’s pending mail and refuses any later post from its admission', async () => {
  const { engine, machine, api, client, seal, read } = await setup();
  const packet = await seal();
  engine.cloud.goOffline(machine);
  expect(await api.call('POST mail', { body: packet })).toMatchObject({ ok: true });
  engine.cloud.revoke(client.id);
  expect(engine.cloud.pendingMail(machine)).toBe(0);
  expect(await api.call('POST mail', { body: packet })).toMatchObject({
    ok: false,
    error: 'signed_out',
  });
  engine.cloud.goOnline(machine);
  expect(await read()).toMatchObject({ structuredContent: { messages: [] } });
}, 45_000);

it('refuses extra sender identity, a mismatched envelope id, and agent tools received from a client', async () => {
  const { engine, machine, agent, api, body, seal, read } = await setup(true);
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const packets = await Promise.all([
    seal(
      { ...body, command: { ...body.command, message: ids[0] }, person: engine.owner.id },
      ids[0],
    ),
    seal(
      { ...body, command: { ...body.command, message: ids[1] }, fromSession: agent.session },
      ids[1],
    ),
    seal(body, ids[2]),
    seal(
      {
        id: ids[3],
        from: { machine, session: agent.session },
        task: null,
        body: { tool: 'cancel_task' },
      },
      ids[3],
    ),
  ]);
  for (const packet of packets)
    expect(await api.call('POST mail', { body: packet })).toMatchObject({ ok: true });
  await vi.waitFor(
    async () =>
      expect(await api.call('GET mail/returned')).toMatchObject({
        ok: true,
        value: expect.arrayContaining(
          ids.map((id) => expect.objectContaining({ id, why: 'refused' })),
        ),
      }),
    soon,
  );
  expect(await read()).toMatchObject({ structuredContent: { messages: [] } });
}, 45_000);

it('queues and delivers a person’s full 10 MiB attachment batch', async () => {
  const { engine, machine, agent, client, api, message, command, read } = await setup();
  const call = {
    id: message,
    from: { machine: client.id, session: 'person' },
    task: null,
    body: { tool: 'send_message', to: { machine, session: agent.session }, text: command.text },
  } satisfies AgentCall;
  const expiresAt = Date.now() + MAIL_LIFETIME_MS - 120_000;
  const files = ['A', 'B', 'C', 'D', 'E'].map((letter) => ({
    name: `${letter}.txt`,
    bytes: Buffer.alloc(ATTACHMENT_MESSAGE_BYTES / 5, letter),
  }));
  const transfer = splitAttachments(call, files, expiresAt, namedId);
  if (!transfer) throw Error('Expected five attachments to fit');
  const parts = transfer.parts.flatMap(({ body }) =>
    body.tool === 'send_message_part' ? [body.part] : [],
  );
  engine.cloud.goOffline(machine);
  expect(
    await postPersonMail(
      {
        to: machine,
        session: agent.session,
        expiresAt,
        send: { ...command, attachments: { expiresAt, files: transfer.manifest } },
        parts,
      },
      {
        cloud: api,
        origin: engine.cloud.origin,
        keys: client.keys,
        certificate: () => engine.cloud.certificate(client.id),
        cloudKeys: async () => engine.cloud.cloudKeys,
      },
    ),
  ).toMatchObject({ ok: true });
  expect(engine.cloud.pendingMail(machine)).toBe(21);
  engine.cloud.goOnline(machine);
  await vi.waitFor(
    async () => {
      expect(await read()).toMatchObject({
        structuredContent: {
          messages: [
            {
              attachments: files.map(({ name, bytes }) => ({ name, bytes: bytes.byteLength })),
            },
          ],
        },
      });
    },
    { timeout: 30_000, interval: 250 },
  );
}, 75_000);
