import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LspManager } from '@conduit/node-support/workbench/lsp-manager';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createLanguageServers, LSP_MAX_CHARS, LSP_MAX_DOCS } from './window-lsp';

it('only the machine owner grants trust, and other clients stay Restricted', async () => {
  const userData = testTempDir('lsp-data-'),
    root = realpathSync.native(testTempDir('lsp-root-')),
    path = join(root, 'main.go');
  const host = createLanguageServers({ userData });
  const scope = { roots: () => [root], allow: () => true, emit: vi.fn() };
  const owner = host.open({ ...scope, who: 'local' });
  const other = host.open({ ...scope, who: { person: 'remote', device: 'other', via: 'client' } });
  try {
    const request = { type: 'lsp:trustRequest' as const, path, languageId: 'go' };
    expect(await other.lsp(request)).toEqual({ ok: false, promptId: null });
    const prompt = await owner.lsp(request);
    if (!('promptId' in prompt && prompt.promptId)) throw Error('Expected a prompt');
    const grant = {
      type: 'lsp:trustAnswer' as const,
      promptId: prompt.promptId,
      choice: 'trust' as const,
    };
    expect(await other.lsp(grant)).toEqual({ ok: false });
    expect(await owner.lsp(grant)).toEqual({ ok: true });
    expect(JSON.parse(readFileSync(join(userData, 'workspace-trust.json'), 'utf8'))).toEqual({
      trusted: [root],
    });
    expect(await other.lsp({ type: 'lsp:trustState' })).toEqual({ trusted: [], prompt: null });
    expect(
      await other.lsp({ type: 'lsp:open', path, languageId: 'go', version: 1, text: '' }),
    ).toEqual({ serverKey: null, state: 'restricted' });
    expect(
      await other.lsp({
        type: 'lsp:request',
        path,
        requestId: 'q',
        line: 0,
        character: 0,
        op: 'hover',
        version: 1,
      }),
    ).toEqual({ kind: 'unavailable', reason: 'restricted' });
    expect(await other.lsp({ type: 'lsp:trustRevoke', path: root })).toEqual({ ok: false });
    expect(await owner.lsp({ type: 'lsp:trustState' })).toEqual({ trusted: [root], prompt: null });
  } finally {
    other.close();
    owner.close();
    host.close();
  }
});
it('loads the existing trust file and rejects symlink escapes, closed clients and malformed calls', async () => {
  const userData = testTempDir('lsp-data-'),
    root = testTempDir('lsp-root-');
  writeFileSync(join(userData, 'workspace-trust.json'), JSON.stringify({ trusted: [root] }));
  symlinkSync(userData, join(root, 'escape'), 'junction');
  const host = createLanguageServers({ userData });
  const client = host.open({ who: 'local', roots: () => [root], allow: () => true, emit: vi.fn() });
  try {
    expect(await client.lsp({ type: 'lsp:trustState' })).toEqual({ trusted: [root], prompt: null });
    expect(
      await client.lsp({
        type: 'lsp:open',
        path: join(root, 'escape', 'main.go'),
        languageId: 'go',
        text: '',
        version: 1,
      }),
    ).toEqual({ serverKey: null, state: 'restricted' });
    expect(await client.lsp({ type: 'lsp:trustAnswer', promptId: '', choice: 'trust' })).toEqual({
      ok: false,
    });
    client.close();
    expect(await client.lsp({ type: 'lsp:trustRevoke', path: root })).toEqual({ ok: false });
  } finally {
    host.close();
  }
});
it('shares trust changes only with connected local windows and persists revocation', async () => {
  const userData = testTempDir('lsp-data-'),
    root = testTempDir('lsp-root-');
  const host = createLanguageServers({ userData });
  const emit = vi.fn(),
    remote = vi.fn();
  const scope = { roots: () => [root], allow: () => true };
  const first = host.open({ ...scope, who: 'local', emit: vi.fn() });
  const second = host.open({ ...scope, who: 'local', emit });
  host.open({ ...scope, who: { via: 'client', person: 'owner', device: 'other' }, emit: remote });
  try {
    const request = await first.lsp({
      type: 'lsp:trustRequest',
      path: join(root, 'main.go'),
      languageId: 'go',
    });
    if (!('promptId' in request && request.promptId)) throw Error('Missing trust prompt');
    expect(
      await second.lsp({ type: 'lsp:trustAnswer', promptId: request.promptId, choice: 'trust' }),
    ).toEqual({ ok: true });
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'lsp:trust', trusted: [root] }),
    );
    second.close();
    emit.mockClear();
    await first.lsp({ type: 'lsp:trustRevoke', path: root });
    expect(JSON.parse(readFileSync(join(userData, 'workspace-trust.json'), 'utf8'))).toEqual({
      trusted: [],
    });
    expect(emit).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  } finally {
    host.close();
  }
});

