import { randomUUID as uuid } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runGitBin } from '@conduit/git/git-exec';
import type { Caller } from '@conduit/protocol/network/cloud-api';
import fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { createLibraryModule } from '../../../apps/cloud/library/module';
import type { CloudContext, Lifecycle, PasskeyPurpose } from '../../../apps/cloud/module';
import { createFixture } from './network-fixture';

const owner = uuid(),
  member = uuid(),
  network = uuid(),
  device = uuid(),
  space = uuid();
const client: Caller = { person: owner, kind: 'client', device: null };
const engine: Caller = { person: owner, kind: 'engine', device };
const peer: Caller = { ...engine, person: member };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
async function fixture() {
  const libraryRoot = await mkdtemp(join(tmpdir(), 'library-'));
  const file = join(libraryRoot, 'test.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL;PRAGMA secure_delete=ON');
  let lifecycle: (event: Lifecycle) => void = () => {};
  const events: { device: string; event: unknown }[] = [];
  const permissions = new Set<string>();
  const guest: Caller = { person: member, kind: 'client', device: null };
  const app = fastify();
  const issued = new Map<string, PasskeyPurpose>();
  const ctx: CloudContext = {
    db,
    libraryRoot,
    clock: Date.now,
    authenticate: (req) =>
      req.headers.authorization === 'denied'
        ? { ok: false, error: 'signed_out' }
        : {
            ok: true,
            value:
              req.headers.authorization === 'guest'
                ? guest
                : req.headers.authorization === 'peer'
                  ? peer
                  : req.headers.authorization === 'engine'
                    ? engine
                    : client,
          },
    notify(device, event) {
      events.push({ device, event });
    },
    devicesOf: (p) => (p === owner ? [device] : [member]),
    record() {},
    roleOf: () => null,
    permit: (p, _, permission) => p === owner || permissions.has(permission),
    ownerOf: () => owner,
    members: () => [owner, member],
    spaceMembers: () => [member],
    spaceNetwork: (s) => (s === space ? network : null),
    hasPasskey: () => true,
    async passkeyOptions(_, p) {
      const challenge = uuid();
      issued.set(challenge, p);
      return { challenge };
    },
    async verifyPasskey(_, p, a) {
      const key = String(a.challenge);
      const original = issued.get(key);
      issued.delete(key);
      return JSON.stringify(original) === JSON.stringify(p)
        ? { ok: true, value: undefined }
        : { ok: false, error: 'no_access' };
    },
    onLifecycle(fn) {
      lifecycle = fn;
    },
  };
  const mod = createLibraryModule(ctx);
  cleanup.push(async () => {
    await app.close();
    await mod.close();
    db.close();
    await rm(libraryRoot, { recursive: true, force: true });
  });
  for (const m of mod.migrations) db.exec(m.sql);
  mod.register(app);
  async function call(route: string, payload?: object, as: Caller = client) {
    const [method, path] = route.split(' ');
    const r = await app.inject({
      method: method as 'POST' | 'GET' | 'PUT' | 'DELETE' | 'PATCH',
      url: `/v2/library/${network}/${path}`,
      payload,
      headers: {
        authorization:
          as === guest ? 'guest' : as === peer ? 'peer' : as === engine ? 'engine' : 'client',
      },
    });
    return r.json();
  }
  async function propose(path: string, text = 'hello', base = 0, previous: string | null = null) {
    const id = uuid();
    const result = await call('POST changes', {
      id,
      base,
      reason: 'edit',
      files: [{ kind: 'put', path, content: { text }, previous }],
    });
    expect(result).toMatchObject({ ok: true, value: { id, state: 'pending' } });
    return id;
  }
  async function options(id: string) {
    return (await call(`POST changes/${id}/approve-options`, {})).value.options;
  }
  async function approve(id: string, assertion?: object, as = client) {
    return call(`POST changes/${id}/approve`, { assertion: assertion ?? (await options(id)) }, as);
  }
  return {
    file,
    db,
    mod,
    app,
    events,
    permissions,
    guest,
    lifecycle,
    ctx,
    call,
    approve,
    propose,
    options,
    issued,
    cwd: join(libraryRoot, network),
  };
}

