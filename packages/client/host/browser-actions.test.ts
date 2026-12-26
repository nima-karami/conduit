import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { afterEach, expect, it, vi } from 'vitest';

const machine = crypto.randomUUID();
afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});
it('never reports success for untargeted Git or file mutation in the web app', async () => {
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1');
  expect(await bridge.gitAction({ root: '/r', op: 'stageAll' })).toMatchObject({ ok: false });
  expect(await bridge.fsMutate({ op: 'createFile', path: '/r/other' })).toMatchObject({
    ok: false,
  });
  off();
});
it('answers unavailable pickers and clipboard requests and explains desktop-only actions', async () => {
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1');
  const results: string[] = [];
  bridge.subscribe((m) => results.push(m.type));
  bridge.post({ type: 'folder:pick', requestId: 1 });
  bridge.post({ type: 'file:pick', title: 'file', requestId: 2 });
  bridge.post({
    type: 'fs:copyToOsClipboard',
    paths: [qualify(machine, '/a')],
    sessionId: qualify(machine, 's'),
    requestId: 3,
  });
  bridge.post({ type: 'updateRelaunch' });
  bridge.post({ type: 'mcp:attachments:pick', remote: true, keep: [], requestId: 4 });
  bridge.post({
    type: 'mcp:attachment:save',
    messageId: qualify(machine, 'msg'),
    attachmentId: qualify(machine, 'att'),
    requestId: 5,
  });
  expect(results).toEqual(
    expect.arrayContaining([
      'file:picked',
      'folder:picked',
      'fs:osClipboardResult',
      'mcp:attachmentsPicked',
      'mcp:attachmentSaved',
      'error',
    ]),
  );
  off();
});
it('opens only ordinary external links in an isolated browser tab', async () => {
  const open = vi.fn();
  vi.stubGlobal('window', { open });
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1');
  expect(bridge.openExternal('https://example.org/')).toBe(true);
  expect(bridge.openExternal('javascript:void(0)')).toBe(false);
  expect(open).toHaveBeenCalledExactlyOnceWith(
    'https://example.org/',
    '_blank',
    'noopener,noreferrer',
  );
  off();
});
it('does not hand remote imports or remote terminal drops to this computer', async () => {
  const host = { fsImport: vi.fn(), prepareTerminalPaste: vi.fn(), subscribe: vi.fn() };
  vi.stubGlobal('window', { agentDeck: host, addEventListener: vi.fn() });
  const bridge = await import('../bridge');
  expect(await bridge.fsDndImport(['/a'], qualify(machine, '/r'))).toMatchObject({ ok: false });
  expect(
    await bridge.prepareTerminalPaste(
      { sessionId: qualify(machine, 's') },
      { kind: 'drop', files: [{ name: 'a.png', data: new ArrayBuffer(1) }] },
    ),
  ).toMatchObject({ kind: 'error' });
  expect(host.fsImport).not.toHaveBeenCalled();
  expect(host.prepareTerminalPaste).not.toHaveBeenCalled();
});
it('returns request-scoped failures for launches, policy edits and server preferences without a machine', async () => {
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1');
  const results = vi.fn();
  bridge.subscribe(results);
  bridge.post({ type: 'openRepo', agentId: 'a', path: '/foo', requestId: 10 });
  bridge.post({ type: 'updateServerSettings', patch: {}, requestId: 11 });
  bridge.post({ type: 'mcp:policyRetry', requestId: 12 });
  for (const [type, requestId] of [
    ['openRepo:result', 10],
    ['serverSettings:result', 11],
    ['mcp:policyEditResult', 12],
  ])
    expect(results).toHaveBeenCalledWith(expect.objectContaining({ type, requestId }), null);
  off();
});
it('stages remote image bytes on the selected engine and returns its paths unchanged', async () => {
  const { remotePaste } = await import('./browser-actions');
  const { createRemoteCalls } = await import('./remote-session');
  const invoke = vi.fn().mockResolvedValue(['C:\\paste\\a.png']);
  const result = await remotePaste(createRemoteCalls(invoke), 's', {
    kind: 'drop',
    files: [{ name: 'a.png', data: Uint8Array.of(0, 255).buffer }],
  });
  expect(invoke).toHaveBeenCalledWith('pasteFiles', ['s', [{ name: 'a.png', base64: 'AP8=' }]]);
  expect(result).toEqual({ kind: 'paths', paths: ['C:\\paste\\a.png'], windows: true });
});
it('explains language-server changes that have no target machine in the browser', async () => {
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1');
  const results = vi.fn();
  bridge.subscribe(results);
  expect(await bridge.lspInvoke({ type: 'lsp:restart', languageId: 'go' })).toEqual({ ok: false });
  expect(await bridge.lspInvoke({ type: 'lsp:trustRevoke', path: '/r' })).toEqual({ ok: false });
  expect(results).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }), null);
  off();
});
it('rejects a mixed-machine relaunch visibly and completes its request', async () => {
  const bridge = await import('../bridge');
  const results = vi.fn();
  bridge.subscribe(results);
  bridge.post({
    type: 'session:relaunchBatch',
    requestId: 13,
    sessionIds: [qualify(machine, 'a'), 'b'],
  });
  expect(results).toHaveBeenCalledWith(
    { type: 'session:relaunchBatchResult', requestId: 13, relaunched: [] },
    null,
  );
  expect(results).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }), null);
});

