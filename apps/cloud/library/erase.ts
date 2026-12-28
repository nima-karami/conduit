import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { LibraryVersion } from '@conduit/protocol/network/library';
import { safeLibraryPath } from '@conduit/protocol/network/library-policy';
import { saveVersion } from './approval';
import { notify, paths } from './collections';
import { createVersionGit } from './git';
import { cleanPayloads } from './payloads';
import { client, createStore, publish, Refusal, refuseUnless, type Scope } from './versions';

function aliases(s: Scope, path: string) {
  const edges = new Map<string, string[]>();
  function link(a: string, b: string) {
    const group = edges.get(a) ?? [];
    group.push(b);
    edges.set(a, group);
  }
  for (const c of s.db.list('change')) {
    if (c.state !== 'approved') continue;
    for (const f of c.files)
      if (f.kind === 'rename') {
        link(f.from, f.to);
        link(f.to, f.from);
      }
  }
  const names = new Set([path]);
  for (const p of names) for (const other of edges.get(p) ?? []) names.add(other);
  refuseUnless(names.size <= 1000, 'limit');
  return names;
}
export async function erase(
  s: Scope,
  path: string,
  chosen?: string[],
  assertion?: Record<string, unknown>,
) {
  const {
    ctx,
    network,
    caller: { person },
    db,
    git,
  } = s;
  function owner() {
    client(s);
    refuseUnless(ctx.ownerOf(network) === person, 'no_access');
  }
  owner();
  refuseUnless(safeLibraryPath(path));
  const candidates = aliases(s, path);
  const history = db.list('version').reverse();
  // A path can be reused after a rename. Track each uninterrupted lifetime separately.
  type Item = { versions: Map<number, string>; blobs: Set<string> };
  let active = new Map<string, Item>();
  const targets = new Set<Item>();
  for (const v of history) {
    const tree = await git.tree(v.commit);
    const next = new Map<string, Item>();
    const renames = new Map(db.get('renames', v.n)?.map(({ from, to }) => [to, from]));
    for (const name of candidates) {
      const entry = tree.get(name);
      if (!entry) continue;
      const item = active.get(renames.get(name) ?? name) ?? {
        versions: new Map<number, string>(),
        blobs: new Set<string>(),
      };
      if (entry.size > 0) item.blobs.add(entry.oid);
      item.versions.set(v.n, name);
      next.set(name, item);
      if (name === path) targets.add(item);
    }
    active = next;
  }
  refuseUnless(targets.size, 'not_found');
  const blobs = new Set([...targets].flatMap((item) => [...item.blobs]));
  const byVersion = new Map<number, Set<string>>();
  for (const item of targets)
    for (const [n, name] of item.versions) {
      const set = byVersion.get(n) ?? new Set<string>();
      set.add(name);
      byVersion.set(n, set);
    }
  const historyNames = new Set([...byVersion.values()].flatMap((names) => [...names]));
  const copies = new Set<string>();
  for (const v of history)
    for (const e of (await git.tree(v.commit)).values())
      if (!historyNames.has(e.path) && blobs.has(e.oid)) copies.add(e.path);
  for (const change of db.list('change')) {
    if (change.state !== 'pending' && change.state !== 'out_of_date') continue;
    for (const file of change.files)
      if (file.kind === 'put' && !historyNames.has(file.path) && blobs.has(file.oid))
        copies.add(file.path);
  }
  const sameContent = [...copies].sort();
  const recommended = [...historyNames].sort();
  refuseUnless(recommended.length + sameContent.length <= 1000, 'limit');
  const sorted = chosen ?? recommended;
  const names = new Set(sorted);
  refuseUnless(
    sorted.some((p) => historyNames.has(p)) &&
      names.size === sorted.length &&
      sorted.every((p) => historyNames.has(p) || copies.has(p)),
  );
  const digest = createHash('sha256')
    .update(JSON.stringify([history.at(-1)?.commit, sorted]))
    .digest('base64url');
  const purpose = { action: 'library-erase', network, target: path, digest } as const;
  owner();
  if (!assertion)
    return {
      paths: sorted,
      recommended,
      sameContent,
      options: await ctx.passkeyOptions(person, purpose),
    };
  const proof = await ctx.verifyPasskey(person, purpose, assertion);
  if (!proof.ok) throw new Refusal(proof.error);
  let previous: string | undefined,
    found = false;

  for (const v of history) {
    const tree = await git.tree(v.commit);
    for (const currentName of byVersion.get(v.n) ?? [])
      if (names.has(currentName) && tree.delete(currentName)) found = true;
    for (const name of copies) if (names.has(name) && tree.delete(name)) found = true;
    if (found) v.commit = await git.commit(previous, tree, new Map(), v.n);
    previous = v.commit;
  }
  refuseUnless(found, 'not_found');
  const parent = history.length,
    n = parent + 1;
  const commit = await git.commit(previous, await git.tree(previous), new Map(), n);
  const marker: LibraryVersion = {
    n,
    parent,
    author: { kind: 'person', id: person },
    approvedBy: person,
    at: ctx.clock(),
    note: 'Erased from history',
    commit,
  };
  db.atomic(() => {
    owner();
    const record: Erasure = {
      names: [...names].map(fingerprint),
      versions: [...targets]
        .flatMap((item) => [...item.versions])
        .filter(([, p]) => names.has(p))
        .map(([n, p]) => [n, fingerprint(p)]),
      copies: [...copies].filter((p) => names.has(p)).map(fingerprint),
    };
    ctx.db
      .prepare("INSERT INTO library_records VALUES(?,'erasure',?,?)")
      .run(network, String(n), JSON.stringify(record));
    ctx.db
      .prepare("DELETE FROM library_records WHERE network=? AND category='erasure'")
      .run(network);
    rewrite(
      db,
      history,
      (p) => names.has(p),
      () => {},
    );
    saveVersion(s, marker, names);
  });
  notify(s);
  cleanPayloads(s);
  // The erasure is saved. The next sweep publishes it, and records a failure.
  await publish(s).catch(() => undefined);
  return marker;
}