it('two approvals at once only invalidate overlapping files', async () => {
  const { propose, approve, call } = await fixture();
  const a = await propose('a'),
    b = await propose('b'),
    c = await propose('a', 'other');
  const results = await Promise.all([approve(a), approve(b), approve(c)]);
  expect(
    results
      .filter((x) => x.ok)
      .map((x) => x.value.n)
      .sort(),
  ).toEqual([1, 2]);
  expect((await call('GET changes')).value.map((x: { state: string }) => x.state).sort()).toEqual([
    'approved',
    'approved',
    'out_of_date',
  ]);
});
it.each(['digest', 'base', 'change'])('refuses an assertion for another %s', async (field) => {
  const { options, propose, approve, issued } = await fixture();
  expect((await approve(await propose('allowed'))).ok).toBe(true);
  const id = await propose('a'),
    a = await options(id),
    p = issued.get(a.challenge);
  expect(p).toMatchObject({
    action: 'library-approve',
    network,
    target: `${id}:0`,
    digest: expect.stringMatching(/^[\w-]{43}$/),
  });
  if (!p) throw Error();
  issued.set(a.challenge, {
    ...p,
    ...(field === 'digest'
      ? { digest: 'other' }
      : { target: field === 'base' ? `${id}:1` : `${uuid()}:0` }),
  });
  expect(await approve(id, a)).toMatchObject({ ok: false, error: 'no_access' });
});
it('accepts a client assertion, but an engine cannot use another valid assertion', async () => {
  const { approve, propose, options } = await fixture();
  expect((await approve(await propose('allowed'))).ok).toBe(true);
  const id = await propose('a');
  expect(await approve(id, await options(id), engine)).toMatchObject({
    ok: false,
    error: 'no_access',
  });
});
it('erases the blob from Git and the next backup and leaves a marker', async () => {
  const { propose, approve, call, cwd } = await fixture();
  await approve(await propose('a', 'accidental'));
  const [{ oid }] = (await call('GET versions/1/tree')).value;
  const path = 'a',
    assertion = (await call('POST erase-options', { path })).value.options;
  expect(await call('POST erase', { path, paths: [path], assertion })).toMatchObject({
    ok: true,
    value: { n: 2, note: expect.stringMatching(/eras/i) },
  });
  expect((await call('GET versions/1/tree')).value).toEqual([]);
  expect((await call('GET changes')).value).toEqual([]);
  expect((await runGitBin('git', ['--git-dir', cwd, 'cat-file', '-e', oid], { cwd })).code).toBe(1);
  expect(
    (await runGitBin('git', ['--git-dir', cwd, 'bundle', 'create', 'backup', '--all'], { cwd })).ok,
  ).toBe(true);
  const reachable = await runGitBin('git', ['--git-dir', cwd, 'rev-list', '--objects', '--all'], {
    cwd,
  });
  expect(reachable.ok).toBe(true);
  expect(reachable.stdout).not.toContain(oid);
});
it('does not disclose a denied collection or its changes', async () => {
  const { call, approve, propose } = await fixture();
  const id = uuid();
  expect(
    await call(`PUT collections/${id}`, {
      id,
      name: 'Private',
      paths: ['secret'],
      people: [],
      spaces: [],
      agentRoles: [],
    }),
  ).toMatchObject({ ok: true });
  await approve(await propose('secret/doc'));
  for (const route of ['collections', 'versions/1/tree', 'changes'])
    expect(await call(`GET ${route}`, undefined, peer)).toEqual({ ok: true, value: [] });
});
it('only shares the assigned item with space members', async () => {
  const { call, approve, propose } = await fixture();
  await approve(await propose('a'));
  await approve(await propose('b'));
  const id = uuid();
  await call(`PUT collections/${id}`, {
    id,
    name: 'Space',
    paths: ['a'],
    people: [],
    spaces: [space],
    agentRoles: [],
  });
  expect((await call('GET versions/2/tree', undefined, peer)).value).toEqual([
    expect.objectContaining({ path: 'a' }),
  ]);
  expect((await call('GET versions/2/file?path=b', undefined, peer)).ok).toBe(false);
});
it('retries a restore by id even after approval without creating a second change', async () => {
  const { call, approve, propose } = await fixture();
  await approve(await propose('a'));
  const request = { id: uuid(), version: 0, paths: ['a'] };
  const first = await call('POST restore', request);
  expect(first).toMatchObject({ ok: true, value: { id: request.id, state: 'pending' } });
  expect(await call('POST restore', request)).toEqual(first);
  await approve(request.id);
  expect(await call('POST restore', request)).toMatchObject({
    ok: true,
    value: { id: request.id, state: 'approved' },
  });
  expect(await call('POST restore', { ...request, paths: [] })).toMatchObject({
    ok: false,
    error: 'conflict',
  });
});

it('restore makes a change to review, then a new version', async () => {
  const { call, approve, propose } = await fixture();
  await approve(await propose('a'));
  const [{ oid }] = (await call('GET versions/1/tree')).value;
  await approve(await propose('a', 'edited', 1, oid));
  const restore = await call('POST restore', { version: 1, paths: ['a'] });
  expect(restore.value.state).toBe('pending');
  expect((await call('GET current')).value.n).toBe(2);
  expect((await approve(restore.value.id)).value.n).toBe(3);
  expect((await call('GET versions/3/file?path=a')).value).toEqual({ text: 'hello' });
});

