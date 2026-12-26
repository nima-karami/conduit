import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { soon, startEngine, workbench } from './network-engine';

async function openPeerEditor() {
  const host = await startEngine();
  const { machine } = await host.join();
  const remote = await startEngine({ beside: host });
  const { client } = await remote.join();
  const created = await host.call('sessions.create', { agentId: 'shell:sh', home: host.work });
  const { sessionId } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(created).result;
  expect(await host.call('sessions.start', { sessionId })).toMatchObject({ result: { ok: true } });
  const peer = host.cloud.connect(client);
  onTestFinished(() => peer.close());
  const editor = await workbench(peer, machine);
  const wait = (message: Record<string, unknown>) =>
    vi.waitFor(
      () => expect(editor.messages).toContainEqual(expect.objectContaining(message)),
      soon,
    );
  return { host, editor, machine, sessionId, wait };
}

it('loads and saves a plan on the selected signed-in Engine', async () => {
  const { host, editor, wait } = await openPeerEditor();
  const path = host.work;
  await editor.post({ type: 'plan:load', root: path, slug: 'example' });
  await wait({ type: 'plan:doc', root: path, slug: 'example', origin: 'load' });
  await wait({ type: 'plan:comments', root: path, slug: 'example', origin: 'load' });
  const content = '# Saved from another machine\n';
  await editor.post({
    type: 'plan:write',
    root: path,
    slug: 'example',
    markdown: content,
    base: null,
  });
  await wait({
    type: 'plan:doc',
    root: path,
    slug: 'example',
    markdown: content,
    origin: 'write-ack',
  });
  expect(readFileSync(join(path, '.conduit', 'plans', 'example.md'), 'utf8')).toBe(content);
}, 45000);

it('records review marks and notes through the signed-in workbench', async () => {
  const { host, editor, wait } = await openPeerEditor();
  const root = host.work;
  execFileSync('git', ['init'], { cwd: root, stdio: 'pipe' });
  writeFileSync(join(root, 'file.txt'), 'remote review\n');
  const mark = { source: 'working', path: 'file.txt', contentHash: 'a', at: '2026-12-01' };
  await editor.post({ type: 'review:setMark', requestId: 70, root, mark, on: true });
  await wait({
    type: 'review:marks',
    repos: expect.arrayContaining([expect.objectContaining({ root, marks: [mark] })]),
  });
  await wait({ type: 'review:writeResult', requestId: 70, status: 'saved' });
  const note = {
    id: 'test-note',
    path: 'file.txt',
    side: 'new',
    line: 1,
    anchor: 'a',
    snippet: 'remote review',
    body: 'Reviewed on a second machine',
    createdAt: '2026-01-01T00:00:00Z',
  };
  await editor.post({ type: 'review:setNotes', requestId: 71, root, patch: { op: 'add', note } });
  await wait({ type: 'review:writeResult', requestId: 71, status: 'saved' });
  await editor.post({ type: 'review:loadNotes', root });
  await wait({
    type: 'review:notes',
    root,
    notes: expect.arrayContaining([expect.objectContaining({ id: note.id, body: note.body })]),
  });
  const outside = join(root, '..', 'other-repository');
  await editor.post({ type: 'review:setMark', requestId: 72, root: outside, mark, on: true });
  await editor.post({
    type: 'review:setNotes',
    requestId: 73,
    root: outside,
    patch: { op: 'add', note },
  });
  await wait({ type: 'review:writeResult', requestId: 72, status: 'refused' });
  await wait({ type: 'review:writeResult', requestId: 73, status: 'refused' });
}, 45000);