it('keeps unapproved clients out of the manager and lets the owner navigate to outside targets', async () => {
  const userData = testTempDir('lsp-data-'),
    root = testTempDir('lsp-root-');
  const host = createLanguageServers({ userData });
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const handle = vi.spyOn(LspManager.prototype, 'handle');
  const scope = { roots: () => [root], allow: () => true, emit: vi.fn() };
  const local = host.open({ ...scope, who: 'local' });
  const path = join(root, 'main.go');
  const req = {
    type: 'lsp:request',
    op: 'definition',
    path,
    requestId: 'r',
    version: 1,
    line: 0,
    character: 0,
  };
  try {
    for (const via of ['agent', 'client'] as const) {
      const remote = host.open({
        ...scope,
        who:
          via === 'agent'
            ? { person: 'a', device: 'b', via, session: 's' }
            : { person: 'a', device: 'b', via },
      });
      for (const msg of [
        { type: 'lsp:open', path, languageId: 'go', text: '', version: 1 },
        req,
        { type: 'lsp:visible', paths: [path] },
        { type: 'lsp:restart', languageId: 'go' },
        { type: 'lsp:trustRequest', path, languageId: 'go' },
      ])
        await remote.lsp(msg);
      expect(await remote.lsp({ type: 'lsp:statusSnapshot' })).toEqual({
        servers: [],
        languages: [],
      });
      remote.close();
    }
    expect(handle).not.toHaveBeenCalled();
    const point = { line: 0, character: 0 },
      range = { start: point, end: point };
    const paths = [path, join(userData, 'other.go')];
    handle.mockResolvedValueOnce({
      kind: 'locations',
      locations: paths.map((path) => ({ path, range })),
      targets: paths.map((path) => ({ path, text: 'source' })),
      dropped: 1,
    });
    expect(await local.lsp(req)).toEqual({
      kind: 'locations',
      locations: paths.map((path) => ({ path, range })),
      targets: paths.map((path) => ({ path, text: 'source' })),
      dropped: 1,
    });
  } finally {
    handle.mockRestore();
    host.close();
  }
});