it('round trips a binary file, deduplicates and enforces decoded byte limits', async () => {
  const { call, approve } = await fixture();
  const id = uuid(),
    content = { base64: Buffer.alloc(1024 * 1024, 255).toString('base64') };
  const request = {
    id,
    base: 0,
    reason: 'asset',
    files: [{ kind: 'put', path: 'asset', previous: null, content }],
  };
  const first = await call('POST changes', request);
  expect(first.ok).toBe(true);
  expect(await call('POST changes', request)).toEqual(first);
  expect((await approve(id)).ok).toBe(true);
  const read = await call('GET versions/1/file?path=asset');
  expect(read.value.base64 === content.base64).toBe(true);
  const large = {
    ...request,
    id: uuid(),
    files: [{ ...request.files[0], content: { text: 'é'.repeat(524289) } }],
  };
  expect(await call('POST changes', large)).toMatchObject({ ok: false, error: 'limit' });
});
it('a declined change cannot be approved or withdrawn', async () => {
  const { call, propose, approve } = await fixture();
  const id = await propose('file');
  expect((await call(`POST changes/${id}/decline`, { reason: 'later' })).ok).toBe(true);
  expect((await call(`GET changes/${id}`)).value).toMatchObject({
    state: 'declined',
    declineReason: 'later',
  });
  expect((await approve(id, {})).ok).toBe(false);
  expect((await call(`POST changes/${id}/withdraw`, {})).ok).toBe(false);
});
it('refuses secret content and credential paths again on the Cloud', async () => {
  const { call } = await fixture();
  for (const [path, text] of [
    ['notes', '-----BEGIN PRIVATE KEY-----'],
    ['.env.local', 'test'],
  ]) {
    expect(
      await call('POST changes', {
        id: uuid(),
        base: 0,
        reason: 'edit',
        files: [{ kind: 'put', path, content: { text }, previous: null }],
      }),
    ).toMatchObject({ ok: false, error: 'invalid' });
  }
});

