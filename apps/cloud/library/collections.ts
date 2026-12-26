import type {
  Actor,
  Collection,
  FileChange,
  LibraryVersion,
} from '@conduit/protocol/network/library';
import { safeLibraryPath } from '@conduit/protocol/network/library-policy';
import type { FileInfo, StoredChange } from './payloads';
import { client, refuseUnless, type Scope } from './versions';
export function paths(file: FileChange | FileInfo) {
  return file.kind === 'rename' ? [file.from, file.to] : [file.path];
}
export function access({ ctx, network, caller, db }: Omit<Scope, 'git'>) {
  const person = caller.person,
    owner = ctx.ownerOf(network) === person;
  const manage = ctx.permit(person, network, 'library.collections') && caller.kind === 'client';
  const all = db.list('collection');
  const visible = all.flatMap((c) => {
    if (owner || manage) return [c];
    const people = c.people.filter((p) => p.id === person);
    const spaces = c.spaces.filter(
      (id) => ctx.spaceNetwork(id) === network && ctx.spaceMembers(id).includes(person),
    );
    return people.length || spaces.length ? [{ ...c, spaces, people }] : [];
  });
  function allows(path: string, write = false, agent = false) {
    if (owner) return true;
    return visible.some(
      (c) =>
        c.paths.some((p) => path === p || path.startsWith(`${p}/`)) &&
        ((!write && c.spaces.some((id) => ctx.spaceMembers(id).includes(person))) ||
          c.people.some(
            (p) =>
              p.id === person && (!agent || p.agentsToo) && (!write || p.level === 'read-propose'),
          )),
    );
  }
  function readable(c: StoredChange) {
    if (!c.files.length)
      return owner || (c.author.kind === 'person' ? c.author.id : c.author.person) === person;
    return c.files.every((f) => paths(f).every((p) => allows(p)));
  }
  function actor(a: Actor): Actor {
    if (a.kind === 'person' || a.person === person || ctx.permit(person, network, 'people.see-all'))
      return a;
    return { kind: 'person', id: a.person };
  }
  function describe(v: LibraryVersion) {
    const note = owner || db.get('touched', v.n)?.every((p) => allows(p)) ? v.note : '';
    return { ...v, note, author: actor(v.author) };
  }
  return { visible, allows, readable, describe, actor };
}
export function notify(s: Scope, change?: string) {
  const { ctx, network } = s,
    version = s.db.current()?.n ?? 0;
  for (const person of ctx.members(network)) {
    if (change) {
      const c = s.db.get('change', change);
      if (
        !c ||
        !ctx.permit(person, network, 'library.approve') ||
        !access({ ...s, caller: { person, kind: 'client', device: null } }).readable(c)
      )
        continue;
    }
    for (const device of ctx.devicesOf(person))
      ctx.notify(device, { t: 'library', network, version, change });
  }
}
export function collectionForFolder(s: Scope, id: string) {
  refuseUnless(s.ctx.permit(s.caller.person, s.network, 'library.collections'), 'no_access');
  const existing = s.db.get('collection', id);
  refuseUnless(existing, 'not_found');
  return { id: existing.id, paths: existing.paths };
}
export function setCollection(s: Scope, id: string, c?: Collection, expected?: Collection | null) {
  client(s);
  refuseUnless(s.ctx.permit(s.caller.person, s.network, 'library.collections'), 'no_access');
  if (expected !== undefined) {
    const stored = s.db.get('collection', id) ?? null;
    refuseUnless(JSON.stringify(stored) === JSON.stringify(expected), 'conflict');
  }
  if (c) {
    if (expected === null)
      refuseUnless(
        !s.db
          .list('collection')
          .some((other) => other.paths.some((path) => c.paths.includes(path))),
        'conflict',
      );
    refuseUnless(
      c.id === id &&
        c.paths.every(safeLibraryPath) &&
        c.spaces.every((space) => s.ctx.spaceNetwork(space) === s.network) &&
        c.people.every((p) => s.ctx.members(s.network).includes(p.id)),
    );
    s.db.save('collection', id, c);
  } else s.db.remove('collection', id);
  notify(s);
  return c ?? {};
}
