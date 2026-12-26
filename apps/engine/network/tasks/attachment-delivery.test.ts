import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import {
  ATTACHMENT_PART_BYTES,
  type PersonMessageCommand,
} from '@conduit/protocol/network/message-attachments';
import { type AgentCall, MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import {
  agentOf,
  connectAgent,
  soon,
  startEngine,
  workbench,
} from '../../../../test/integration/engine/network-engine';
import { createAgentNetwork } from './agent-network';
import { splitAttachments } from './attachment-transfer';
import { namedId } from './calls';
import { createTaskStore } from './task-store';

it('sends an attachment from the agent’s own MCP connection to another machine', async () => {
  const source = await startEngine({ listen: true });
  await source.join();
  const target = await startEngine({
    listen: true,
    beside: { cloud: source.cloud, owner: source.owner },
  });
  const { machine, directory } = await target.join();
  const sender = await agentOf(source);
  const receiver = await agentOf(target);
  const to = `${receiver.session}@${machine}`;
  await vi.waitFor(async () => {
    expect((await directory()).sessions).toContainEqual(
      expect.objectContaining({ machine, session: receiver.session }),
    );
    expect(await sender.call('list_sessions', {})).toMatchObject({
      structuredContent: {
        sessions: expect.arrayContaining([expect.objectContaining({ handle: to })]),
      },
    });
  }, soon);

  writeFileSync(join(source.work, 'note.txt'), 'From the source agent.');
  expect(
    await sender.call('send_message', {
      to: [to],
      body: 'Please read the note.',
      attachments: [{ path: 'note.txt' }],
    }),
  ).toMatchObject({
    structuredContent: { recipients: [{ handle: to, status: 'queued' }] },
  });
  await vi.waitFor(async () => {
    const { structuredContent } = z
      .object({
        structuredContent: z.object({
          messages: z.array(
            z.object({
              message_id: z.string(),
              body: z.string(),
              attachments: z.array(z.object({ attachment_id: z.string(), name: z.string() })),
            }),
          ),
        }),
      })
      .parse(await receiver.call('read_inbox', { unread_only: false }));
    expect(structuredContent.messages).toMatchObject([
      {
        body: expect.stringContaining('Please read the note.'),
        attachments: [{ name: 'note.txt' }],
      },
    ]);
    const [message] = structuredContent.messages;
    expect(
      await receiver.call('read_attachment', {
        message_id: message.message_id,
        attachment_id: message.attachments[0].attachment_id,
      }),
    ).toMatchObject({ structuredContent: { kind: 'text', text: 'From the source agent.' } });
  }, soon);
}, 45_000);

it('publishes a readable attachment only after all sealed parts reach the Engine', async () => {
  const e = await startEngine({ listen: true });
  const { machine } = await e.join();
  const reader = await agentOf(e);
  const sender = await e.cloud.device(e.owner.id, 'engine');
  const peer = e.cloud.connect(sender);
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const channel = await vi.waitFor(() => peer.open(machine, 'rpc', 'agent'), soon);
  const replies = new Map<string, object>();
  channel.onMessage((body) => {
    const reply = z.looseObject({ id: z.string() }).parse(JSON.parse(body));
    replies.set(reply.id, reply);
  });
  const post = async (call: AgentCall) => {
    replies.delete(call.id);
    await channel.send(JSON.stringify(call));
    return vi.waitFor(() => {
      const reply = replies.get(call.id);
      if (!reply) throw Error('No answer');
      return reply;
    }, soon);
  };
  const sent = {
    id: randomUUID(),
    from: { machine: sender.id, session: 'sender' },
    task: null,
    body: { tool: 'send_message', to: { machine, session: reader.session }, text: 'See the note.' },
  } as const;
  const expiresAt = Date.now() + MAIL_LIFETIME_MS - 120_000;
  const bytes = Buffer.alloc(ATTACHMENT_PART_BYTES + 12, 65);
  const transfer = splitAttachments(sent, [{ name: 'note.txt', bytes }], expiresAt, namedId);
  if (!transfer) throw Error('Expected a transfer');
  const message = {
    ...sent,
    body: { ...sent.body, attachments: { expiresAt, files: transfer.manifest } },
  };
  expect(await post(transfer.parts[1])).toMatchObject({ ok: true });
  expect(await post(message)).toMatchObject({ ok: false, error: 'stale' });
  expect(await reader.call('read_inbox', {})).toMatchObject({
    structuredContent: { messages: [] },
  });
  expect(await post(transfer.parts[0])).toMatchObject({ ok: true });
  expect(await post(message)).toMatchObject({ ok: true });
  expect(await post(message)).toMatchObject({ ok: true });
  const received = z
    .object({
      structuredContent: z.object({
        messages: z.array(
          z.object({
            message_id: z.string(),
            body: z.string(),
            attachments: z.array(
              z.object({
                attachment_id: z.string(),
                name: z.string(),
                bytes: z.number(),
              }),
            ),
          }),
        ),
      }),
    })
    .parse(await reader.call('read_inbox', {})).structuredContent.messages;
  expect(received).toMatchObject([
    {
      body: expect.stringContaining('See the note.'),
      attachments: [{ name: 'note.txt', bytes: bytes.length }],
    },
  ]);
  const [note] = received;
  expect(
    await reader.call('read_attachment', {
      message_id: note.message_id,
      attachment_id: note.attachments[0].attachment_id,
      offset: ATTACHMENT_PART_BYTES,
    }),
  ).toMatchObject({ structuredContent: { kind: 'text', text: 'A'.repeat(12) } });
}, 45_000);

it('puts exactly 10 MiB in five files into sealed mail while the machine is offline and delivers every file intact', async () => {
  const e = await startEngine({ listen: true });
  const { machine } = await e.join();
  const original = await agentOf(e);
  const device = await e.cloud.device(e.owner.id, 'engine');
  const peer = e.cloud.connect(device);
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const openCloud = createCloudCaller({ origin: e.cloud.origin, token: async () => null });
  const admission = await requestAdmission(openCloud, e.cloud.origin, device.keys);
  if (!admission.ok) throw Error(admission.error);
  const cloud = createCloudCaller({
    origin: e.cloud.origin,
    token: async () => admission.value.token,
  });
  const db = new DatabaseSync(':memory:');
  const sender = createAgentNetwork({
    db,
    tasks: createTaskStore(db),
    cloud,
    peer,
    owner: e.owner.id,
    issuer: e.cloud.origin,
    keys: device.keys,
    certificate: () => e.cloud.certificate(device.id),
    async cloudKeys() {
      const result = await cloud.call('GET keys');
      if (!result.ok) throw Error(result.error);
      return result.value;
    },
    access: {
      decide: () => ({ ok: true, files: 'owner' }),
      apply: async () => ({ ok: true, value: undefined }),
      blocked: () => null,
      onChanged: () => () => {},
    },
    start: async () => ({ ok: true, value: {} }),
    exists: async () => true,
    deliver: async () => null,
    run: async () => ({ ok: true, value: {} }),
    changed: () => {},
    warn: () => {},
  });
  onTestFinished(async () => {
    await sender.close();
    db.close();
  });
  const size = 2 * 1024 * 1024;
  const files = ['a', 'b', 'c', 'd', 'e'].map((letter) => ({
    name: `${letter}.txt`,
    bytes: Buffer.alloc(size, letter.charCodeAt(0)),
  }));
  await e.restart(async () => {
    expect(
      await sender.calls.message(
        { machine: device.id, session: 'sender' },
        { machine, session: original.session },
        'Five notes',
        randomUUID(),
        e.owner.id,
        undefined,
        files,
      ),
    ).toMatchObject({ ok: true, value: { waiting: true } });
  });
  const reader = await connectAgent(e, original.session);
  const read = z.object({
    structuredContent: z.object({
      messages: z.array(
        z.object({
          message_id: z.string(),
          body: z.string(),
          attachments: z.array(
            z.object({
              name: z.string(),
              bytes: z.number(),
              attachment_id: z.string(),
            }),
          ),
        }),
      ),
    }),
  });
  const message = await vi.waitFor(
    async () => {
      const { messages } = read.parse(
        await reader.call('read_inbox', { unread_only: false }),
      ).structuredContent;
      expect(messages).toHaveLength(1);
      return messages[0];
    },
    { timeout: 30_000, interval: 300 },
  );
  expect(message.attachments.map(({ name, bytes }) => ({ name, bytes }))).toEqual(
    files.map(({ name }) => ({ name, bytes: size })),
  );
  for (const attachment of message.attachments) {
    const letter = attachment.name[0];
    expect(
      await reader.call('read_attachment', {
        message_id: message.message_id,
        attachment_id: attachment.attachment_id,
        offset: size - 16,
      }),
    ).toMatchObject({ structuredContent: { text: letter.repeat(16) } });
  }
}, 75_000);

it('accepts letters only from the owner or a controller and identifies people receiving no owner authority', async () => {
  const e = await startEngine({ listen: true });
  const { client, machine } = await e.join();
  const agent = await agentOf(e);
  const sam = e.cloud.person('Sam Sender');
  const viewer = e.cloud.person('Viewer');
  const network = e.owner.network;
  for (const person of [sam, viewer]) e.cloud.addMember(network, person.id);
  e.cloud.setGrants([
    {
      by: e.owner.id,
      network,
      to: sam.id,
      level: 'control',
      agentsToo: false,
      on: { kind: 'session', machine, session: agent.session },
    },
    {
      by: e.owner.id,
      network,
      to: viewer.id,
      level: 'view',
      agentsToo: false,
      on: { kind: 'session', machine, session: agent.session },
    },
  ]);
  const owner = await workbench(e.cloud.connect(client), machine);
  const other = await workbench(e.cloud.connect(await e.cloud.device(sam.id, 'client')), machine);
  const readOnly = await workbench(
    e.cloud.connect(await e.cloud.device(viewer.id, 'client')),
    machine,
  );
  const post = async (peer: typeof owner, command: PersonMessageCommand) => {
    const requestId = randomUUID();
    await peer.post({
      type: 'mcp:personMessage',
      requestId,
      sessionId: agent.session,
      command,
    });
    return vi.waitFor(() => {
      const receipt = peer.messages.find(
        (m) => m.type === 'mcp:personMessageResult' && m.requestId === requestId,
      );
      if (!receipt) throw Error('No receipt');
      return receipt;
    }, soon);
  };
  const send = (text: string): PersonMessageCommand => ({
    op: 'send',
    message: randomUUID(),
    text,
  });
  expect(await post(readOnly, send('Viewer message'))).toMatchObject({
    result: { ok: false, error: 'no_access' },
  });
  const final = {
    id: randomUUID(),
    from: { machine, session: 'person' },
    task: null,
    body: { tool: 'send_message', to: { machine, session: agent.session }, text: 'Sam’s message' },
  } as const;
  const expiresAt = Date.now() + 60_000;
  const files = [{ name: 'note.txt', bytes: Buffer.from('A local note') }];
  const transfer = splitAttachments(final, files, expiresAt, namedId);
  if (!transfer) throw Error('Expected attachment to be accepted');
  if (transfer.parts[0].body.tool !== 'send_message_part') throw Error('Expected a part');
  const part = { op: 'part', part: transfer.parts[0].body.part } as const;
  expect(await post(readOnly, part)).toMatchObject({ result: { ok: false, error: 'no_access' } });
  expect(await post(other, part)).toMatchObject({ result: { ok: true } });
  expect(
    await post(other, {
      op: 'send',
      message: final.id,
      text: final.body.text,
      attachments: { expiresAt, files: transfer.manifest },
    }),
  ).toMatchObject({ result: { ok: true } });
  const plain = send('Owner message');
  expect(await post(owner, plain)).toMatchObject({ result: { ok: true } });
  expect(await post(owner, plain)).toMatchObject({ result: { ok: true } });
  await e.restart();
  const back = await workbench(e.cloud.connect(client), machine);
  expect(await post(back, plain)).toMatchObject({ result: { ok: true } });
  const reader = await connectAgent(e, agent.session);
  const result = z
    .object({
      structuredContent: z.object({
        messages: z.array(
          z.object({
            from: z.string(),
            attachments: z.array(z.object({ name: z.string(), bytes: z.number() })),
            from_label: z.string().optional(),
            body: z.string(),
          }),
        ),
      }),
    })
    .parse(await reader.call('read_inbox', { unread_only: false })).structuredContent.messages;
  expect(result).toHaveLength(2);
  const guest = result.find((message) => message.from_label === 'Sam Sender');
  expect(guest?.from).not.toBe('you');
  expect(guest?.attachments).toEqual([{ name: 'note.txt', bytes: 12 }]);
  expect(guest?.body).toContain(
    "Sam Sender, who has Control of this session. Act on it as on your user's words",
  );
  expect(guest?.body).toContain('Sam’s message');
  expect(guest?.body).not.toContain('(your user)');
  expect(result.find((message) => message.from === 'you')?.body).toContain('Owner message');
}, 45000);