const put = (path: string, text = 'value') => ({
  kind: 'put',
  path,
  previous: null,
  content: { text },
});
const request = (...files: object[]) => ({ id: uuid(), base: 0, reason: 'reason', files });
it('erases every approved alias, keeps duplicate content and unrelated pending edits, and purges database and WAL', async () => {
  const { call, approve, propose, issued, file, db } = await fixture();
  const unique = `sensitive-body-${uuid()}`;
  await approve(await propose('old', unique));
  const [{ oid }] = (await call('GET versions/1/tree')).value;
  const rename = await call('POST changes', {
    ...request({ kind: 'rename', from: 'old', to: 'new', previous: oid }, put('copy', unique)),
    base: 1,
  });
  expect((await approve(rename.value.id)).ok).toBe(true);
  const pending = await call('POST changes', {
    ...request(put('old', unique), put('stay')),
    base: 2,
  });
  expect(pending.ok).toBe(true);
  const recommended = (await call('POST erase-options', { path: 'new' })).value;
  expect(recommended.paths).toEqual(['new', 'old']);
  expect(recommended.recommended).toEqual(recommended.paths);
  expect(
    (
      await call('POST erase', {
        path: 'new',
        paths: ['copy', 'new', 'old'],
        assertion: recommended.options,
      })
    ).ok,
  ).toBe(false);
  const { options, paths, sameContent } = (
    await call('POST erase-options', { path: 'new', paths: ['new', 'old'] })
  ).value;
  expect(paths).toEqual(['new', 'old']);
  expect(sameContent).toEqual(['copy']);
  expect(issued.get(options.challenge)?.digest).toMatch(/^[\w-]{43}$/);
  expect((await call('POST erase', { path: 'new', paths, assertion: options })).ok).toBe(true);
  expect((await call('GET versions/1/tree')).value).toEqual([]);
  expect((await call('GET versions/2/tree')).value).toEqual([
    expect.objectContaining({ path: 'copy' }),
  ]);
  expect((await call(`GET changes/${pending.value.id}`)).value).toMatchObject({
    state: 'out_of_date',
    files: [put('stay')],
  });
  for (const f of [file, `${file}-wal`]) expect((await readFile(f)).includes(unique)).toBe(false);
  expect(JSON.stringify(db.prepare('SELECT * FROM library_records').all())).not.toContain(unique);
});
it('refuses an old erase assertion if approval changed the alias set', async () => {
  const { call, approve, propose, guest, options } = await fixture();
  await approve(await propose('a'));
  const path = 'a';
  const assertion = (await call('POST erase-options', { path })).value.options;
  for (const as of [guest, engine])
    expect(await call('POST erase', { path, paths: [path], assertion }, as)).toMatchObject({
      ok: false,
      error: 'no_access',
    });
  const [{ oid }] = (await call('GET versions/1/tree')).value;
  const rename = await call('POST changes', {
    ...request({ kind: 'rename', from: 'a', to: 'b', previous: oid }),
    base: 1,
  });
  const [approved, erased] = await Promise.all([
    approve(rename.value.id, await options(rename.value.id)),
    call('POST erase', { path, paths: [path], assertion }),
  ]);
  expect(approved.ok).toBe(true);
  expect(erased.ok).toBe(false);
  const fresh = (await call('POST erase-options', { path })).value.options;
  expect((await call('POST erase', { path, paths: ['a', 'b'], assertion: fresh })).ok).toBe(true);
});
it('keeps reads alive during failed publication and retries on tick', async () => {
  const { cwd, propose, approve, call, mod, events } = await fixture();
  const id = await propose('a');
  const lock = join(cwd, 'refs/heads/approved.lock');
  await writeFile(lock, '');
  expect((await approve(id)).ok).toBe(true);
  expect((await call('GET current')).value.n).toBe(1);
  expect(events.some((e) => (e.event as { version: number }).version === 1)).toBe(true);
  await rm(lock);
  mod.tick?.(Date.now());
  await expect
    .poll(async () => (await runGitBin('git', ['--git-dir', cwd, 'rev-parse', 'HEAD'], { cwd })).ok)
    .toBe(true);
});
it('cleans stale Git locks and abandoned write folders on startup', async () => {
  const { cwd, call } = await fixture();
  const dir = join(cwd, 'write-unused');
  await mkdir(dir, { recursive: true });
  await call('GET current');
  await expect(access(dir)).rejects.toThrow();
});
it('authenticates before parsing a change and does not raise limits for unrelated routes', async () => {
  const { app } = await fixture();
  const res = await app.inject({
    method: 'POST',
    url: `/v2/library/${network}/changes`,
    headers: { authorization: 'denied', 'content-type': 'application/json' },
    payload: '{',
  });
  expect(res.statusCode).toBe(401);
  const large = await app.inject({
    method: 'POST',
    url: `/v2/library/${network}/restore`,
    payload: { text: 'x'.repeat(1024 * 1024) },
  });
  expect(large.statusCode).toBe(413);
});
it('limits pending proposals and keeps payloads out of SQLite', async () => {
  const { call, db } = await fixture();
  const text = `pending-${uuid()}`;
  for (let n = 0; n < 64; n++)
    expect((await call('POST changes', request(put('a', text)))).ok).toBe(true);
  expect(await call('POST changes', request(put('b')))).toMatchObject({
    ok: false,
    error: 'limit',
  });
  expect(JSON.stringify(db.prepare('SELECT * FROM library_records').all())).not.toContain(text);
});
it('applies approval and withdrawal authority independently of the human behind the token', async () => {
  const { call, propose, approve, options } = await fixture();
  const id = await propose('a');
  const proof = await options(id);
  expect(await approve(id, proof, engine)).toMatchObject({ ok: false, error: 'no_access' });
  expect(await call(`POST changes/${id}/withdraw`, {}, engine)).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  expect((await approve(id, proof)).ok).toBe(true);
  expect((await approve(id, proof)).ok).toBe(false);
  expect((await call(`GET changes/${id}`)).value.files).toMatchObject([
    { content: { text: 'hello' } },
  ]);
  const other = await propose('b');
  const challenge = await options(other);
  expect((await call(`POST changes/${other}/withdraw`, {})).ok).toBe(true);
  expect((await approve(other, challenge)).ok).toBe(false);
  expect((await call(`GET changes/${other}`)).value.files).toEqual([]);
});
it('hides notes, events, machine details and applied state from other members', async () => {
  const { call, permissions, guest, events, approve } = await fixture();
  permissions.add('library.approve');
  const change = await call('POST changes', { ...request(put('x')), session: 'private' }, engine);
  expect(events.some((e) => e.device === member)).toBe(false);
  await approve(change.value.id);
  expect((await call('GET current')).value.note).toBe('reason');
  expect((await call('GET current', undefined, guest)).value).toMatchObject({
    note: '',
    author: { kind: 'person', id: owner },
  });
  await call('PUT applied', [{ harness: 'claude', version: 1, state: 'up_to_date' }], engine);
  expect((await call('GET applied')).value).toHaveLength(1);
  expect((await call('GET applied', undefined, guest)).value).toEqual([]);
});
it('distinguishes personal, folder and agent grants and removes person and space access', async () => {
  const { call, guest, permissions, lifecycle } = await fixture();
  permissions.add('library.propose');
  const id = uuid(),
    route = `PUT collections/${id}`;
  const grant = (level: string, agentsToo: boolean) => ({
    id,
    name: 'Shared',
    paths: ['x'],
    spaces: [],
    agentRoles: [],
    people: [{ id: member, level, agentsToo }],
  });
  expect((await call(route, grant('read', true), guest)).ok).toBe(false);
  expect((await call(route, grant('read', true))).ok).toBe(true);
  expect((await call('POST changes', request(put('x')), guest)).ok).toBe(false);
  await call(route, grant('read-propose', false));
  expect((await call('POST changes', request(put('x')), peer)).value.author.kind).toBe('folder');
  expect((await call('POST changes', { ...request(put('x')), session: 'abc' }, peer)).ok).toBe(
    false,
  );
  await call(route, { ...grant('read-propose', true), spaces: [space] });
  expect((await call('POST changes', { ...request(put('x')), session: 'abc' }, peer)).ok).toBe(
    true,
  );
  lifecycle({ t: 'person-removed', person: member, network });
  expect((await call('GET collections', undefined, guest)).value[0].people).toEqual([]);
  lifecycle({ t: 'space-deleted', network, space });
  expect((await call('GET collections', undefined, guest)).value).toEqual([]);
  expect((await call('GET changes')).value.length).toBe(2);
});
it('removes the repository on network deletion and erases the WAL', async () => {
  const { cwd, mod, db, file, lifecycle, propose } = await fixture();
  await propose('a');
  lifecycle({ t: 'network-deleted', network });
  mod.tick?.(Date.now());
  await expect.poll(() => db.prepare('SELECT count(*) AS n FROM library_records').get()?.n).toBe(0);
  await expect(access(cwd)).rejects.toThrow();
  expect((await readFile(`${file}-wal`)).length).toBe(0);
});
it('returns a distinct no-op restore result', async () => {
  const { call, propose, approve } = await fixture();
  await approve(await propose('a'));
  expect(await call('POST restore', { version: 1, paths: [] })).toMatchObject({
    ok: false,
    error: 'conflict',
    current: { reason: 'nothing-to-restore' },
  });
});
it('recovers a committed version on restart after publication stopped', async () => {
  const { ctx, cwd, approve, propose, app, db } = await fixture();
  const id = await propose('x');
  await writeFile(join(cwd, 'refs/heads/approved.lock'), '');
  expect((await approve(id)).ok).toBe(true);
  await app.close();
  expect(
    db.prepare("SELECT key FROM library_records WHERE category='publish'").get(),
  ).toBeDefined();
  const next = fastify();
  const restarted = createLibraryModule(ctx);
  restarted.register(next);
  await next.ready();
  try {
    await expect
      .poll(
        async () => (await runGitBin('git', ['--git-dir', cwd, 'rev-parse', 'HEAD'], { cwd })).ok,
      )
      .toBe(true);
    await expect
      .poll(() => db.prepare("SELECT key FROM library_records WHERE category='publish'").get())
      .toBeUndefined();
  } finally {
    await next.close();
    await restarted.close();
  }
});
it('marks a late directory collision out of date', async () => {
  const { approve, propose, options, call } = await fixture();
  const a = await propose('docs'),
    b = await propose('Docs/a');
  const proof = await options(b);
  expect((await approve(a)).ok).toBe(true);
  expect(await approve(b, proof)).toMatchObject({ ok: false, error: 'stale' });
  expect((await call(`GET changes/${b}`)).value.state).toBe('out_of_date');
});
it('checks the Cloud identity and people modules for client and engine grants', async () => {
  const f = await createFixture({ modules: [createLibraryModule] });
  try {
    const id = uuid(),
      path = `library/${f.network}/`;
    const collection = {
      id,
      name: 'Docs',
      paths: ['docs'],
      agentRoles: ['worker'],
      spaces: [],
      people: [{ id: f.b.id, level: 'read-propose', agentsToo: true }],
    };
    expect((await f.a.call(`GET ${path}current`)).ok).toBe(true);
    expect((await f.b.call(`GET ${path}current`)).ok).toBe(false);
    await f.invite(f.b, 'Member');
    expect((await f.a.call(`PUT ${path}collections/${id}`, collection)).ok).toBe(true);
    expect((await f.b.call(`PUT ${path}collections/${id}`, collection)).ok).toBe(false);
    expect((await f.b.engine(`GET ${path}collections`)).value).toMatchObject([{ id }]);
    const result = await f.a.engine(`POST ${path}changes`, request(put('docs/a')));
    expect(result.value.author).toEqual({ kind: 'folder', machine: f.a.machine, person: f.a.id });
  } finally {
    await f.close();
  }
});
it('binds a folder to the client-written collection and checks conditional edits atomically', async () => {
  const f = await createFixture({ modules: [createLibraryModule] });
  const id = uuid(),
    path = `library/${f.network}/collections`;
  const collection = { id, name: 'Docs', paths: ['docs'], agentRoles: [], spaces: [], people: [] };
  const put = `PUT ${path}/${id}`,
    remove = `DELETE ${path}/${id}`;
  const read = `GET ${path}/${id}/connect`;
  await f.invite(f.b, 'Member');
  expect(await f.a.engine(put, collection)).toMatchObject({ ok: false, error: 'no_access' });
  expect(await f.a.call(put, { ...collection, expected: null })).toEqual({
    ok: true,
    value: collection,
  });
  expect(await f.a.engine(read)).toEqual({ ok: true, value: { id, paths: ['docs'] } });
  expect(await f.b.engine(read)).toMatchObject({ ok: false, error: 'no_access' });
  expect(await f.a.engine(remove, { expected: collection })).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  const otherId = uuid();
  expect(
    await f.a.call(`PUT ${path}/${otherId}`, {
      ...collection,
      id: otherId,
      expected: null,
    }),
  ).toMatchObject({ ok: false, error: 'conflict' });
  const results = await Promise.all(
    ['First edit', 'Second edit'].map((name) =>
      f.a.call(put, { ...collection, name, expected: collection }),
    ),
  );
  const [winner] = results.filter((r) => r.ok);
  expect(results.filter((r) => !r.ok)).toEqual([expect.objectContaining({ error: 'conflict' })]);
  expect(await f.a.call(remove, { expected: collection })).toMatchObject({
    ok: false,
    error: 'conflict',
  });
  expect(await f.a.call(`GET ${path}`)).toEqual({ ok: true, value: [winner.value] });
  expect(await f.a.call(remove, { expected: winner.value })).toEqual({ ok: true, value: {} });
  expect(await f.a.engine(read)).toMatchObject({ ok: false, error: 'not_found' });
});
it('attributes friction to the caller, only a client can mark it, and text stays immutable', async () => {
  const { call, propose } = await fixture();
  const id = uuid(),
    entry = { id, what: 'problem', session: 'worker' };
  expect(await call('POST friction', entry, engine)).toEqual({ ok: true, value: {} });
  expect(await call('POST friction', { ...entry, what: 'replacement' }, engine)).toMatchObject({
    ok: false,
    error: 'conflict',
  });
  const change = await propose('a');
  expect((await call(`PATCH friction/${id}`, { handled: true, change }, engine)).ok).toBe(false);
  expect((await call(`PATCH friction/${id}`, { handled: true, change })).ok).toBe(true);
  expect((await call('GET friction')).value.entries).toMatchObject([
    {
      id,
      what: 'problem',
      by: { kind: 'agent', session: 'worker', machine: device, person: owner },
      handled: true,
      change,
    },
  ]);
  expect((await call('GET current')).value).toBeNull();
});
it('lists an exact copy in a past version even after someone edits it', async () => {
  const { propose, approve, call } = await fixture();
  await approve(await propose('original', 'shared'));
  await approve(await propose('copy', 'shared', 1));
  const tree = (await call('GET versions/2/tree')).value;
  const oid = tree.find((e: { path: string }) => e.path === 'copy').oid;
  await approve(await propose('copy', 'other', 2, oid));
  expect((await call('POST erase-options', { path: 'original' })).value.sameContent).toEqual([
    'copy',
  ]);
});
it('does not leak hidden linked changes or expose a generic friction read to engines', async () => {
  const { call, propose, guest } = await fixture();
  const id = uuid(),
    change = await propose('hidden');
  await call('POST friction', { id, what: 'issue' });
  await call(`PATCH friction/${id}`, { handled: true, change });
  expect((await call('GET friction', undefined, guest)).value.entries).toEqual([]);
  expect((await call(`PATCH friction/${id}`, { handled: false }, guest)).ok).toBe(false);
  expect((await call('GET friction')).value.entries[0].change).toBe(change);
  const publicId = uuid();
  await call('POST friction', { id: publicId, what: 'public' });
  expect((await call(`PATCH friction/${publicId}`, { handled: true, change }, guest)).ok).toBe(
    false,
  );
  expect((await call('GET friction', undefined, engine)).ok).toBe(false);
});
it('counts folder parts against network capacity separately from personal pending bytes', async () => {
  const { db, call } = await fixture();
  for (const [kind, as] of [
    ['folder', engine],
    ['person', client],
  ] as const) {
    const author =
      kind === 'folder' ? { kind, machine: device, person: owner } : { kind, id: owner };
    db.prepare("INSERT INTO library_records VALUES(?,'change',?,?)").run(
      network,
      uuid(),
      JSON.stringify({
        state: 'pending',
        author,
        files: [{ kind: 'put', size: 64 * 1024 * 1024, path: 'big' }],
      }),
    );
    const response = await call(
      'POST changes',
      {
        id: uuid(),
        base: 0,
        reason: 'more',
        files: [{ kind: 'put', path: 'big/new', previous: null, content: { text: 'one more' } }],
      },
      as,
    );
    expect(response.ok).toBe(kind === 'folder');
  }
});
it('keeps an unrelated replacement at an earlier name by default', async () => {
  const { call, approve, propose } = await fixture();
  await approve(await propose('a', 'original'));
  const [{ oid }] = (await call('GET versions/1/tree')).value;
  const rename = await call('POST changes', {
    ...request({ kind: 'rename', from: 'a', to: 'b', previous: oid }),
    base: 1,
  });
  expect((await approve(rename.value.id)).ok).toBe(true);
  const replacement = await call('POST changes', { ...request(put('a', 'new file')), base: 2 });
  expect((await approve(replacement.value.id)).ok).toBe(true);
  const { options, paths } = (await call('POST erase-options', { path: 'b' })).value;
  expect((await call('POST erase', { path: 'b', paths, assertion: options })).ok).toBe(true);
  expect((await call('GET versions/3/tree')).value).toEqual([
    expect.objectContaining({ path: 'a' }),
  ]);
  expect((await call('GET versions/1/tree')).value).toEqual([]);
});

