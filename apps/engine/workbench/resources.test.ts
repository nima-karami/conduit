import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import { CALL_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { expect, it, vi } from 'vitest';
import { type Frame, UnreadableCall } from '../network/session/dispatch';
import { createResources } from './resources';

const machine = '0b8f5b3e-5a0d-4c53-9f39-0d1f2a3b4c5d';
const who: Principal = { person: 'p', device: 'd', via: 'client' };
const roots: Record<string, string[]> = {
  mine: ['/work/site', '/work/lib'],
  theirs: ['/work/secret', '/work/site'],
  ended: ['/work/old'],
};
/** The person may use `mine` only. */
const decide: AccessCheck['decide'] = (_who, _action, on) =>
  on.kind === 'session' && on.session === 'mine'
    ? { ok: true, files: 'filtered' }
    : { ok: false, error: 'no_access' };
const access: AccessCheck = {
  decide,
  apply: async () => ({ ok: true, value: undefined }),
  onChanged: () => () => {},
};
const resolver = (over = {}) =>
  createResources({
    access,
    machine: () => machine,
    // `theirs` first: the order must not decide who gets in.
    sessions: { all: () => ['theirs', 'mine', 'ended'], roots: (id) => roots[id] ?? [] },
    requestSession: () => null,
    askedBy: (askId) => (askId === 'ask' ? 'theirs' : null),
    previewRoot: (token) =>
      new Map([
        ['site000000000000', '/work/site'],
        ['secret0000000000', '/work/secret'],
      ]).get(token),
    ...over,
  });
const post = (message: unknown, over = {}, by: Principal = who) =>
  resolver(over)({ kind: 'workbench', body: { post: message } }, 'workbench', by);
const call = (name: string, ...args: unknown[]) =>
  resolver()(
    { kind: 'workbench', body: { id: crypto.randomUUID(), call: name, args } },
    'workbench',
    who,
  );
const session = (id: string) => ({ kind: 'session', machine, session: id });
const denied = (ask: () => unknown) => {
  try {
    return ask() === null;
  } catch (error) {
    if (error instanceof UnreadableCall) return true;
    throw error;
  }
};

it('names the session a message is about', () => {
  expect(post({ type: 'kill', id: 'mine' })).toEqual([session('mine')]);
  expect(post({ type: 'rename', id: 'theirs', name: 'x' })).toEqual([session('theirs')]);
});

it('looks up the session that owns a request rather than accepting one from the answer', () => {
  const answer = {
    type: 'mcp:requestAnswer',
    requestId: 'r',
    answer: { outcome: 'approved' },
    session: 'mine',
  };
  expect(post(answer, { requestSession: () => 'theirs' })).toEqual([session('theirs')]);
  expect(denied(() => post({ ...answer, requestId: [] }))).toBe(true);
});
it('knows by itself whose question an answer is for', () => {
  const answer = { type: 'mcp:askAnswer', askId: 'ask', answer: 'approve' };
  expect(post(answer)).toEqual([session('theirs')]);
  expect(post({ ...answer, callerSessionId: 'mine', sessionId: 'mine' })).toEqual([
    session('theirs'),
  ]);
  // It has ended, and the person has to hear that.
  expect(post({ ...answer, askId: 'ended' })).toEqual([]);
  expect(denied(() => post({ ...answer, askId: ['ask', 'ended'] }))).toBe(true);
});

it('names a session the person can use when several hold the file', () => {
  expect(post({ type: 'readFile', path: '/work/site/a.ts' })).toEqual([session('mine')]);
  expect(call('writeFile', '/work/site/a.ts', 'x')).toEqual([session('mine')]);
});

it('routes only an owner’s review commands to the session below a repository root', () => {
  const ownerAccess: AccessCheck = {
    ...access,
    decide: (...args) =>
      args[1] === 'machine.settings' && args[2].kind === 'machine'
        ? { ok: true, files: 'owner' }
        : decide(...args),
  };
  const root = '/work';
  for (const message of [
    { type: 'review:loadNotes', root },
    { type: 'review:setNotes', root, patch: { op: 'delete', id: 'note' } },
    { type: 'review:setMark', root, mark: {}, on: false },
  ]) {
    expect(post(message, { access: ownerAccess })).toEqual([session('mine')]);
    expect(post(message)).toBeNull();
  }
  expect(post({ type: 'readFile', path: '/work/README' }, { access: ownerAccess })).toBeNull();
});

it('tells a call it cannot read from one that is not allowed', () => {
  expect(() => call('writeFile', '/work/site/a.ts', 'x', null)).toThrow(UnreadableCall);
  expect(() => call('fsMove', '/work/secret/a.ts')).toThrow(UnreadableCall);
  expect(call('writeFile', '/etc/passwd', 'x')).toBeNull();
});

it('names the session that keeps the person out of a file', () => {
  expect(post({ type: 'readFile', path: '/work/secret/a.ts' })).toEqual([session('theirs')]);
});

it.each([
  ['outside every session', '/etc/passwd'],
  ['climbing out of a folder', '/work/site/../../etc/passwd'],
  ['beside a folder with the same start', '/work/site-old/a.ts'],
  ['relative', 'a.ts'],
  ['not text', 7],
])('denies a path that is %s', (_, path) => {
  expect(denied(() => post({ type: 'readFile', path }))).toBe(true);
  expect(denied(() => call('writeFile', path, 'x'))).toBe(true);
  expect(denied(() => call('fsMove', '/work/site/a.ts', path))).toBe(true);
  expect(denied(() => call('fsMutate', { op: 'rename', from: '/work/site/a', to: path }))).toBe(
    true,
  );
});

it('keeps the paths of a message inside the session it names', () => {
  const message = { type: 'git:commitDiff', requestId: 1, sha: 'a', sessionId: 'mine' };
  expect(post({ ...message, root: '/work/lib', path: 'a.ts' })).toEqual([session('mine')]);
  expect(denied(() => post({ ...message, root: '/work/secret' }))).toBe(true);
  expect(denied(() => post({ ...message, root: '/work/lib', path: '../secret/a' }))).toBe(true);
});

it("never reads a relative path from the engine's own folder", () => {
  const here = { sessions: { all: () => ['mine'], roots: () => [process.cwd()] } };
  expect(post({ type: 'readFile', path: `${process.cwd()}/a.ts` }, here)).toEqual([
    session('mine'),
  ]);
  expect(denied(() => post({ type: 'readFile', path: 'a.ts' }, here))).toBe(true);
});

it('names an ended session, whose files can still be read', () => {
  expect(post({ type: 'readFile', path: '/work/old/a.ts' })).toEqual([session('ended')]);
});

it('names the machine and the space of a new agent', () => {
  const start = { type: 'openRepo', path: '/work/site', agentId: 'claude' };
  const here = { kind: 'machine', id: machine };
  const space = '6b0f6c1e-8a53-4f0e-9d53-2f6f1f0a7c11';
  expect(post(start)).toEqual([here]);
  expect(post({ ...start, space })).toEqual([here, { kind: 'space', id: space }]);
  expect(denied(() => post({ ...start, space: '' }))).toBe(true);
  expect(denied(() => post({ ...start, space: 7 }))).toBe(true);
  expect(denied(() => post({ ...start, projectId: 'p1', space }))).toBe(true);
});

it('names both ends of a move', () => {
  expect(call('fsMove', '/work/lib/a', '/work/secret/a')).toEqual([
    session('mine'),
    session('theirs'),
  ]);
});

it('checks every path of a git action against its root', () => {
  const git = (over: object) => call('gitAction', { root: '/work/lib', op: 'stageFile', ...over });
  expect(git({ path: 'a.ts' })).toEqual([session('mine')]);
  expect(git({ path: '/work/lib/a.ts' })).toEqual([session('mine')]);
  expect(denied(() => git({ path: '../secret/a.ts' }))).toBe(true);
  expect(denied(() => git({ paths: ['a.ts', '../secret/a.ts'] }))).toBe(true);
});

it('refuses a call with a field its operation does not use', () => {
  const [mine, other] = ['/work/lib/a', '/work/lib/b'];
  const secret = '/work/secret/a';
  for (const op of ['remove', 'removePermanent', 'createFile', 'createDir']) {
    expect(call('fsMutate', { op, path: mine })).toEqual([session('mine')]);
    expect(call('fsMutate', { op, path: secret })).toEqual([session('theirs')]);
    expect(denied(() => call('fsMutate', { op, path: secret, from: mine, to: other }))).toBe(true);
  }
  const rename = { op: 'rename', from: mine, to: other };
  expect(call('fsMutate', rename)).toEqual([session('mine')]);
  for (const q of [{ ...rename, path: secret }, { op: 'other', path: mine }, { path: mine }])
    expect(denied(() => call('fsMutate', q))).toBe(true);
  expect(denied(() => call('fsMutate', rename, { op: 'remove', path: secret }))).toBe(true);
  expect(denied(() => call('writeFile', mine, 'x', { expected: 'y', path: secret }))).toBe(true);
  expect(denied(() => call('fsMove', mine, other, { onConflict: 'other' }))).toBe(true);
  expect(denied(() => call('gitAction', { root: '/work/lib', op: 'stashPush', path: 'a' }))).toBe(
    true,
  );
});

it('refuses an upload whose name leads to another folder', () => {
  const up = { id: 'u', folder: '/work/lib', base64: '', last: true, onConflict: 'refuse' };
  expect(call('upload', { ...up, name: 'a b.txt' })).toEqual([session('mine')]);
  for (const name of ['../secret/x', '/work/secret/x', '..', '.', '', 'a/b', 'a\0b'])
    expect(
      denied(() => call('upload', { ...up, name })),
      name,
    ).toBe(true);
});

it('refuses to start, resize or send to a terminal here: its own channel does all three', () => {
  expect(denied(() => post({ type: 'term:start', sessionId: 'mine' }))).toBe(true);
  expect(denied(() => post({ type: 'term:resize', sessionId: 'mine' }))).toBe(true);
  expect(denied(() => post({ type: 'term:submit', sessionId: 'mine' }))).toBe(true);
});

it('takes a language server path from a well-formed message only', () => {
  expect(call('lsp:close', { type: 'lsp:close', path: '/work/lib/a.ts' })).toEqual([
    session('mine'),
  ]);
  const change = { type: 'lsp:change', path: '/work/lib/a.ts', version: 1, text: '' };
  expect(call('lsp:change', change)).toEqual([session('mine')]);
  expect(denied(() => call('lsp:close', change))).toBe(true);
  const visible = { type: 'lsp:visible', paths: ['/work/lib/a.ts', '/work/secret/b.ts'] };
  expect(call('lsp:visible', visible)).toEqual([session('mine'), session('theirs')]);
});

it('names nothing for a message that touches nothing', () => {
  expect(post({ type: 'watchFiles', paths: [] })).toEqual([]);
  expect(call('lsp:visible', { type: 'lsp:visible', paths: [] })).toEqual([]);
  expect(call('lsp:cancel', { type: 'lsp:cancel', requestId: 'r' })).toEqual([]);
  expect(call('lsp:statusSnapshot', { type: 'lsp:statusSnapshot' })).toEqual([]);
  expect(call('lsp:statusSnapshot', { type: 'lsp:cancel', requestId: 'r' })).toBeNull();
});

it('denies everything while there is no access check or no network', () => {
  const message = { type: 'readFile', path: '/work/site/a.ts' };
  expect(denied(() => post(message, { access: null }))).toBe(true);
  expect(denied(() => post(message, { machine: () => null }))).toBe(true);
});

it.each([
  ['an unknown message', { type: 'nope' }],
  ['an inherited name', { type: 'toString' }],
  ['a shell message', { type: 'ready' }],
  ['a message about the whole machine', { type: 'duplicate', id: 'mine' }],
  ['a session id that is not one', { type: 'kill', id: { a: 1 } }],
  ['no id or path at all', { type: 'readFile' }],
  ['no message', null],
])('denies %s', (_, message) => {
  expect(denied(() => post(message))).toBe(true);
});

it('asks about the session a previewed page belongs to, whatever path the page makes up', () => {
  const load = (token: string, url: string) =>
    resolver()({ kind: 'preview', body: { id: crypto.randomUUID(), path: url } }, token, who);
  for (const url of ['/index.html', '/../secret/a', '/%zz', '/'])
    expect(load('site000000000000', url), url).toEqual([session('mine')]);
  expect(load('secret0000000000', '/a.html')).toEqual([session('theirs')]);
});

it('takes no call for the saved Library copy from another device, not even from its owner', () => {
  const network = crypto.randomUUID();
  expect(denied(() => call('library.copy', {}))).toBe(true);
  expect(denied(() => call('library.copyFile', { network, path: 'a.md' }))).toBe(true);
});

it('denies a preview or stream nobody opened', () => {
  const id = crypto.randomUUID();
  const frames: Frame[] = [
    { kind: 'preview', body: { id, path: '/' } },
    { kind: 'events', body: { cancel: true } },
  ];
  for (const frame of frames) expect(denied(() => resolver()(frame, 'x', who))).toBe(true);
});

const STILL_DENIED = [
  'timer:set',
  'timer:cancel',
  'timer:renew',
  'timer:sendNow',
  'mcp:compose',
  'mcp:thread:get',
  'mcp:allowMore',
  'mcp:attachment:get',
  'mcp:permissionAnswer',
  'mcp:linkCodexThread',
  'term:start',
  'term:submit',
  'term:resize',
];

/** Each slice that moves one of these handlers to the engine takes its name off this list. */
it('denies what it cannot yet follow to a session', () => {
  const value = {
    session: 'mine',
    space: machine,
    path: '/work/lib',
    relative: 'a',
    text: 'x',
    lookup: 'x',
    address: 'mine',
    nested: {},
  };
  const messages = Object.entries(HOST_RULES).flatMap(([type, rule]) => {
    if (rule.owner !== 'engine' || rule.on !== 'fields') return [];
    const fields = Object.entries(rule.fields).map(([k, kind]) => [k, value[kind]]);
    return denied(() => post({ type, ...Object.fromEntries(fields) })) ? [type] : [];
  });
  expect(messages).toEqual(STILL_DENIED);
  const args: Record<string, unknown[]> = {
    writeFile: ['/work/lib/a', ''],
    readFileChunk: [{ path: '/work/lib/a', offset: 0 }],
    readTree: [{ path: '/work/lib', maxBytes: 1, first: ['a'] }],
    gitAction: [{ root: '/work/lib', op: 'stageAll' }],
    fsMutate: [{ op: 'remove', path: '/work/lib/a' }],
    fsMove: ['/work/lib/a', '/work/lib/b'],
    fsCopy: ['/work/lib/a', '/work/lib/b'],
    upload: [
      { id: 'u', folder: '/work/lib', name: 'a', base64: '', last: true, onConflict: 'refuse' },
    ],
    pasteFiles: ['mine', []],
    previewOrigin: ['/work/lib'],
    find: [{ do: 'start', id: 's', query: { kind: 'text', term: 'a', session: 'mine' } }],
    'lsp:open': [{ type: 'lsp:open', path: '/work/lib/a', languageId: 'go', version: 1, text: '' }],
    'lsp:change': [{ type: 'lsp:change', path: '/work/lib/a', version: 1, text: '' }],
    'lsp:close': [{ type: 'lsp:close', path: '/work/lib/a' }],
    'lsp:visible': [{ type: 'lsp:visible', paths: ['/work/lib/a'] }],
    'lsp:cancel': [{ type: 'lsp:cancel', requestId: 'r' }],
    'lsp:request': [
      {
        type: 'lsp:request',
        requestId: 'r',
        path: '/work/lib/a',
        version: 1,
        op: 'definition',
        line: 1,
        character: 1,
      },
    ],
  };
  const calls = Object.entries(CALL_RULES).flatMap(([name, rule]) =>
    rule.on === 'fields' && denied(() => call(name, ...(args[name] ?? []))) ? [name] : [],
  );
  expect(calls).toEqual(['lsp:statusSnapshot']);
});

it('asks about each session once, and stops at the first path the person may not use', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);
  const asked = { decide: 0, roots: 0 };
  const allowed = new Set<string>();
  const ask = (paths: string[]) => {
    Object.assign(asked, { decide: 0, roots: 0 });
    return post(
      { type: 'watchFiles', paths },
      {
        access: {
          ...access,
          decide: (_who: Principal, _action: string, on: { session: string }) => {
            asked.decide += 1;
            return allowed.has(on.session)
              ? { ok: true, files: 'filtered' }
              : { ok: false, error: 'no_access' };
          },
        },
        sessions: {
          all: () => ids,
          roots: (id: string) => {
            asked.roots += 1;
            return [`/work/${id}`];
          },
        },
      },
    );
  };
  const many = (id: string) => Array.from({ length: 900 }, (_, i) => `/work/${id}/${i}.ts`);
  expect(ask(many('s19'))).toEqual([session('s19')]);
  expect(asked.decide).toBe(20);
  expect(asked.roots).toBeLessThanOrEqual(40);
  allowed.add('s3');
  expect(ask(many('s3'))).toEqual([session('s3')]);
  expect(asked.decide).toBe(20);
  expect(asked.roots).toBeLessThanOrEqual(40);
  // What follows the one that keeps the person out isn't looked at.
  expect(ask([...many('s3'), '/work/s4/a.ts', '/elsewhere'])).toEqual([
    session('s3'),
    session('s4'),
  ]);
});

