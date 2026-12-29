import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Channel } from '@conduit/protocol/network/channel';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { soon, startEngine } from './network-engine';

it('answers each file once, in order, when the connection drops with a full window under way', async () => {
  const host = await startEngine();
  const { client, machine } = await host.join();
  const made = await host.call('sessions.create', { agentId: 'shell:sh', home: host.work });
  const { sessionId } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(made).result;
  const rename = (name: string) =>
    host.call('sessions.mutate', { sessionId, mutation: { op: 'rename', name } });
  const paths = Array.from({ length: 12 }, (_, i) => join(host.work, `${i}.md`));
  for (const path of paths) writeFileSync(path, 'before');
  const peer = host.cloud.connect(client);
  onTestFinished(() => peer.close());

  async function connect() {
    await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
    const files: { path: string; content: string }[] = [];
    const names: string[] = [];
    const closed = vi.fn();
    const channel: Channel = await vi.waitFor(() => peer.open(machine, 'rpc', 'workbench'), soon);
    channel.onClose(closed);
    channel.onMessage((body) => {
      const { message } = JSON.parse(body);
      if (message?.type === 'fileContent') files.push(message.doc);
      if (message?.type === 'state') names.push(message.sessions[0]?.name);
    });
    const read = (path: string) =>
      channel.send(JSON.stringify({ post: { type: 'readFile', path } })).catch(() => {});
    await channel.send(JSON.stringify({ post: { type: 'visible', ids: [sessionId] } }));
    await vi.waitFor(() => expect(names.length).toBeGreaterThan(0), soon);
    return { files, names, closed, read };
  }
  const first = await connect();
  // Confirmations are held, so what the engine sends stays under way.
  const frames = host.cloud.relayed.frames;
  host.cloud.delayRelay(300);
  for (const path of paths) void first.read(path);
  await vi.waitFor(
    () => expect(host.cloud.relayed.frames).toBeGreaterThan(frames + paths.length + 8),
    soon,
  );
  // What changes now waits, and becomes one message.
  const told = first.names.length;
  for (let i = 0; i < 5; i++) await rename(`Name ${i}`);
  host.cloud.setAvailable(false);
  await vi.waitFor(() => expect(first.closed).toHaveBeenCalled(), soon);
  const heard = first.files.length;
  expect(heard).toBeLessThan(paths.length);
  host.cloud.delayRelay(0);
  for (const path of paths) writeFileSync(path, 'after');
  host.cloud.setAvailable(true);

  const second = await connect();
  for (const path of paths) await second.read(path);
  await second.read(paths[0]);
  await vi.waitFor(() => expect(second.files).toHaveLength(paths.length + 1), soon);
  expect(second.files.at(-1)).toMatchObject({ path: paths[0], content: 'after' });
  for (const { content } of second.files) expect(content).toBe('after');
  expect(new Set(second.files.map(({ path }) => path)).size).toBe(paths.length);
  expect(first.files).toHaveLength(heard);
  expect(first.names.length).toBeLessThanOrEqual(told + 1);
  // Nothing that waited then comes now, and what changed meanwhile is known.
  expect(new Set(second.names)).toEqual(new Set(['Name 4']));
  await rename('Name 5');
  await vi.waitFor(() => expect(second.names.at(-1)).toBe('Name 5'), soon);
}, 60_000);