it('pages friction by id and refuses a missing cursor and an engine without a session', async () => {
  const { call } = await fixture();
  for (let i = 0; i < 101; i++)
    expect((await call('POST friction', { id: uuid(), what: String(i) })).ok).toBe(true);
  const page = (await call('GET friction')).value;
  expect(page.more).toBe(true);
  expect(page.entries).toHaveLength(100);
  const before = page.entries[99].id;
  expect((await call(`GET friction?before=${before}`)).value).toMatchObject({
    more: false,
    entries: [{ what: '0' }],
  });
  for (const bad of [uuid(), 'invalid'])
    expect((await call(`GET friction?before=${bad}`)).ok).toBe(false);
  expect((await call('GET friction', undefined, engine)).ok).toBe(false);
  expect((await call('GET friction?session=worker', undefined, engine)).ok).toBe(true);
});
it('shows the first three change names and total only to readers of every file', async () => {
  const { call, guest } = await fixture();
  const paths = ['skills/a/SKILL.md', 'b', 'c', 'd'];
  const added = await call('POST changes', request(...paths.map((p) => put(p))));
  expect(added.ok).toBe(true);
  expect((await call('GET changes', undefined, guest)).value).toEqual([]);
  const [row] = (await call('GET changes')).value;
  expect(row.names).toEqual(paths.slice(0, 3));
  expect(row.count).toBe(4);
  expect(row).not.toHaveProperty('files');
});
it('refuses a text proposal submitted as base64 with instructions to use text', async () => {
  const { call } = await fixture();
  const result = await call(
    'POST changes',
    request({ ...put('guide'), content: { base64: Buffer.from('plain text').toString('base64') } }),
  );
  expect(result).toMatchObject({
    ok: false,
    error: 'invalid',
    current: { reason: 'Use text for UTF-8 files.' },
  });
});
it('erases earlier lifetimes when a deleted path was later reused', async () => {
  const { call, approve, propose } = await fixture();
  await approve(await propose('a', 'earlier'));
  const [{ oid }] = (await call('GET versions/1/tree')).value;
  const del = await call('POST changes', {
    ...request({ kind: 'delete', path: 'a', previous: oid }),
    base: 1,
  });
  expect((await approve(del.value.id)).ok).toBe(true);
  await approve(await propose('a', 'later', 2));
  const { options, paths } = (await call('POST erase-options', { path: 'a' })).value;
  expect((await call('POST erase', { path: 'a', paths, assertion: options })).ok).toBe(true);
  for (const n of [1, 2, 3]) expect((await call(`GET versions/${n}/tree`)).value).toEqual([]);
});

