import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { createPrewarm } from '../../../packages/client/prewarm/prewarm';
import { createTreeStore } from '../../../packages/client/prewarm/tree-store';
import {
  createWarmDiffs,
  recentDiffs,
  SIDE_BYTES,
} from '../../../packages/client/prewarm/warm-diffs';
import { scopeDiffArgs } from '../../../packages/client/review/review-scope';
import {
  applyRepoDelta,
  type SessionSnapshots,
} from '../../../packages/client/source-control/changes-view-model';
import type { ReadTreeResult } from '../../../packages/workspace/contracts/read-tree';
import type {
  FileDiffDTO,
  HostToWebview,
  WebviewToHost,
} from '../../../packages/workspace/protocol';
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
  let snapshots: SessionSnapshots = {};
  const diffs = createWarmDiffs();
  let gotDiff: ((doc: FileDiffDTO) => void) | undefined;
  let asked = 0;
  const warm = createPrewarm({
    trees,
    projectBytes: 2 * 1024 * 1024,
    hidden: () => false,
    readDir: (path) => void post({ type: 'readDir', path, auto: true }),
    recent: (id) => recentDiffs(snapshots[id]),
    warmed: (id, target, doc) => void diffs.set(id, target, doc),
    readDiff({ path, diffScope }) {
      const scope = scopeDiffArgs(diffScope ?? 'all');
      void post({ type: 'readDiff', path, auto: true, maxBytes: SIDE_BYTES, ...scope });
      return new Promise((resolve) => {
        gotDiff = resolve;
      });
    },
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
    if (message.type === 'fileDiff' && message.maxBytes) gotDiff?.(message.doc);
    if (message.type !== 'repoDelta') return;
    snapshots = applyRepoDelta(snapshots, message, [sessionId]);
    diffs.changed(message.repos);
    warm.pump();
  });
  await post({ type: 'visible', ids: [sessionId] });
  await vi.waitFor(() => expect(heard.map((m) => m.type)).toContain('state'), soon);
  host.cloud.delayRelay(delay);
  const open = () => warm.show([{ id: sessionId, folders: [host.work], live: false }]);
  const known = (...at: string[]) => trees.entries(host.work, join(host.work, ...at));
  const diff = (name: string) =>
    diffs.get({ path: join(host.work, name), diffScope: 'unstaged' })?.work;
  return { work: host.work, heard, trees, open, known, diff, diffs, asked: () => asked };
}

it('has the whole tree of another machine without a click, and keeps it current', async () => {
  const t = await setup(50, (work) => {
    for (let i = 0; i < 300; i++) {
      const at = join(work, `p${i % 10}`, `q${i % 50}`, `r${i}`);
      mkdirSync(at, { recursive: true });
      for (let f = 0; f < 10; f++) writeFileSync(join(at, `file-${f}.ts`), '');
    }
  });
  expect(t.heard.find((m) => m.type === 'state')).toMatchObject({ readsAhead: true });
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

it('has the newest changes ready, but no large one, and drops one that is written again', async () => {
  const t = await setup(50, (work) => {
    execFileSync('git', ['init', '-q'], { cwd: work });
    for (let i = 0; i < 7; i++) {
      writeFileSync(join(work, `f${i}`), `text ${i}`);
      utimesSync(join(work, `f${i}`), 1000 + i, 1000 + i);
    }
    writeFileSync(join(work, 'large'), 'x'.repeat(SIDE_BYTES + 1));
  });
  t.open();
  // `large` is the newest, so it is one of the five.
  await vi.waitFor(() => expect(t.diffs.count()).toBe(4), soon);
  expect([2, 3, 4, 5, 6].map((i) => t.diff(`f${i}`))).toEqual([
    undefined,
    'text 3',
    'text 4',
    'text 5',
    'text 6',
  ]);
  writeFileSync(join(t.work, 'f6'), 'again');
  await vi.waitFor(() => expect(t.diff('f6')).toBeUndefined(), soon);
  expect(t.diff('f5')).toBe('text 5');
});
