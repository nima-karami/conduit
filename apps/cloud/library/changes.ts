import { createHash, randomUUID } from 'node:crypto';
import {
  type Actor,
  changeRequest,
  type FileChange,
  LIBRARY_BYTES,
  LIBRARY_CHANGE_BYTES,
  LIBRARY_FILE_BYTES,
  type LibraryChange,
} from '@conduit/protocol/network/library';
import {
  distinctPaths,
  hasSecretBytes,
  safeLibraryPath,
} from '@conduit/protocol/network/library-policy';
import type { z } from 'zod';
import { access, notify, paths } from './collections';
import { bytes, type Tree } from './git';
import { cleanPayloads, finish, loadChange, quota, storeChange } from './payloads';
import { client, member, Refusal, refuseUnless, type Scope, version } from './versions';

export function author({ caller }: Scope, session?: string): Actor {
  if (session !== undefined) {
    refuseUnless(caller.kind === 'engine', 'no_access');
    return { kind: 'agent', person: caller.person, machine: caller.device, session };
  }
  if (caller.kind === 'engine')
    return { kind: 'folder', person: caller.person, machine: caller.device };
  return { kind: 'person', id: caller.person };
}
export function digest({ base, files }: z.infer<typeof changeRequest>) {
  return createHash('sha256')
    .update(
      JSON.stringify({ base, files }, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : v,
      ),
    )
    .digest('base64url');
}
function stale(s: Scope, base: number, touched: Set<string>) {
  for (let n = s.db.current()?.n ?? 0; n > base; n--) {
    if (s.db.get('touched', n)?.some((p) => touched.has(p))) return true;
  }
  return false;
}
export function apply(tree: Tree, files: FileChange[]) {
  const puts = new Map<string, Buffer>();
  let size = 0;
  const seen = new Set<string>();
  for (const f of files) {
    for (const path of paths(f)) {
      refuseUnless(safeLibraryPath(path) && !seen.has(path));
      seen.add(path);
    }
    const path = f.kind === 'rename' ? f.from : f.path;
    const prev = tree.get(path);
    refuseUnless((prev?.oid ?? null) === f.previous, 'stale');
    if (f.kind === 'put') {
      if ('text' in f.content) refuseUnless(!/\p{Surrogate}/u.test(f.content.text));
      const data = bytes(f.content);
      refuseUnless(!hasSecretBytes(data));
      size += data.length;
      refuseUnless(data.length <= LIBRARY_FILE_BYTES && size <= LIBRARY_CHANGE_BYTES, 'limit');
      puts.set(path, data);
      tree.set(path, { path, oid: '', size: data.length, kind: 'other' });
    } else {
      refuseUnless(prev, 'stale');
      tree.delete(path);
      if (f.kind === 'rename') {
        refuseUnless(!tree.has(f.to), 'conflict');
        tree.set(f.to, { ...prev, path: f.to });
      }
    }
  }
  let total = 0;
  for (const e of tree.values()) {
    total += e.size;
    for (let i = e.path.indexOf('/'); i >= 0; i = e.path.indexOf('/', i + 1))
      refuseUnless(!tree.has(e.path.slice(0, i)), 'conflict');
  }
  refuseUnless(distinctPaths(tree.keys()), 'conflict');
  refuseUnless(total <= LIBRARY_BYTES, 'limit');
  return puts;
}
export function getChange(s: Scope, id: string) {
  const c = s.db.get('change', id);
  refuseUnless(c && access(s).readable(c), 'not_found');
  return c;
}
function maySubmit(s: Scope, files: FileChange[], agent: boolean) {
  member(s);
  const { allows } = access(s);
  refuseUnless(
    s.ctx.permit(s.caller.person, s.network, 'library.propose') &&
      files.every((f) => paths(f).every((p) => allows(p, true, agent))),
    'no_access',
  );
}
export async function submit(s: Scope, input: z.infer<typeof changeRequest>, restoreHash?: string) {
  const { session, ...body } = input;
  const by = author(s, session);
  maySubmit(s, body.files, !!session);
  for (const file of body.files) {
    if (file.kind !== 'put' || !('base64' in file.content)) continue;
    const data = bytes(file.content);
    if (!data.includes(0) && Buffer.from(data.toString()).equals(data))
      throw new Refusal('invalid', { reason: 'Use text for UTF-8 files.' });
  }
  const hash = digest(body);
  const existing = s.db.get('change', body.id);
  if (existing) {
    refuseUnless(
      existing.restoreHash === restoreHash &&
        existing.digest === hash &&
        existing.reason === body.reason &&
        JSON.stringify(existing.author) === JSON.stringify(by),
      'conflict',
    );
    return loadChange(s, existing);
  }
  const tree = await s.git.tree(version(s, body.base)?.commit);
  quota(s, apply(tree, body.files), by);
  maySubmit(s, body.files, !!session);
  const outdated = stale(s, body.base, new Set(body.files.flatMap(paths)));
  const change: LibraryChange = {
    ...body,
    author: by,
    digest: hash,
    at: s.ctx.clock(),
    state: outdated ? 'out_of_date' : 'pending',
  };
  storeChange(s, change, restoreHash);
  notify(s, change.id);
  return change;
}
export async function restore(s: Scope, n: number, requested: string[], id: string = randomUUID()) {
  client(s);
  const restoreHash = createHash('sha256')
    .update(JSON.stringify([n, requested]))
    .digest('base64url');
  const existing = s.db.get('change', id);
  if (existing) {
    refuseUnless(
      existing.restoreHash === restoreHash &&
        existing.author.kind === 'person' &&
        existing.author.id === s.caller.person,
      'conflict',
    );
    refuseUnless(access(s).readable(existing), 'no_access');
    return loadChange(s, existing);
  }
  const head = s.db.current();
  const old = await s.git.tree(version(s, n)?.commit),
    now = await s.git.tree(head?.commit);
  const { allows } = access(s);
  const files: FileChange[] = [];
  let size = 0;
  for (const path of new Set(
    requested.length ? requested : [...old.keys(), ...now.keys()].filter((p) => allows(p)),
  )) {
    refuseUnless(allows(path), 'no_access');
    const before = old.get(path),
      previous = now.get(path)?.oid ?? null;
    if ((before?.oid ?? null) === previous) continue;
    refuseUnless(allows(path, true), 'no_access');
    if (before) {
      size += before.size;
      refuseUnless(size <= LIBRARY_CHANGE_BYTES, 'limit');
      files.push({ kind: 'put', path, previous, content: await s.git.read(before.oid) });
    } else if (!before && previous) files.push({ kind: 'delete', path, previous });
  }
  if (!files.length) throw new Refusal('conflict', { reason: 'nothing-to-restore' });
  refuseUnless(files.length <= 4096, 'limit');
  return submit(
    s,
    changeRequest.parse({
      id,
      base: head?.n ?? 0,
      reason: `Restore version ${n}`,
      files,
    }),
    restoreHash,
  );
}
export function resolveChange(
  s: Scope,
  id: string,
  state: 'declined' | 'withdrawn',
  declineReason?: string,
) {
  const c = getChange(s, id);
  refuseUnless(c.state === 'pending' || c.state === 'out_of_date', 'conflict');
  if (state === 'declined') {
    client(s);
    refuseUnless(s.ctx.permit(s.caller.person, s.network, 'library.approve'), 'no_access');
  } else
    refuseUnless(
      c.author.kind === 'person'
        ? s.caller.kind === 'client' && s.caller.person === c.author.id
        : c.author.person === s.caller.person &&
            (s.caller.kind === 'client' || s.caller.device === c.author.machine),
      'no_access',
    );
  finish(s, { ...c, state, declineReason });
  cleanPayloads(s);
  notify(s);
  return {};
}