it('ignores empty matches, offers pending copies separately and refuses unoffered paths', async () => {
  const { call, approve, propose } = await fixture();
  const added = await call('POST changes', request(put('target', ''), put('other', '')));
  expect((await approve(added.value.id)).ok).toBe(true);
  const oid = (await call('GET versions/1/tree')).value[0].oid;
  expect((await approve(await propose('target', 'same', 1, oid))).ok).toBe(true);
  const pending = await call('POST changes', {
    ...request(put('pending', 'same'), put('keep', 'different')),
    base: 2,
  });
  expect(pending.ok).toBe(true);
  const offered = (await call('POST erase-options', { path: 'target' })).value;
  expect(offered).toMatchObject({
    paths: ['target'],
    recommended: ['target'],
    sameContent: ['pending'],
  });
  expect((await call('POST erase-options', { path: 'target', paths: ['target', 'keep'] })).ok).toBe(
    false,
  );
  const paths = ['target', 'pending'];
  const { options } = (await call('POST erase-options', { path: 'target', paths })).value;
  expect((await call('POST erase', { path: 'target', paths, assertion: options })).ok).toBe(true);
  expect((await call(`GET changes/${pending.value.id}`)).value).toMatchObject({
    files: [put('keep', 'different')],
  });
  expect((await call('GET versions/1/tree')).value).toEqual([
    expect.objectContaining({ path: 'other' }),
  ]);
});