function sharedHost(root = testTempDir('shared-root-')) {
  const userData = testTempDir('shared-trust-');
  let starts = true;
  const listeners = new Set<() => void>();
  const host = createLanguageServers({
    userData,
    machine: () => 'here',
    access: {
      decide(who, action, on) {
        if (
          on.kind === 'machine' &&
          on.id === 'here' &&
          starts &&
          (who.person === 'owner' || (action === 'session.start' && who.person === 'starter'))
        )
          return { ok: true, files: who.person === 'owner' ? 'owner' : 'filtered' };
        return { ok: false, error: 'no_access' };
      },
      onChanged(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  });
  function open(person: string, agent = false) {
    const emit = vi.fn();
    const client = host.open({
      who: agent
        ? { via: 'agent', person, device: 'a', session: 's' }
        : { via: 'client', person, device: 'b' },
      roots: () => [root],
      allow: () => true,
      emit,
    });
    return { ...client, emit };
  }
  const path = join(root, 'main.go');
  const doc = { type: 'lsp:open', languageId: 'go', path, text: '', version: 1 };
  async function trust() {
    const owner = open('owner');
    const q = await owner.lsp({ type: 'lsp:trustRequest', path, languageId: 'go' });
    if (!('promptId' in q && q.promptId)) throw Error('Expected a trust prompt');
    expect(
      await owner.lsp({ type: 'lsp:trustAnswer', promptId: q.promptId, choice: 'trust' }),
    ).toEqual({ ok: true });
    return owner;
  }
  return {
    host,
    root,
    open,
    trust,
    doc,
    setStart(value: boolean) {
      starts = value;
      for (const fn of listeners) fn();
    },
  };
}
it('allows the owner’s client to manage trust and restart, and starters only to navigate trusted folders', async () => {
  const { host, root, open, trust, doc } = sharedHost();
  try {
    const starter = open('starter');
    expect(await starter.lsp(doc)).toMatchObject({ state: 'restricted' });
    const owner = await trust();
    expect(await owner.lsp({ type: 'lsp:restart', languageId: 'go' })).toEqual({ ok: true });
    expect(await owner.lsp({ type: 'lsp:trustState' })).toMatchObject({ trusted: [root] });
    expect(await starter.lsp(doc)).toMatchObject({ serverKey: expect.any(String) });
    expect(await starter.lsp({ ...doc, path: join(root, '.env') })).toMatchObject({
      state: 'restricted',
    });
    expect(
      await starter.lsp({ type: 'lsp:trustRequest', path: doc.path, languageId: 'go' }),
    ).toEqual({ ok: false, promptId: null });
    expect(await starter.lsp({ type: 'lsp:trustState' })).toEqual({ trusted: [], prompt: null });
    expect(await starter.lsp({ type: 'lsp:restart', languageId: 'go' })).toEqual({ ok: false });
    expect(await starter.lsp({ type: 'lsp:trustRevoke', path: root })).toEqual({ ok: false });
    expect(starter.emit.mock.calls.some(([msg]) => msg.type === 'lsp:trust')).toBe(false);
    for (const client of [open('writer'), open('owner', true), open('starter', true)])
      expect(await client.lsp(doc)).toMatchObject({ state: 'restricted' });
    expect(await owner.lsp({ type: 'lsp:trustRevoke', path: root })).toEqual({ ok: true });
    expect(await starter.lsp(doc)).toMatchObject({ state: 'restricted' });
  } finally {
    host.close();
  }
});
it.skipIf(process.platform === 'win32')(
  'lets only the owner trust a linked project, for a guest too',
  async () => {
    const base = realpathSync.native(testTempDir('shared-linked-'));
    mkdirSync(join(base, 'real'));
    symlinkSync(join(base, 'real'), join(base, 'link'));
    const { host, root, open, doc } = sharedHost(join(base, 'link'));
    try {
      const [starter, owner] = [open('starter'), open('owner')];
      const ask = { type: 'lsp:trustRequest', path: doc.path, languageId: 'go' };
      expect(await starter.lsp(ask)).toEqual({ ok: false, promptId: null });
      const asked = await owner.lsp(ask);
      if (!('promptId' in asked && asked.promptId)) throw Error('Expected a trust prompt');
      expect(owner.emit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          prompt: expect.objectContaining({ folder: root, real: join(base, 'real'), parent: null }),
        }),
      );
      const trust = { type: 'lsp:trustAnswer', promptId: asked.promptId, choice: 'trust' };
      expect(await starter.lsp(trust)).toEqual({ ok: false });
      expect(await starter.lsp(doc)).toMatchObject({ state: 'restricted' });
      expect(await owner.lsp(trust)).toEqual({ ok: true });
      expect(await starter.lsp(doc)).toMatchObject({ serverKey: expect.any(String) });
      expect(starter.emit.mock.calls.some(([msg]) => msg.type === 'lsp:trust')).toBe(false);

      rmSync(root);
      mkdirSync(join(base, 'other'));
      symlinkSync(join(base, 'other'), root);
      expect(await open('starter').lsp(doc)).toMatchObject({ state: 'restricted' });

      rmSync(root);
      mkdirSync(root);
      expect(await open('starter').lsp(doc)).toMatchObject({ state: 'restricted' });
    } finally {
      host.close();
    }
  },
);
it('drops a starter’s documents immediately on loss of start access and suppresses late replies', async () => {
  const { host, open, trust, doc, setStart } = sharedHost();
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const drop = vi.spyOn(LspManager.prototype, 'dropWebContents');
  try {
    await trust();
    const starter = open('starter');
    expect(await starter.lsp(doc)).toMatchObject({ serverKey: expect.any(String) });
    const pending = starter.lsp({ type: 'lsp:statusSnapshot' });
    setStart(false);
    expect(drop).toHaveBeenCalled();
    setStart(true);
    expect(await pending).toEqual({ servers: [], languages: [] });
    expect(await starter.lsp({ ...doc, type: 'lsp:change', version: 2 })).toEqual({ ok: false });
  } finally {
    host.close();
    drop.mockRestore();
  }
});

