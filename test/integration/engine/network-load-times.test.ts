import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentTrace } from '@conduit/node-support/trace';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { createTransport } from '../../../packages/client/host/transport';
import { changesLoad, diffLoad, fileLoad, folderLoad } from '../../../packages/client/load-times';
import { createLoads } from '../../../packages/client/loads';
import { soon, startEngine } from './network-engine';

const MARKER = 'marker-name';

/** A window's own transport and recorder, on a second device, against a whole engine. */
async function openWindow(change: (message: HostToWebview) => HostToWebview = (m) => m) {
  const lines: unknown[] = [];
  const line =
    (level: string) =>
    (...said: unknown[]) =>
      void lines.push([level, currentTrace(), ...said]);
  const log = {
    debug: line('debug'),
    info: line('info'),
    warn: line('warn'),
    error: line('error'),
  };
  const host = await startEngine({ log });
  const { machine, client } = await host.join();
  const created = await host.call('sessions.create', { agentId: 'shell:sh', home: host.work });
  const { sessionId } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(created).result;
  const peer = host.cloud.connect(client);
  onTestFinished(() => peer.close());
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);

  const write = vi.fn();
  const loads = createLoads({
    now: () => performance.now(),
    wall: Date.now,
    hidden: () => false,
    pressed: () => null,
    painted: (run) => void setTimeout(run),
    write,
    writeSum: () => {},
  });
  const transport = createTransport({
    peer,
    online: () => true,
    owner: () => true,
    closeViews: () => {},
    left: loads.left,
  });
  onTestFinished(() => transport.close());
  const heard: HostToWebview[] = [];
  transport.subscribe((received) => {
    const message = change(received);
    heard.push(message);
    loads.answered(message);
    if (message.type === 'fileContent') loads.drawn(fileLoad(message.doc.path));
    if (message.type === 'dirEntries') loads.drawn(folderLoad(message.path));
    if (message.type === 'fileDiff') loads.drawn(diffLoad(message.doc.path, message));
    if (message.type === 'repoDelta' && Object.keys(message.repos).length)
      loads.drawn(changesLoad(message.sessionId));
  });
  return {
    host,
    loads,
    transport,
    heard,
    write,
    lines,
    at: (id: string) => qualify(machine, id),
    sessionId,
    async record(kind: string) {
      await vi.waitFor(
        () => expect(write.mock.calls.map(([, , data]) => data.kind)).toContain(kind),
        soon,
      );
      return write.mock.calls.find(([, , data]) => data.kind === kind) ?? [];
    },
  };
}
const inside = {
  accessMs: expect.any(Number),
  readMs: expect.any(Number),
  queueMs: expect.any(Number),
  ahead: expect.any(Number),
};
const steps = { ...inside, connectMs: expect.any(Number), restMs: expect.any(Number) };

it('records each step of an open on another machine, under an id both sides have', async () => {
  const w = await openWindow();
  const { work } = w.host;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: work, stdio: 'pipe' });
  git('init');
  const file = join(work, `${MARKER}.md`);
  writeFileSync(file, 'one\n');
  git('add', '.');
  git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-m', 'one');
  writeFileSync(file, 'two\n');

  const [path, folder] = [w.at(file), w.at(work)];
  w.loads.begin(fileLoad(path), 'file', path);
  w.transport.post({ type: 'readFile', path });
  w.loads.begin(folderLoad(folder), 'folder', folder);
  w.transport.post({ type: 'readDir', path: folder });
  w.loads.begin(diffLoad(path, {}), 'diff', path);
  w.transport.post({ type: 'readDiff', path });

  const [, , opened, trace] = await w.record('markdown');
  expect(opened).toMatchObject({ where: 'other', via: 'relay', bytes: 4, ...steps });
  expect(trace).toMatch(/^[0-9a-f]{32}$/);
  const { connectMs, accessMs, readMs, queueMs, restMs, drawMs, durationMs } = opened;
  // Six numbers, each rounded.
  expect(
    Math.abs(connectMs + accessMs + readMs + queueMs + restMs + drawMs - durationMs),
  ).toBeLessThanOrEqual(6);
  expect((await w.record('folder'))[2]).toMatchObject(steps);
  expect((await w.record('diff'))[2]).toMatchObject(steps);

  await w.host.stop();
  const said = JSON.stringify([
    w.write.mock.calls,
    w.lines.filter((l) => /"load"/.test(JSON.stringify(l))),
  ]);
  expect(said).toContain('answers summed up');
  expect(said).not.toContain(MARKER);
  expect(said).not.toContain(work);
}, 45000);

it('says how long the Changes list of another machine took to read', async () => {
  const w = await openWindow();
  const { work } = w.host;
  execFileSync('git', ['init'], { cwd: work, stdio: 'pipe' });
  writeFileSync(join(work, 'a.txt'), 'one\n');
  const session = w.at(w.sessionId);
  w.loads.begin(changesLoad(session), 'changes', session);
  w.transport.post({ type: 'visible', ids: [session] });
  w.transport.post({ type: 'changes:subscribe', sessionIds: [session] });
  expect((await w.record('changes'))[2]).toMatchObject({ where: 'other', ...steps });
}, 45000);

it('opens a file the same from a machine that sends no times, or bad ones', async () => {
  for (const times of [undefined, { trace: '../../etc', accessMs: 'x', readMs: -1 }]) {
    const w = await openWindow((message) =>
      message.type === 'fileContent' ? ({ ...message, times } as HostToWebview) : message,
    );
    const file = join(w.host.work, 'a.ts');
    writeFileSync(file, 'text');
    const path = w.at(file);
    w.loads.begin(fileLoad(path), 'file', path);
    w.transport.post({ type: 'readFile', path });
    const [, , data, trace] = await w.record('text');
    expect(data).toMatchObject({ bytes: 4, waitMs: expect.any(Number) });
    expect(data).not.toHaveProperty('readMs');
    expect(trace).toBeUndefined();
  }
}, 60000);