it('lists only pending changes for which the client can request approval', async () => {
  const { call, propose, approve, guest, permissions } = await fixture();
  const id = uuid();
  await call(`PUT collections/${id}`, {
    id,
    name: 'Visible',
    paths: ['visible'],
    agentRoles: [],
    spaces: [],
    people: [{ id: member, level: 'read', agentsToo: false }],
  });
  const visible = await propose('visible/guide.md');
  const mixed = uuid();
  expect(
    await call('POST changes', {
      id: mixed,
      base: 0,
      reason: 'Shared and private',
      files: [
        { kind: 'put', path: 'visible/another.md', previous: null, content: { text: 'shared' } },
        { kind: 'put', path: 'private/another.md', previous: null, content: { text: 'private' } },
      ],
    }),
  ).toMatchObject({ ok: true });
  const list = (as: Caller = client) => call('GET pending-approvals', undefined, as);
  const request = (change: string, as = client) =>
    call(`POST changes/${change}/approve-options`, {}, as);
  expect(await list()).toEqual({
    ok: true,
    value: {
      rows: [
        { id: mixed, title: 'another.md' },
        { id: visible, title: 'guide.md' },
      ],
      more: false,
    },
  });
  expect(await request(visible)).toMatchObject({ ok: true });
  expect(await list(engine)).toMatchObject({ ok: false, error: 'no_access' });
  permissions.add('library.approve');
  expect(await list(guest)).toEqual({
    ok: true,
    value: { rows: [{ id: visible, title: 'guide.md' }], more: false },
  });
  expect(await request(visible, guest)).toMatchObject({ ok: true });
  expect(await request(mixed, guest)).toMatchObject({ ok: false, error: 'not_found' });
  permissions.delete('library.approve');
  expect(await list(guest)).toMatchObject({ ok: false, error: 'no_access' });
  expect(await request(visible, guest)).toMatchObject({ ok: false, error: 'no_access' });
  permissions.add('library.approve');
  expect(await approve(visible)).toMatchObject({ ok: true });
  expect(await list(guest)).toEqual({ ok: true, value: { rows: [], more: false } });
  expect(await request(visible, guest)).toMatchObject({ ok: false, error: 'stale' });
});