it('routes language requests to the selected signed-in Engine and enforces its trust state', async () => {
  const { host, editor, machine } = await openPeerEditor();
  const path = join(host.work, 'main.go');
  writeFileSync(path, 'package main\n');
  const restart = { type: 'lsp:restart', languageId: 'go' };
  expect(await editor.ask('lsp:restart', restart)).toMatchObject({ value: { ok: true } });
  const guest = host.cloud.person('Language viewer');
  host.cloud.addMember(host.owner.network, guest.id);
  host.cloud.setGrants([
    {
      by: host.owner.id,
      network: host.owner.network,
      to: guest.id,
      agentsToo: false,
      level: 'view',
      on: { kind: 'machine', id: machine },
    },
  ]);
  const viewing = host.cloud.connect(await host.cloud.device(guest.id, 'client'));
  onTestFinished(() => viewing.close());
  const guestEditor = await workbench(viewing, machine);
  expect(await guestEditor.ask('lsp:trustState', { type: 'lsp:trustState' })).not.toHaveProperty(
    'value',
  );
  expect(await guestEditor.ask('lsp:restart', restart)).not.toHaveProperty('value');
  const state = await editor.ask('lsp:trustState', { type: 'lsp:trustState' });
  expect(state).toMatchObject({ value: { trusted: [], prompt: null } });
  const open = await editor.ask('lsp:open', {
    type: 'lsp:open',
    path,
    languageId: 'go',
    version: 1,
    text: 'package main\n',
  });
  expect(open).toMatchObject({
    value: { serverKey: expect.stringContaining(host.work), state: expect.any(String) },
  });
  const hover = await editor.ask('lsp:request', {
    type: 'lsp:request',
    op: 'hover',
    path,
    requestId: 'hover',
    version: 1,
    line: 0,
    character: 0,
  });
  expect(hover).toMatchObject({ value: { kind: 'unavailable' } });
}, 45000);
it.runIf(process.platform !== 'win32')(
  'returns live hover content from the selected Engine language server',
  async () => {
    const { host, editor, wait } = await openPeerEditor();
    const bin = join(host.userData, 'lsp-bin');
    mkdirSync(bin);
    const stub = readFileSync('test/e2e/fixtures/stub-gopls.cjs', 'utf8');
    const executable = join(bin, 'gopls');
    writeFileSync(executable, `#!${process.execPath}\n${stub}`);
    chmodSync(executable, 0o755);
    const previousPath = process.env.PATH;
    vi.stubEnv('PATH', `${bin}${delimiter}${previousPath ?? ''}`);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const path = join(host.work, 'main.go'),
      text = 'package peerhover\n';
    writeFileSync(path, text);
    writeFileSync(join(host.work, 'go.mod'), 'module peerhover\n');
    const ask = (type: string, value: object) => editor.ask(type, { type, ...value });
    const trust = await ask('lsp:trustRequest', { path, languageId: 'go' });
    const { promptId } = z.object({ value: z.object({ promptId: z.string() }) }).parse(trust).value;
    expect(await ask('lsp:trustAnswer', { promptId, choice: 'trust' })).toMatchObject({
      value: { ok: true },
    });
    await ask('lsp:open', { path, languageId: 'go', text, version: 1 });
    await vi.waitFor(async () => {
      const answer = await ask('lsp:request', {
        op: 'hover',
        path,
        requestId: crypto.randomUUID(),
        version: 1,
        line: 0,
        character: 0,
      });
      expect(JSON.stringify(answer.value)).toContain('stub: package peerhover');
    }, soon);
    expect(await ask('lsp:trustRevoke', { path: host.work })).toMatchObject({
      value: { ok: true },
    });
    await wait({ type: 'lsp:status', status: expect.objectContaining({ state: 'restricted' }) });
    await ask('lsp:close', { path });
  },
  45000,
);

it('schedules input on a selected signed-in Engine', async () => {
  const { host, editor, sessionId } = await openPeerEditor();
  const message = 'Remote scheduled input';
  await editor.post({
    type: 'timer:set',
    schedule: { sessionId, message, trigger: { kind: 'in', delayMs: 1000 } },
  });
  await vi.waitFor(
    () =>
      expect(host.services().domain.snapshot().timers.jobs).toContainEqual(
        expect.objectContaining({ sessionId }),
      ),
    soon,
  );
  await host.call('timers.test', { op: 'advance', ms: 10000 });
  await vi.waitFor(
    () =>
      expect(host.fake.frames.map((f) => Buffer.from(f.payload).toString()).join('')).toContain(
        message,
      ),
    soon,
  );
}, 45000);