it('refuses a message of more than 2,000 paths before it asks about any, and finds that many at once', () => {
  const ids = Array.from({ length: 300 }, (_, i) => `s${i}`);
  const sessions = { all: () => ids, roots: (id: string) => [`/work/${id}`, `/lib/${id}`] };
  const paths = Array.from({ length: 2000 }, (_, i) => `/work/s299/${i}/a.ts`);
  const decide = vi.fn(access.decide);
  const long = { type: 'watchFiles', paths: [...paths, '/work/s299/one-more'] };
  expect(denied(() => post(long, { sessions, access: { ...access, decide } }))).toBe(true);
  expect(decide).not.toHaveBeenCalled();
  const began = performance.now();
  const named = post(
    { type: 'watchFiles', paths },
    { sessions, access: { ...access, decide: () => ({ ok: true, files: 'filtered' }) } },
  );
  // Path by path against every session this is 1,200,000 comparisons. The limit leaves room for a busy machine.
  expect(performance.now() - began).toBeLessThan(300);
  expect(named).toEqual([session('s299')]);
});
it('finds the session of a folder in a folder, and of a root itself', () => {
  const inside = { sessions: { all: () => ['mine', 'theirs'], roots: (id: string) => tops[id] } };
  const tops: Record<string, string[]> = { mine: ['/work/a/b/'], theirs: ['/work/a', '/other'] };
  const read = (path: string) => post({ type: 'readDir', path }, inside);
  expect(read('/work/a/b')).toEqual([session('mine')]);
  expect(read('/work/a/b/c/d')).toEqual([session('mine')]);
  [tops.mine, tops.theirs] = [['/work/a'], ['/work/a/b']];
  // Whichever is found first, one that the person may use counts.
  const onlyTheirs: AccessCheck['decide'] = (_who, _action, on) =>
    on.kind === 'session' && on.session === 'theirs'
      ? { ok: true, files: 'filtered' }
      : { ok: false, error: 'no_access' };
  expect(
    post(
      { type: 'readDir', path: '/work/a/b/c' },
      { ...inside, access: { ...access, decide: onlyTheirs } },
    ),
  ).toEqual([session('theirs')]);
  [tops.mine, tops.theirs] = [['/work/a/b/'], ['/work/a', '/other']];
  expect(read('/work/a/b/../c')).toEqual([session('theirs')]);
  expect(read('/work/a/bc')).toEqual([session('theirs')]);
  expect(denied(() => read('/work'))).toBe(true);
  tops.mine = ['/'];
  expect(read('/anything')).toEqual([session('mine')]);
});

it('routes download chunks as file reads, asking only about the file’s session', () => {
  const check = vi.fn<AccessCheck['decide']>((person, action, on) =>
    action === 'files.read' ? decide(person, action, on) : { ok: false, error: 'no_access' },
  );
  const route = resolver({ access: { ...access, decide: check } });
  expect(CALL_RULES.readFileChunk.action).toBe('files.read');
  expect(
    route(
      {
        kind: 'workbench',
        body: {
          id: 'read',
          call: 'readFileChunk',
          args: [{ path: '/work/site/test.txt', offset: 180 * 1024, version: 'saved' }],
        },
      },
      'workbench',
      who,
    ),
  ).toEqual([session('mine')]);
  expect(check).toHaveBeenCalled();
  expect(check.mock.calls.every(([, action]) => action === 'files.read')).toBe(true);
});

it('takes a window’s focus and answer from a client, never from an agent', () => {
  for (const message of [
    { type: 'window:focus', focused: false },
    { type: 'mcp:uiResult', requestId: 'r', result: {} },
  ]) {
    expect(post(message)).toEqual([]);
    expect(post(message, {}, { ...who, via: 'agent', session: 'mine' })).toBeNull();
  }
});