it('checks every pathless rule and trust revocation before entering the manager', async () => {
  const root = testTempDir('trust-');
  const host = createLanguageServers({ userData: testTempDir('trust-data-') });
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const handle = vi.spyOn(LspManager.prototype, 'handle');
  const allow = vi.fn(() => false);
  const client = host.open({ who: 'local', roots: () => [root], allow, emit: vi.fn() });
  try {
    for (const msg of [
      { type: 'lsp:restart', languageId: 'go' },
      { type: 'lsp:trustState' },
      { type: 'lsp:trustAnswer', promptId: 'p', choice: 'trust' },
      { type: 'lsp:trustRevoke', path: root },
      { type: 'lsp:cancel', requestId: 'q' },
      { type: 'lsp:statusSnapshot' },
      { type: 'lsp:visible', paths: [] },
    ]) {
      await client.lsp(msg);
    }
    expect(handle).not.toHaveBeenCalled();
    expect(allow).toHaveBeenCalledTimes(7);
  } finally {
    handle.mockRestore();
    host.close();
  }
});
it('rechecks access after a reply and filters server snapshots and live status by root', async () => {
  const root = testTempDir('live-'),
    other = testTempDir('hidden-');
  const host = createLanguageServers({ userData: testTempDir('data-') });
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const handle = vi.spyOn(LspManager.prototype, 'handle');
  let allowed = true;
  const emit = vi.fn();
  const client = host.open({ who: 'local', roots: () => [root], allow: () => allowed, emit });
  const servers = [root, other].map((root, i) => ({
    root,
    serverKey: `s${i}`,
    state: 'ready' as const,
    languageId: 'go',
    pid: 1,
    busy: false,
  }));
  try {
    handle.mockResolvedValueOnce({ servers, languages: [] });
    expect(await client.lsp({ type: 'lsp:statusSnapshot' })).toEqual({
      servers: [servers[0]],
      languages: [],
    });
    const manager = handle.mock.contexts[0];
    if (!(manager instanceof LspManager)) throw Error('Missing manager');
    for (const s of servers) manager['deps'].broadcastStatus(s);
    expect(emit.mock.calls).toEqual([[{ type: 'lsp:status', root, status: servers[0] }]]);
    handle.mockImplementationOnce(async () => {
      allowed = false;
      return { kind: 'empty', adHocRoot: false };
    });
    expect(
      await client.lsp({
        type: 'lsp:request',
        path: join(root, 'main.go'),
        op: 'hover',
        line: 0,
        character: 0,
        version: 1,
        requestId: 'q',
      }),
    ).toEqual({ kind: 'unavailable', reason: 'restricted' });
  } finally {
    handle.mockRestore();
    host.close();
  }
});
it('a starter cannot raise a prompt with visible, open or request and loses held files on revocation', async () => {
  const { host, open, doc, trust } = sharedHost();
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const handle = vi.spyOn(LspManager.prototype, 'handle'),
    drop = vi.spyOn(LspManager.prototype, 'dropDocument');
  let allowed = true;
  const owner = open('owner');
  const client = host.open({
    who: { via: 'client', person: 'starter', device: 's' },
    roots: () => [join(doc.path, '..')],
    allow: () => allowed,
    emit: vi.fn(),
  });
  try {
    await client.lsp({ type: 'lsp:visible', paths: [doc.path] });
    await client.lsp(doc);
    await client.lsp({
      type: 'lsp:request',
      path: doc.path,
      op: 'hover',
      line: 0,
      character: 0,
      version: 1,
      requestId: 'q',
    });
    expect(handle).not.toHaveBeenCalled();
    expect(owner.emit).not.toHaveBeenCalled();
    await trust();
    expect(await client.lsp(doc)).toMatchObject({ serverKey: expect.any(String) });
    allowed = false;
    host.sync();
    expect(drop).toHaveBeenCalled();
  } finally {
    handle.mockRestore();
    drop.mockRestore();
    host.close();
  }
});

