import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerEvent } from '@conduit/workspace/contracts/server-protocol';
import { instanceNames } from '@conduit/workspace/instance-names';
import type { LspMessage } from '@conduit/workspace/lsp-protocol';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { ServerClient } from '../../../apps/desktop/main/engine/server-client';
import { createWorkbenchClient } from '../../../apps/desktop/main/engine/workbench-client';
import { compose } from '../../../apps/engine/compose';
import { PipeTransport } from '../../../apps/engine/transport/pipe';
import { startEngine } from './network-engine';

function messages(root: string, sessionId: string, sha: string): WebviewToHost[] {
  const path = join(root, 'a.ts');
  const slug = 'fixture';
  return [
    { type: 'visible', ids: [sessionId] },
    { type: 'requestProject', path: root, sessionId },
    { type: 'readDiff', path },
    { type: 'git:history', sessionId, requestId: 1, repoRoot: root },
    { type: 'git:commitDiff', sessionId, requestId: 2, sha, root },
    { type: 'git:blame', sessionId, path },
    { type: 'git:headBlob', path, requestId: 3 },
    {
      type: 'git:rangeDiff',
      sessionId,
      requestId: 4,
      base: { kind: 'commit', sha },
      head: { kind: 'working' },
      repoRoot: root,
    },
    { type: 'git:resolveRange', sessionId, requestId: 5, preset: 'unpushed', repoRoot: root },
    { type: 'git:refs', sessionId, requestId: 6, repoRoot: root },
    { type: 'git:switch', sessionId, target: { kind: 'branch', ref: 'main' }, repoRoot: root },
    {
      type: 'review:setMark',
      root,
      mark: { source: 'working', path: 'a.ts', contentHash: 'abc', at: '2026-12-23T00:00:00.000Z' },
      on: true,
    },
    { type: 'review:loadNotes', root },
    { type: 'review:setNotes', root, patch: { op: 'delete', id: 'fixture' } },
    { type: 'repo:pin', sessionId, repoRoot: root },
    { type: 'repo:unpin', sessionId },
    { type: 'repo:context', sessionId, path },
    { type: 'repo:refresh', sessionId, root },
    { type: 'changes:subscribe', sessionIds: [sessionId] },
    { type: 'indexProject', root, seeds: [path] },
    { type: 'resolveModule', sessionId, requestId: 7, fromFile: path, specifier: './a' },
    { type: 'searchFiles', sessionId, root, query: '' },
    { type: 'contentSearch', sessionId, requestId: 8, root, query: { text: 'fixture' } },
    { type: 'pathExists', path },
    { type: 'resolvePathToken', sessionId, requestId: 9, tokens: [{ alts: ['a.ts'] }] },
    { type: 'validateCommits', sessionId, tokens: [sha] },
    { type: 'readDir', path: root },
    { type: 'readFile', path },
    { type: 'md:image', requestId: 10, path },
    { type: 'watchFiles', paths: [path] },
    { type: 'html:canPreview', requestId: '11', path },
    { type: 'plan:load', root, slug },
    { type: 'plan:write', root, slug, markdown: '# Fixture', base: null },
    { type: 'plan:setComments', root, slug, patch: { type: 'delete', id: 'fixture' } },
  ];
}