type Erasure = { names: string[]; versions: [number, string][]; copies: string[] };
const fingerprint = (path: string) => createHash('sha256').update(path).digest('base64url');
function rewrite(
  db: Scope['db'],
  history: LibraryVersion[],
  removed: (name: string) => boolean,
  discard: (token: string) => void,
) {
  for (const v of history) {
    db.save('version', v.n, v);
    const edges = db.get('renames', v.n);
    if (edges)
      db.save(
        'renames',
        v.n,
        edges.filter((r) => !removed(r.from) && !removed(r.to)),
      );
  }
  for (const c of db.list('change')) {
    const files = c.files.filter((f) => !paths(f).some((p) => removed(p)));
    if (files.length === c.files.length) continue;
    for (const f of c.files)
      if (f.kind === 'put' && f.token && !files.includes(f)) discard(f.token);
    if (c.state === 'pending' || c.state === 'out_of_date')
      db.save('change', c.id, { ...c, state: 'out_of_date', files });
    else if (files.length) db.save('change', c.id, { ...c, files });
    else db.remove('change', c.id);
  }
}
export async function replayErasures(
  database: DatabaseSync,
  root: string,
  records: { network: string; data: string }[],
) {
  for (const { network, data } of records) {
    const db = createStore({ db: database }, network);
    const history = db.list('version').reverse();
    if (!history.length && !db.list('change').length) continue;
    const record: Erasure = JSON.parse(data);
    const versions = new Set(record.versions.map(([n, digest]) => `${n}/${digest}`)),
      copies = new Set(record.copies),
      names = new Set(record.names);
    const dir = join(root, network);
    const git = await createVersionGit(dir);
    let previous: string | undefined,
      changed = false;
    for (const v of history) {
      const tree = await git.tree(v.commit);
      for (const path of tree.keys()) {
        const digest = fingerprint(path);
        if (versions.has(`${v.n}/${digest}`) || copies.has(digest)) {
          tree.delete(path);
          changed = true;
        }
      }
      if (changed) v.commit = await git.commit(previous, tree, new Map(), v.n);
      previous = v.commit;
    }
    db.atomic(() => {
      rewrite(
        db,
        history,
        (p) => names.has(fingerprint(p)),
        (token) => rmSync(join(dir, 'pending', token), { force: true }),
      );
      if (previous) db.remove('publish', 'head');
    });
    if (previous) await git.publish(previous, true);
  }
}
