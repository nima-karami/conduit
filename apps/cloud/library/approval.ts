import type { LibraryChange, LibraryVersion } from '@conduit/protocol/network/library';
import { libraryItemLabel } from '@conduit/protocol/network/library-policy';
import { apply, digest } from './changes';
import { access, notify, paths } from './collections';
import { cleanPayloads, finish, loadChange, type StoredChange } from './payloads';
import { client, publish, Refusal, refuseUnless, type Scope } from './versions';

export function saveVersion(
  s: Scope,
  v: LibraryVersion,
  touched: Set<string>,
  approved?: LibraryChange,
) {
  const { db } = s;
  for (const c of db.list('change')) {
    if (c.id === approved?.id) finish(s, { ...c, state: 'approved' });
    else if (c.state === 'pending' && c.files.some((f) => paths(f).some((p) => touched.has(p))))
      db.save('change', c.id, { ...c, state: 'out_of_date' });
  }
  const renames = approved?.files.flatMap((f) =>
    f.kind === 'rename' ? [{ from: f.from, to: f.to }] : [],
  );
  if (renames?.length) db.save('renames', v.n, renames);
  db.save('version', v.n, v);
  db.save('touched', v.n, [...touched]);
  db.save('publish', 'head', { commit: v.commit, prune: !approved });
  s.ctx.record(s.network, {
    who: s.caller.person,
    what: approved ? 'library-approved' : 'library-erased',
  });
}
function approvalAccess(s: Omit<Scope, 'git'>) {
  client(s);
  refuseUnless(s.ctx.permit(s.caller.person, s.network, 'library.approve'), 'no_access');
  return access(s).readable;
}
function approvalRefusal(change: StoredChange, readable: ReturnType<typeof approvalAccess>) {
  if (!readable(change)) return 'not_found';
  return change.state === 'pending' ? undefined : 'stale';
}
function eligible(s: Scope, id: string) {
  const readable = approvalAccess(s);
  const change = s.db.get('change', id);
  refuseUnless(change, 'not_found');
  const refusal = approvalRefusal(change, readable);
  if (refusal) throw new Refusal(refusal);
  return change;
}
export function pendingApprovals(s: Omit<Scope, 'git'>) {
  const readable = approvalAccess(s);
  const rows = [];
  for (const change of s.db.pendingChanges()) {
    if (approvalRefusal(change, readable)) continue;
    if (rows.length === 100) return { rows, more: true };
    const first = change.files[0];
    const title = first
      ? libraryItemLabel(first.kind === 'rename' ? first.to : first.path)
      : change.reason;
    rows.push({ id: change.id, title });
  }
  return { rows, more: false };
}
export async function approve(s: Scope, id: string, assertion?: Record<string, unknown>) {
  const c = await loadChange(s, eligible(s, id));
  refuseUnless(digest(c) === c.digest, 'conflict');
  eligible(s, id);
  const {
    ctx,
    network,
    caller: { person },
    db,
    git,
  } = s;
  const purpose = {
    action: 'library-approve',
    network,
    target: `${id}:${c.base}`,
    digest: c.digest,
  } as const;
  if (!assertion) return { digest: c.digest, options: await ctx.passkeyOptions(person, purpose) };
  const result = await ctx.verifyPasskey(person, purpose, assertion);
  if (!result.ok) throw new Refusal(result.error);
  const head = db.current(),
    parent = head?.n ?? 0,
    n = parent + 1;
  const tree = await git.tree(head?.commit);
  let puts: Map<string, Buffer>;
  try {
    puts = apply(tree, c.files);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    const stored = eligible(s, id);
    db.save('change', id, { ...stored, state: 'out_of_date' });
    notify(s);
    throw new Refusal('stale');
  }
  const commit = await git.commit(head?.commit, tree, puts, n);
  const v: LibraryVersion = {
    n,
    parent,
    author: c.author,
    approvedBy: person,
    at: ctx.clock(),
    note: c.reason,
    commit,
  };
  db.atomic(() => {
    refuseUnless(eligible(s, id).digest === c.digest, 'stale');
    saveVersion(s, v, new Set(c.files.flatMap(paths)), c);
  });
  notify(s);
  cleanPayloads(s);
  // The transaction saved the version and a durable publication request. Maintenance retries it.
  await publish(s).catch(() => undefined);
  return v;
}