it('keeps valid visible documents and drops only the one whose session ended', async () => {
  const a = testTempDir('a-'),
    b = testTempDir('b-');
  let roots = [a, b];
  const host = createLanguageServers({ userData: testTempDir('data-') });
  const client = host.open({ who: 'local', allow: () => true, roots: () => roots, emit: vi.fn() });
  const paths = [join(a, 'a.go'), join(b, 'b.go')];
  try {
    for (const path of paths)
      await client.lsp({ type: 'lsp:open', path, languageId: 'go', version: 1, text: '' });
    roots = [a];
    host.sync();
    expect(await client.lsp({ type: 'lsp:visible', paths })).toEqual({ ok: true });
    expect(
      await client.lsp({ type: 'lsp:change', path: paths[0], version: 2, text: 'kept' }),
    ).toEqual({ ok: true });
    roots = [a, b];
    expect(
      await client.lsp({ type: 'lsp:change', path: paths[1], version: 2, text: 'gone' }),
    ).toEqual({ ok: false });
  } finally {
    host.close();
  }
});

it('scopes roots and status to each starter and ends the displayed status on loss of trust', async () => {
  const { host, root, trust } = sharedHost();
  const sub = join(root, 'sub');
  mkdirSync(sub);
  const path = join(sub, 'a.go');
  writeFileSync(join(root, 'go.mod'), 'module m');
  const emit = vi.fn();
  const client = host.open({
    who: { via: 'client', person: 'starter', device: 'a' },
    roots: () => [sub],
    allow: () => true,
    emit,
  });
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const handle = vi.spyOn(LspManager.prototype, 'handle');
  try {
    const owner = await trust();
    const msg = { type: 'lsp:open', path, languageId: 'go', text: 'writer', version: 1 };
    writeFileSync(path, 'disk');
    expect(await owner.lsp(msg)).toMatchObject({ serverKey: 'go:' + root });
    expect(await client.lsp(msg)).toMatchObject({ serverKey: 'go:' + sub });
    const manager = handle.mock.contexts[0];
    if (!(manager instanceof LspManager)) throw Error('Missing manager');
    const status = {
      serverKey: 'go:' + sub,
      languageId: 'go',
      root: sub,
      state: 'ready' as const,
      pid: 12,
      progress: 'withheld',
    };
    manager['deps'].broadcastStatus(status);
    expect(emit.mock.calls.at(-1)?.[0].status).toEqual({
      ...status,
      pid: null,
      progress: undefined,
    });
    expect(manager['deps'].canUse?.(handle.mock.calls.at(-1)?.[0] ?? -1, path, root)).toBe(false);
    handle.mockResolvedValueOnce({
      servers: [{ ...status, busy: false, statusMessage: 'withheld' }],
      languages: [],
    });
    expect(JSON.stringify(await client.lsp({ type: 'lsp:statusSnapshot' }))).not.toContain(
      'withheld',
    );
    handle.mockResolvedValueOnce({
      kind: 'unavailable',
      reason: 'server-error',
      detail: 'withheld',
    });
    expect(
      await client.lsp({
        type: 'lsp:request',
        path,
        version: 1,
        line: 0,
        character: 0,
        requestId: 'q',
        op: 'hover',
      }),
    ).toEqual({ kind: 'unavailable', reason: 'server-error' });
    await owner.lsp({ type: 'lsp:trustRevoke', path: root });
    expect(emit.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'lsp:status',
      status: { root: sub, state: 'restricted', pid: null },
    });
  } finally {
    handle.mockRestore();
    host.close();
  }
});