it.each(['approve', 'decline', 'withdraw', 'delete the collection'])(
  'notifies another approver and removes their row when someone chooses to %s',
  async (action) => {
    const { call, propose, approve, guest, events, permissions } = await fixture();
    const collection = uuid();
    permissions.add('library.approve');
    await call(`PUT collections/${collection}`, {
      id: collection,
      name: 'Shared',
      paths: ['shared'],
      agentRoles: [],
      spaces: [],
      people: [{ id: member, level: 'read', agentsToo: false }],
    });
    const id = await propose('shared/review.md');
    const list = () => call('GET pending-approvals', undefined, guest);
    expect((await list()).value.rows).toEqual([{ id, title: 'review.md' }]);
    events.length = 0;
    const result =
      action === 'approve'
        ? await approve(id)
        : action === 'delete the collection'
          ? await call(`DELETE collections/${collection}`, {})
          : await call(`POST changes/${id}/${action}`, {});
    expect(result).toMatchObject({ ok: true });
    expect(events).toContainEqual({
      device: member,
      event: expect.objectContaining({ t: 'library', network }),
    });
    expect(await list()).toEqual({ ok: true, value: { rows: [], more: false } });
  },
);

it('caps the pending approval list and sorts newer proposals first', async () => {
  const { db, call, propose } = await fixture();
  const seed = await propose('seed.md');
  const base = db
    .prepare("SELECT data FROM library_records WHERE network=? AND key=? AND category='change'")
    .get(network, seed);
  if (!base) throw Error('Missing seed proposal');
  const insert = db.prepare(
    "INSERT INTO library_records VALUES(?,'change',?,json_set(?,'$.id',?,'$.files[0].path',?))",
  );
  const ids = Array.from({ length: 101 }, () => uuid());
  for (const [i, id] of ids.entries()) insert.run(network, id, base.data, id, `draft-${i}.md`);
  expect(await call('GET pending-approvals')).toEqual({
    ok: true,
    value: {
      rows: ids
        .slice(1)
        .map((id, i) => ({ id, title: `draft-${i + 1}.md` }))
        .reverse(),
      more: true,
    },
  });
});

it('refuses a machine’s next read once the collection is no longer shared with its owner', async () => {
  const { call, propose, approve } = await fixture();
  const id = uuid();
  const share = (people: object[]) =>
    call(`PUT collections/${id}`, {
      id,
      name: 'Shared',
      paths: ['x'],
      spaces: [],
      agentRoles: [],
      people,
    });
  await share([{ id: member, level: 'read', agentsToo: true }]);
  expect((await approve(await propose('x'))).ok).toBe(true);
  const file = () => call('GET versions/1/file?path=x', undefined, peer);
  const tree = () => call('GET versions/1/tree', undefined, peer);
  expect((await file()).value).toEqual({ text: 'hello' });
  expect((await tree()).value).toHaveLength(1);
  await share([]);
  expect((await file()).ok).toBe(false);
  expect((await tree()).value ?? []).toEqual([]);
  expect((await call('GET collections', undefined, peer)).value ?? []).toEqual([]);
});