it('dispatches Desktop workbench messages through the local pipe and returns replies to that window', async () => {
  const e = await startEngine();
  const cwd = e.work;
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git('init', '-qb', 'main');
  writeFileSync(join(cwd, 'a.ts'), 'export const fixture = 1;\n');
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '-qm',
    'Fixture',
  );
  const sha = git('rev-parse', 'HEAD').trim();
  const {
    result: { sessionId },
  } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(await e.call('sessions.create', { agentId: 'cli:claude', home: cwd }));

  const platform = process.platform === 'win32' ? 'win32' : 'posix';
  const names = instanceNames(e.userData, process.platform, tmpdir());
  const pipe = new PipeTransport(names.serverEndpoint, platform);
  const services = e.services();
  e.emitTo.mockImplementation((peer, type, data) =>
    pipe.emitTo(peer, type as ServerEvent, data as never),
  );
  const secret = 'network-services-fixture';
  const version = '9.9.9';
  const namedCalls: string[] = [];
  const shell = compose({
    transport: pipe,
    core: services.core,
    version,
    instance: names.instance,
    logPath: join(e.userData, 'fixture.log'),
    exit: vi.fn(),
    dispatch(request, peer) {
      if (request.method === 'workbench.call') {
        const call = z.object({ call: z.string() }).parse(request.params);
        namedCalls.push(call.call);
      }
      return services.dispatch(request, peer);
    },
    disconnected: services.disconnected,
    connected: services.connected,
    secret,
  });
  const servers: ServerClient[] = [];
  onTestFinished(async () => {
    for (const server of servers) server.close();
    await pipe.close();
  });
  expect(await pipe.listen(shell.handle)).toBe(true);
  const deliver = vi.fn<(windowId: number, message: HostToWebview) => void>();
  const failed = vi.fn();
  const client = createWorkbenchClient({
    whenReady: async () => {},
    connect() {
      const server = new ServerClient({
        endpoint: names.serverEndpoint,
        appVersion: version,
        readSecret: () => secret,
        log() {},
      });
      servers.push(server);
      return server;
    },
    folders: () => [cwd],
    repos() {},
    deliver,
    failed,
  });
  for (const message of messages(cwd, sessionId, sha)) {
    await expect(client.post(7, message), message.type).resolves.toBeUndefined();
  }
  await expect(client.call(7, 'gitAction', [{ root: cwd, op: 'stageAll' }])).resolves.toMatchObject(
    { ok: true },
  );
  const source = join(cwd, 'a.ts');
  const lsp = [
    { type: 'lsp:open', path: source, languageId: 'typescript', version: 1, text: 'export {}' },
    { type: 'lsp:change', path: source, version: 2, text: 'export const newer = 2' },
    { type: 'lsp:visible', paths: [source] },
    {
      type: 'lsp:request',
      requestId: 'navigation',
      path: source,
      version: 2,
      op: 'definition',
      line: 0,
      character: 0,
    },
    { type: 'lsp:cancel', requestId: 'navigation' },
    { type: 'lsp:statusSnapshot' },
    { type: 'lsp:trustState' },
    { type: 'lsp:trustRequest', path: source, languageId: 'typescript' },
    { type: 'lsp:trustAnswer', promptId: 'no-such-prompt', choice: 'deny' },
    { type: 'lsp:trustRevoke', path: cwd },
    { type: 'lsp:restart', languageId: 'typescript' },
    { type: 'lsp:close', path: source },
  ] satisfies LspMessage[];
  for (const msg of lsp) {
    await client.languages(7, { epoch: 'test', msg });
    expect(namedCalls).toContain(msg.type);
  }
  const destination = join(cwd, 'copied.ts');
  const moved = join(cwd, 'moved.ts');
  await expect(
    client.change(7, 'writeFile', [source, 'export const fixture = 2;\n']),
  ).resolves.toMatchObject({ ok: true });
  await expect(client.change(7, 'fsCopy', [source, destination])).resolves.toMatchObject({
    ok: true,
  });
  await expect(client.change(7, 'fsMove', [destination, moved])).resolves.toMatchObject({
    ok: true,
  });
  await expect(
    client.change(7, 'fsMutate', [{ op: 'remove', path: moved }]),
  ).resolves.toMatchObject({ ok: true });
  const external = join(e.userData, 'outside.txt');
  writeFileSync(external, 'outside');
  await expect(client.importFiles(7, [external], cwd)).resolves.toMatchObject({ ok: true });
  await vi.waitFor(() => {
    const replies = deliver.mock.calls;
    expect(replies.every(([window]) => window === 7)).toBe(true);
    const types = new Set(replies.map(([, message]) => message.type));
    for (const type of [
      'fileContent',
      'searchResults',
      'contentSearchResults',
      'projectFiles',
      'pathExistsResult',
      'git:historyResult',
      'review:marks',
      'review:notes',
      'plan:doc',
    ])
      expect(types).toContain(type);
  });
  expect(failed).not.toHaveBeenCalled();
  client.close(7);
}, 45000);

it('restores the pinned repository in a fresh engine without a second pin request', async () => {
  const e = await startEngine();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: e.work, encoding: 'utf8' });
  git('init', '-qb', 'main');
  const {
    result: { sessionId },
  } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(await e.call('sessions.create', { agentId: 'cli:claude', home: e.work }));
  const client = 'window';
  const post = (message: object) => e.call('workbench.post', { client, message });
  const show = async () => {
    await e.call('workbench.open', { client });
    await post({ type: 'visible', ids: [sessionId] });
  };
  const overlay = (fields: object) =>
    expect(e.emitTo.mock.calls).toContainEqual([
      e.peer,
      'workbench.repos',
      {
        client,
        sessions: expect.objectContaining({ [sessionId]: expect.objectContaining(fields) }),
      },
    ]);
  await show();
  await vi.waitFor(() =>
    overlay({ repos: expect.arrayContaining([expect.objectContaining({ root: e.work })]) }),
  );
  await post({ type: 'repo:pin', sessionId, repoRoot: e.work });
  await vi.waitFor(() => overlay({ pinnedRepoRoot: e.work }));
  await e.restart();
  e.emitTo.mockClear();
  await show();
  await vi.waitFor(() => overlay({ pinnedRepoRoot: e.work }));
});