it('rejects links to protected files and untrusted real paths inside the session', async () => {
  const { host, root, trust, doc } = sharedHost();
  const second = testTempDir('other-');
  const starter = host.open({
    who: { via: 'client', person: 'starter', device: 'a' },
    roots: () => [root, second],
    allow: () => true,
    emit: vi.fn(),
  });
  try {
    await trust();
    for (const [name, target] of [
      ['secret.go', join(root, '.env')],
      ['other.go', join(second, 'a.go')],
    ]) {
      writeFileSync(target, 'disk');
      const path = join(root, name);
      symlinkSync(target, path);
      expect(await starter.lsp({ ...doc, path })).toEqual({ serverKey: null, state: 'restricted' });
    }
  } finally {
    host.close();
  }
});
it('charges local and remote owner windows to the same reserved places', async () => {
  const { host, root, open } = sharedHost();
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const handle = vi.spyOn(LspManager.prototype, 'handle');
  try {
    const local = host.open({
      who: 'local',
      roots: () => [root],
      allow: () => true,
      emit: vi.fn(),
    });
    for (const window of [local, open('owner'), open('starter')])
      await window.lsp({ type: 'lsp:statusSnapshot' });
    const people = handle.mock.calls.map(([id], i) => {
      const manager = handle.mock.contexts[i];
      if (!(manager instanceof LspManager)) throw Error('Missing manager');
      return manager['deps'].person?.(id);
    });
    expect(people.slice(0, 2)).toEqual(['owner', 'owner']);
    expect(people[2]).toBe('starter:starter');
  } finally {
    handle.mockRestore();
    host.close();
  }
});

it('keeps no more open documents for a client than a person needs', async () => {
  const root = testTempDir('lsp-root-');
  const handle = vi.spyOn(LspManager.prototype, 'handle').mockResolvedValue({
    serverKey: 'go',
    state: 'ready',
  });
  const dropped = vi.spyOn(LspManager.prototype, 'dropDocument');
  const host = createLanguageServers({ userData: testTempDir('lsp-data-') });
  const open = () =>
    host.open({ who: 'local', roots: () => [root], allow: () => true, emit: vi.fn() });
  const file = (i: number) => join(root, `${i}.go`);
  const [one, two] = [open(), open()];
  const opens = (window: typeof one, i: number, text = '') =>
    window.lsp({ type: 'lsp:open', path: file(i), languageId: 'go', version: 1, text });
  const [refused, taken] = [{ state: 'restricted' }, { state: 'ready' }];
  try {
    for (let i = 0; i < LSP_MAX_DOCS; i++) expect(await opens(one, i)).toMatchObject(taken);
    handle.mockClear();
    expect(await opens(one, LSP_MAX_DOCS)).toMatchObject(refused);
    expect(handle).not.toHaveBeenCalled();
    // One that is open already, another window, and after one was closed.
    expect(await opens(one, 0)).toMatchObject(taken);
    expect(await opens(two, 0)).toMatchObject(taken);
    await one.lsp({ type: 'lsp:close', path: file(1) });
    expect(await opens(one, LSP_MAX_DOCS)).toMatchObject(taken);

    const half = 'x'.repeat(LSP_MAX_CHARS / 2);
    expect(await opens(two, 1, half)).toMatchObject(taken);
    expect(await opens(two, 2, `${half}x`)).toMatchObject(refused);
    expect(await opens(two, 2, half)).toMatchObject(taken);
    const change = { type: 'lsp:change' as const, path: file(2), version: 2, text: `${half}x` };
    // Its old text makes way for the new one.
    expect(await two.lsp({ ...change, text: half })).toMatchObject(taken);
    handle.mockClear();
    expect(await two.lsp(change)).toEqual({ ok: false });
    expect(handle).not.toHaveBeenCalled();
    // The server would go on with the old text.
    expect(dropped).toHaveBeenCalledExactlyOnceWith(expect.any(Number), file(2));
    expect(await opens(two, 3, half)).toMatchObject(taken);
  } finally {
    host.close();
    handle.mockRestore();
    dropped.mockRestore();
  }
});