it('returns a failure for a cross-machine move, copy, rename or Git operation', async () => {
  const bridge = await import('../bridge');
  const from = qualify(machine, '/a');
  const to = qualify(crypto.randomUUID(), '/b');
  for (const request of [
    () => bridge.fsDndMove(from, to),
    () => bridge.fsDndCopy(from, to),
    () => bridge.fsMutate({ op: 'rename', from, to }),
    () => bridge.gitAction({ op: 'stageAll', root: from, paths: [to] }),
  ])
    await expect(request()).resolves.toMatchObject({ ok: false, error: expect.any(String) });
});
it('answers the web client request for release information', async () => {
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1');
  const result = vi.fn();
  bridge.subscribe(result);
  bridge.post({ type: 'getReleaseNotes' });
  expect(result).toHaveBeenCalledWith(
    { type: 'releaseNotes', version: '1', notes: null, showToast: false },
    null,
  );
  off();
});

it('completes probes and session requests when no single machine can answer', async () => {
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1');
  const result = vi.fn();
  bridge.subscribe(result);
  const sessionId = qualify(machine, 's');
  bridge.post({ type: 'session:addRoot', sessionId, path: '/other', requestId: 1 });
  bridge.post({ type: 'session:locateFolder', sessionId, path: '/other', requestId: 2 });
  bridge.post({ type: 'folder:probe', paths: ['/a', qualify(machine, '/b')], requestId: 3 });
  bridge.post({ type: 'brief:agentPreview', agentId: 'a', requestId: 4 });
  bridge.post({ type: 'launch:preview', agentId: 'a', home: '/a', roots: [], requestId: 5 });
  bridge.post({ type: 'project:deletePreview', id: 'a', requestId: 6 });
  for (const [type, requestId] of [
    ['session:opResult', 1],
    ['session:locateResult', 2],
    ['folder:probeResult', 3],
    ['brief:agentPreviewed', 4],
    ['launch:previewResult', 5],
    ['project:deletePreviewResult', 6],
  ])
    expect(result).toHaveBeenCalledWith(expect.objectContaining({ type, requestId }), null);
  off();
});

it('persists local and qualified remote files with their own session', async () => {
  const post = vi.fn();
  vi.stubGlobal('window', { agentDeck: { post, subscribe: vi.fn() }, addEventListener: vi.fn() });
  const bridge = await import('../bridge');
  const local = { kind: 'file' as const, path: '/a', sessionId: 's' };
  const remote = { ...local, path: qualify(machine, '/a'), sessionId: qualify(machine, 's') };
  bridge.post({
    type: 'persistDocs',
    docs: [
      local,
      { ...local, path: qualify(machine, '/a') },
      { ...local, sessionId: qualify(machine, 's') },
      remote,
    ],
  });
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: 'persistDocs', docs: [local, remote] });
});

it('a log line about another machine is written here without an error', async () => {
  const post = vi.fn();
  vi.stubGlobal('window', { agentDeck: { post, subscribe: vi.fn() }, addEventListener: vi.fn() });
  const bridge = await import('../bridge');
  const heard = vi.fn();
  bridge.subscribe(heard);
  const line = { scope: 'terminal', data: { sessionId: qualify(machine, 's') } };
  bridge.logToHost('attached', line);
  expect(heard).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: 'log', message: 'attached', ...line });
});

it('a person without any session gets an empty list in the browser, also beside an empty machine', async () => {
  const bridge = await import('../bridge');
  const { createStateMerger } = await import('./router');
  const off = bridge.installBrowserShell('1');
  const merge = createStateMerger<Extract<HostToWebview, { type: 'state' }>>();
  let shown: ReturnType<typeof merge> = null;
  bridge.subscribe((message, from = null) => {
    if (message.type === 'state') shown = merge(message, from);
  });
  bridge.post({ type: 'ready' });
  expect(shown).toMatchObject({ sessions: [], sessionsLoaded: true });
  if (!shown) throw Error('No list');
  expect(merge(shown, machine)).toMatchObject({ sessions: [], sessionsLoaded: true });
  off();
});

it('reports clipboard denial and rejects oversized drops before sending bytes', async () => {
  const { remotePaste } = await import('./browser-actions');
  const { createRemoteCalls } = await import('./remote-session');
  const invoke = vi.fn();
  const calls = createRemoteCalls(invoke);
  vi.stubGlobal('navigator', {
    clipboard: { readText: vi.fn().mockRejectedValue(Error('denied')) },
  });
  expect(await remotePaste(calls, 's', { kind: 'clipboard' })).toMatchObject({ kind: 'error' });
  expect(
    await remotePaste(calls, 's', {
      kind: 'drop',
      files: [{ name: 'image.png', data: new ArrayBuffer(8 * 1024 * 1024 + 1) }],
    }),
  ).toMatchObject({ kind: 'error' });
  expect(invoke).not.toHaveBeenCalled();
});
