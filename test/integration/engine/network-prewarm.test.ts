import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { createPrewarm } from '../../../packages/client/prewarm/prewarm';
import { createTreeStore } from '../../../packages/client/prewarm/tree-store';
import type { ReadTreeResult } from '../../../packages/workspace/contracts/read-tree';
import type { HostToWebview, WebviewToHost } from '../../../packages/workspace/protocol';
import { soon, startEngine } from './network-engine';

/** A project on another machine, reached over a link that takes `delay` ms each way, and what reads ahead for it. */
async function setup(delay: number, fill: (work: string) => void) {
  const host = await startEngine();
  const { client, machine } = await host.join();
  fill(host.work);
  const created = await host.call('sessions.create', { agentId: 'shell:sh', home: host.work });
  const { sessionId } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(created).result;
  const peer = host.cloud.connect(client);
  onTestFinished(() => peer.close());
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const channel = await vi.waitFor(() => peer.open(machine, 'rpc', 'workbench'), soon);
  const answers = new Map<string, (value: ReadTreeResult | null) => void>();
  const heard: HostToWebview[] = [];
  const trees = createTreeStore();
  const post = (message: WebviewToHost) => channel.send(JSON.stringify({ post: message }));
  let asked = 0;
  const warm = createPrewarm({
    trees,
    projectBytes: 2 * 1024 * 1024,
    hidden: () => false,
    readDir: (path) => void post({ type: 'readDir', path, auto: true }),
    readTree(request) {
      asked++;
      const id = crypto.randomUUID();
      return new Promise((resolve) => {
        answers.set(id, resolve);
        channel
          .send(JSON.stringify({ id, call: 'readTree', args: [request] }))
          .catch(() => resolve(null));
      });
    },
  });
  onTestFinished(warm.dispose);
  channel.onMessage((body) => {
    const reply = JSON.parse(body);
    if (reply.id) return answers.get(reply.id)?.(reply.ok ? reply.value : null);
    const message = reply.message as HostToWebview;
    heard.push(message);
    if (message.type === 'fsChanged') warm.fsChanged(message.folders, message.dirs);
  });
  await post({ type: 'visible', ids: [sessionId] });
  await vi.waitFor(() => expect(heard.map((m) => m.type)).toContain('state'), soon);
  host.cloud.delayRelay(delay);
  const open = () => warm.show([{ id: sessionId, folders: [host.work], live: false }]);
  const known = (...at: string[]) => trees.entries(host.work, join(host.work, ...at));
  return { work: host.work, heard, trees, open, known, asked: () => asked };
}

it('has the whole tree of another machine without a click, and keeps it current', async () => {
  const t = await setup(50, (work) => {
    for (let i = 0; i < 300; i++) {
      const at = join(work, `p${i % 10}`, `q${i % 50}`, `r${i}`);
      mkdirSync(at, { recursive: true });
      for (let f = 0; f < 10; f++) writeFileSync(join(at, `file-${f}.ts`), '');
    }
  });
  expect(t.heard.find((m) => m.type === 'state')).toMatchObject({ readsTree: true });
  t.open();
  await vi.waitFor(() => expect(t.known('p9', 'q49', 'r299')).toHaveLength(10), soon);
  // A few parts for 3,361 entries, where one answer for each folder would take 361.
  expect(t.asked()).toBeLessThan(10);
  writeFileSync(join(t.work, 'p0', 'q0', 'r0', 'made.ts'), '');
  await vi.waitFor(() => expect(t.known('p0', 'q0', 'r0')).toHaveLength(11), soon);
  mkdirSync(join(t.work, 'p0', 'new', 'er'), { recursive: true });
  await vi.waitFor(() => expect(t.known('p0', 'new', 'er')).toEqual([]), soon);
  expect(t.heard.filter((m) => m.type === 'error')).toEqual([]);
});
