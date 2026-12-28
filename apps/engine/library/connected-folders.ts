import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { runGitBin } from '@conduit/git/git-exec';
import { type DirWatch, watchDir } from '@conduit/node-support/watch-dir';
import { GIT_TIMEOUT } from '@conduit/protocol/git';
import {
  type FileChange,
  LIBRARY_BYTES,
  LIBRARY_CHANGE_BYTES,
  LIBRARY_FILE_BYTES,
} from '@conduit/protocol/network/library';
import { hasSecretBytes, safeLibraryPath } from '@conduit/protocol/network/library-policy';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import type { FolderComparison } from '@conduit/workspace/contracts/client-host';
import { LIBRARY_LIMITS } from '@conduit/workspace/contracts/library';
import { gitWriteDenied } from '@conduit/workspace/network/fs-deny';
import { openConfined, readPrefix, resolveInSource } from './confine';
import { answer, CloudError, type createMirror, type LibraryCloud, type Snapshot } from './mirror';
import { createSourcePolicy } from './never-served';
import { runsByItself } from './runs-by-itself';
import { blobId, blockedFile, contentOf } from './secret-patterns';

export interface Preview {
  files: Map<string, Buffer>;
  sizes: Map<string, number>;
  excluded: { path: string; reason: string }[];
  total: number;
}
function canonical(path: string) {
  const real = fs.realpathSync.native(path);
  if (real === resolve(path)) return true;
  if (process.platform !== 'win32' && process.platform !== 'darwin') return false;
  for (let part = resolve(path); dirname(part) !== part; part = dirname(part))
    if (fs.lstatSync(part).isSymbolicLink()) return false;
  const a = fs.statSync(path),
    b = fs.statSync(real);
  return a.dev === b.dev && a.ino === b.ino;
}
function read(root: string, path: string) {
  const resolved = resolveInSource(root, path);
  if (!resolved.ok || !canonical(resolved.abs) || resolved.stat.size > LIBRARY_FILE_BYTES) return;
  const handle = openConfined(resolved);
  if (!handle.ok) return;
  try {
    const bytes = readPrefix(handle.fd, resolved.stat.size + 1);
    return bytes.length === resolved.stat.size ? bytes : undefined;
  } finally {
    fs.closeSync(handle.fd);
  }
}
// What runsByItself compares paths against: they are relative to the repository, so that a
// connected subfolder such as .vscode keeps its name.
async function runContext(root: string) {
  const git = (...args: string[]) =>
    runGitBin('git', args, { cwd: root, timeoutMs: GIT_TIMEOUT.metadata });
  const top = await git('rev-parse', '--show-toplevel');
  const base = top.ok ? resolve(top.stdout.trim()) : dirname(root);
  const configured = await git('config', '--type=path', '--get', 'core.hooksPath');
  const relativeToBase = (path: string) => relative(base, path).split(sep).join('/');
  return {
    path: (file: string) => relativeToBase(file),
    hooks:
      configured.ok && configured.stdout.trim()
        ? relativeToBase(resolve(base, configured.stdout.replace(/\r?\n$/, '')))
        : undefined,
  };
}
export async function previewFolder(root: string, exclude: string[]): Promise<Preview> {
  const policy = createSourcePolicy(root, exclude),
    repo = await policy.git();
  if (!canonical(root)) throw Error('Locate this folder again.');
  const out: Preview = { files: new Map(), sizes: new Map(), excluded: [], total: 0 };
  async function walk(rel: string) {
    const dir = join(root, rel);
    if (!canonical(dir)) throw Error('Folder changed.');
    const items = fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({
      path: rel ? `${rel}/${e.name}` : e.name,
      abs: join(dir, e.name),
      directory: e.isDirectory(),
      file: e.isFile(),
    }));
    const ignored = await policy.ignored(items, repo);
    for (const item of items) {
      const { path, abs, directory, file } = item;
      const reason =
        policy.staticReason(abs, directory) ??
        (ignored.has(abs)
          ? 'gitignored'
          : !safeLibraryPath(path) || (!directory && !file)
            ? 'never_served'
            : undefined);
      if (reason) {
        out.excluded.push({ path, reason });
        continue;
      }
      if (directory) {
        await walk(path);
        continue;
      }
      const bytes = read(root, path);
      if (!bytes || bytes.length > LIBRARY_FILE_BYTES || hasSecretBytes(bytes)) {
        out.excluded.push({
          path,
          reason: !bytes || bytes.length > LIBRARY_FILE_BYTES ? 'unavailable_or_large' : 'secret',
        });
        continue;
      }
      if (out.files.size >= LIBRARY_LIMITS.indexPerSource) throw Error('Too many files.');
      if (out.total + bytes.length > LIBRARY_BYTES) throw Error('Folder exceeds 500 MB.');
      out.files.set(path, Buffer.from(blobId(bytes), 'hex'));
      out.sizes.set(path, bytes.length);
      out.total += bytes.length;
    }
  }
  await walk('');
  return out;
}
/** Whether the machine's owner approved every change to `path` since the folder last had `base`. */
type Approved = (path: string, base: string | undefined) => Promise<boolean>;
const LOOK_MS = 5000;
type Connection = {
  root: string;
  prefix: string;
  exclude: string[];
  initial: Preview | [string, string][];
  submitted?: { rel: string; before?: string; id?: string }[];
  previous?: string;
  conflicts?: string[];
  declined?: [string, string][];
  changed?(): void;
  /** The folder is back, or an edit in it could not be proposed. */
  refresh?(): void;
  authorized?(): boolean;
  propose(files: FileChange[], part: number, total: number): Promise<void>;
};
export function createConnectedFolder({
  root,
  prefix,
  exclude,
  initial,
  propose,
  changed,
  refresh,
  authorized = () => true,
  ...stored
}: Connection) {
  if (!safeLibraryPath(prefix)) throw Error('Invalid folder name.');
  const base = new Map<string, string>(
    Array.isArray(initial)
      ? initial
      : [...initial.files].map(([rel, data]) => [rel, data.toString('hex')]),
  );
  // Files this machine never had and was told to do without, by the Library content declined.
  const declined = new Map(stored.declined);
  let submitted = stored.submitted ?? [];
  let previous = stored.previous ?? '',
    watch: DirWatch | undefined,
    timer: NodeJS.Timeout | undefined,
    look: NodeJS.Timeout | undefined,
    missing = false,
    closed = false;
  let state: 'connected' | 'unavailable' | 'conflict' = 'connected';
  const conflicts = new Set<string>(stored.conflicts);
  let retry = true;
  let tail = Promise.resolve();
  function serial<T>(fn: () => Promise<T>) {
    const result = tail.then(fn);
    tail = result.then(
      () => undefined,
      () => {
        state = 'unavailable';
      },
    );
    return result;
  }
  async function scan(deleted = false, expected?: Preview) {
    if (closed) return;
    let preview: Preview;
    try {
      preview = await previewFolder(root, exclude);
    } catch (e) {
      state = 'unavailable';
      if (expected) throw e;
      if (!fs.existsSync(root)) lost();
      if (
        (e as NodeJS.ErrnoException).code !== 'ENOENT' ||
        fs.existsSync(root) ||
        (!deleted && !fs.existsSync(dirname(root)))
      )
        return;
      preview = { files: new Map(), sizes: new Map(), excluded: [], total: 0 };
    }
    if (
      expected &&
      (preview.files.size !== expected.files.size ||
        [...expected.files].some(([p, b]) => !preview.files.get(p)?.equals(b)))
    )
      throw Error('Preview changed.');
    const changes: Array<{ rel: string; before?: string; id?: string }> = [];
    for (const rel of new Set([...base.keys(), ...preview.files.keys()])) {
      if (
        conflicts.has(rel) ||
        preview.excluded.some((e) => rel === e.path || rel.startsWith(`${e.path}/`))
      )
        continue;
      const id = preview.files.get(rel)?.toString('hex');
      // A declined file they made themselves edits the Library's; one still absent is no removal.
      if (id && declined.get(rel) === id) {
        base.set(rel, id);
        declined.delete(rel);
      }
      const before = base.get(rel) ?? (id ? declined.get(rel) : undefined);
      if (id !== before) changes.push({ rel, before, id });
    }
    const digest = changes.length ? blobId(Buffer.from(JSON.stringify(changes))) : '';
    if (previous !== digest && !closed) {
      const remaining = new Map(changes.map((change) => [change.rel, change]));
      // A part approved elsewhere advances the base, leaving the other open reviews intact.
      if (
        submitted.length > changes.length &&
        submitted.every((old) => {
          const next = remaining.get(old.rel);
          return next
            ? old.id === next.id && old.before === next.before
            : base.get(old.rel) === old.id;
        })
      ) {
        submitted = changes;
        previous = digest;
        retry = false;
        changed?.();
        return;
      }
      retry = true;
      const parts: [typeof changes, ...(typeof changes)[]] = [[]];
      let size = 0;
      for (const change of changes) {
        const bytes = preview.sizes.get(change.rel) ?? 0;
        if (size + bytes > LIBRARY_CHANGE_BYTES || parts[parts.length - 1].length >= 4096) {
          parts.push([]);
          size = 0;
        }
        parts[parts.length - 1].push(change);
        size += bytes;
      }
      for (const [index, part] of parts.entries()) {
        if (closed || !authorized()) throw Error('Signed out.');
        const files = part.map(({ rel, before, id }): FileChange => {
          const path = `${prefix}/${rel}`;
          if (!id && before) return { kind: 'delete', previous: before, path };
          const data = read(root, rel);
          if (!data || blobId(data) !== id) throw Error('Folder changed.');
          return { kind: 'put', path, previous: before ?? null, content: contentOf(data) };
        });
        if (blockedFile(files)) throw Error('Folder change blocked.');
        await propose(files, index + 1, parts.length);
      }
      submitted = changes;
      previous = digest;
      changed?.();
    }
    retry = false;
    if (fs.existsSync(root)) state = conflicts.size ? 'conflict' : 'connected';
  }
  async function apply(
    snapshot: Map<string, Buffer>,
    resolvePath?: string,
    blocked: string[] = [],
    approved: Approved = async () => false,
  ) {
    if (closed || !fs.existsSync(root)) {
      state = 'unavailable';
      lost();
      return [];
    }
    const next = new Map(
      [...snapshot]
        .filter(([p]) => p.startsWith(`${prefix}/`))
        .map(([p, b]) => [p.slice(prefix.length + 1), b] as const),
    );
    const current = await previewFolder(root, exclude);
    const policy = createSourcePolicy(root, exclude),
      repo = await policy.git();
    const context = await runContext(root);
    let denied: ((path: string) => boolean) | undefined;
    for (const rel of new Set([...base.keys(), ...next.keys(), ...declined.keys()])) {
      if (resolvePath && rel !== resolvePath) continue;
      if (blocked.includes(`${prefix}/${rel}`)) {
        conflicts.add(rel);
        continue;
      }
      const after = next.get(rel),
        target = join(root, rel);
      const nextId = after && blobId(after);
      const without = base.has(rel) ? undefined : declined.get(rel);
      // With a file of their own here, the declined content is what both sides started from.
      const local = without !== undefined && !!fs.lstatSync(target, { throwIfNoEntry: false });
      const before = base.get(rel) ?? (local || nextId === without ? without : undefined);
      if (nextId === before) {
        if (nextId !== without) declined.delete(rel);
        conflicts.delete(rel);
        continue;
      }
      if (
        !safeLibraryPath(rel) ||
        policy.staticReason(target) ||
        current.excluded.some((e) => rel === e.path || rel.startsWith(`${e.path}/`)) ||
        (await policy.ignored([{ abs: target, directory: false }], repo)).size ||
        (after && hasSecretBytes(after))
      ) {
        conflicts.add(rel);
        continue;
      }
      // Finish asynchronous policy checks before comparing the current bytes.
      // Choosing the Library version cannot override Git's write protection.
      try {
        denied ??= await gitWriteDenied().catch(() => () => true);
        if (denied(target)) {
          conflicts.add(rel);
          continue;
        }
      } catch {
        conflicts.add(rel);
        continue;
      }
      const runs = (data: Buffer | undefined) =>
        runsByItself({
          path: context.path(target),
          hooks: context.hooks,
          mode: data && fs.statSync(target).mode,
          before: data,
          after,
        });
      // A held file stays held: approval of a later change does not cover the one not seen.
      const trusted =
        without === undefined &&
        !conflicts.has(rel) &&
        runs(read(root, rel)) &&
        (await approved(`${prefix}/${rel}`, before));
      if (closed || !authorized()) throw Error('Signed out.');
      // The choice was for other content; this one is decided from here on.
      declined.delete(rel);
      const data = read(root, rel);
      const equal = (expected: string | undefined) =>
        data ? blobId(data) === expected : !expected && !fs.existsSync(target);
      if (!equal(nextId)) {
        if (rel !== resolvePath && !equal(before)) {
          conflicts.add(rel);
          continue;
        }
        if (rel !== resolvePath && !trusted && runs(data)) {
          conflicts.add(rel);
          continue;
        }
        let parent = root;
        for (const segment of rel.split('/').slice(0, -1)) {
          parent = join(parent, segment);
          if (fs.existsSync(parent) && !canonical(parent)) break;
          if (!fs.existsSync(parent)) fs.mkdirSync(parent);
        }
        if (!fs.existsSync(dirname(target)) || !canonical(dirname(target))) {
          conflicts.add(rel);
          continue;
        }
        if (after)
          atomicWriteFileSync(target, after, fs, {
            mode: data ? fs.statSync(target).mode : 0o600,
            syncData: true,
            retryLockedRename: true,
          });
        else fs.unlinkSync(target);
      }
      conflicts.delete(rel);
      if (nextId) base.set(rel, nextId);
      else base.delete(rel);
    }
    state = conflicts.size ? 'conflict' : 'connected';
    return [...conflicts];
  }
  function schedule(deleted = false) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      serial(() => scan(deleted)).catch(() => refresh?.());
    }, 200);
    timer.unref();
  }
  // A folder without a watch can't say that it is back, as when its drive is plugged in again.
  function lookAgain() {
    clearTimeout(look);
    if (closed) return;
    look = setTimeout(() => {
      const back = missing;
      try {
        start();
      } catch {
        // It is there but can't be watched yet, as while its drive is still being mounted.
        state = 'unavailable';
        missing = back;
        lookAgain();
      }
      if (!watch) return;
      void serial(() => scan());
      if (back) refresh?.();
    }, LOOK_MS);
    look.unref();
  }
  // On a Mac the watch of a folder that vanished stays open and often says nothing, so every start looks.
  function lost() {
    watch?.close();
    watch = undefined;
    missing = true;
    lookAgain();
  }
  function start() {
    if (closed) return;
    if (!fs.existsSync(root)) {
      state = 'unavailable';
      lost();
      return;
    }
    if (watch) return;
    missing = false;
    clearTimeout(look);
    watch = watchDir(
      root,
      {
        recursive: true,
        onSkip: () => {
          state = 'unavailable';
        },
      },
      () => schedule(),
      (err) => {
        watch = undefined;
        state = 'unavailable';
        missing = !fs.existsSync(root);
        lookAgain();
        if (!err) schedule(true);
      },
    );
    retry = true;
  }
  return {
    scan: (expected?: Preview) =>
      serial(async () => {
        retry = true;
        await scan(false, expected);
      }),
    retry: () => retry,
    metadata: () => ({ submitted, previous, conflicts: [...conflicts], declined: [...declined] }),
    resolve: (rel: string, choice: 'mine' | 'library', snapshot: Map<string, Buffer>) =>
      serial(async () => {
        if (!conflicts.has(rel) || !authorized()) throw Error('Conflict unavailable.');
        if (choice === 'library') await apply(snapshot, rel);
        else {
          const remote = snapshot.get(`${prefix}/${rel}`);
          // Declining a file this machine never had must not propose removing it for everyone.
          const never = !base.has(rel) && !fs.lstatSync(join(root, rel), { throwIfNoEntry: false });
          declined.delete(rel);
          if (!remote) base.delete(rel);
          else if (never) declined.set(rel, blobId(remote));
          else base.set(rel, blobId(remote));
          conflicts.delete(rel);
        }
        if (conflicts.has(rel)) throw Error('Unable to resolve file.');
        changed?.();
        await scan();
      }),
    sides: (rel: string, snapshot: Map<string, Buffer>) =>
      serial(async (): Promise<FolderComparison> => {
        if (!conflicts.has(rel) || !authorized()) throw Error('Conflict unavailable.');
        const target = join(root, rel);
        const policy = createSourcePolicy(root, exclude);
        if (
          !safeLibraryPath(rel) ||
          policy.staticReason(target) ||
          (await policy.ignored([{ abs: target, directory: false }], await policy.git())).size
        )
          return { withheld: 'excluded' };
        const stat = fs.lstatSync(target, { throwIfNoEntry: false });
        const mine = stat && read(root, rel);
        if (stat && !mine)
          return {
            withheld: stat.isFile() && stat.size > LIBRARY_FILE_BYTES ? 'too_large' : 'excluded',
          };
        if (mine && hasSecretBytes(mine)) return { withheld: 'secret' };
        const theirs = snapshot.get(`${prefix}/${rel}`);
        return {
          mine: mine ? contentOf(mine) : null,
          library: theirs ? contentOf(theirs) : null,
        };
      }),
    baseline: () => [...base],
    apply: (snapshot: Map<string, Buffer>, blocked?: string[], approved?: Approved) =>
      serial(() => apply(snapshot, undefined, blocked, approved)),
    start,
    status: () => state,
    disconnect() {
      closed = true;
      watch?.close();
      clearTimeout(timer);
      clearTimeout(look);
      return tail;
    },
  };
}

type Folder = {
  root: string;
  prefix: string;
  exclude: string[];
  base: [string, string][];
  person: string;
  submitted?: { rel: string; before?: string; id?: string }[];
  previous?: string;
  conflicts?: string[];
  declined?: [string, string][];
  pending: string[];
  ready: boolean;
  version: number;
};
export function createFolderConnections(
  cloud: LibraryCloud,
  mirror: ReturnType<typeof createMirror>,
  person: () => string | undefined,
  refresh?: () => void,
) {
  const active = new Map<
    string,
    Map<string, { record: Folder; folder: ReturnType<typeof createConnectedFolder> }>
  >();
  function save(network: string) {
    const records = [...(active.get(network)?.values() ?? [])]
      .filter((x) => x.record.ready)
      .map(({ record, folder }) => ({ ...record, ...folder.metadata(), base: folder.baseline() }));
    if (!person() || records.some((r) => r.person !== person())) return;
    mirror.save(network, `folders:${person()}`, Buffer.from(JSON.stringify(records)));
  }
  function attach(network: string, record: Folder) {
    const group = active.get(network);
    if (!group || group.has(record.prefix)) throw Error('Already connected.');
    const authorized = () =>
      record.person === person() && group.get(record.prefix)?.record === record;
    function check() {
      if (!authorized() || mirror.current(network)?.person !== record.person)
        throw Error('Library unavailable.');
    }
    const folder = createConnectedFolder({
      ...record,
      initial: record.base,
      authorized,
      changed: () => save(network),
      refresh,
      async propose(files, part, total) {
        check();
        if (part === 1) {
          for (const id of record.pending) {
            check();
            const params = { id };
            const change = await cloud.library(network, 'GET changes/:id', { params });
            if (!change.ok && change.error !== 'not_found') throw new CloudError(change.error);
            if (change.ok && ['pending', 'out_of_date'].includes(change.value.state)) {
              check();
              await answer(cloud.library(network, 'POST changes/:id/withdraw', { params }));
            }
          }
          record.pending = [];
        }
        if (files.length) {
          check();
          const id = randomUUID();
          record.pending.push(id);
          save(network);
          await answer(
            cloud.library(network, 'POST changes', {
              body: {
                id,
                base: record.version,
                reason: `Connected folder updated${total > 1 ? ` (${part} of ${total})` : ''}`,
                files,
              },
            }),
          );
        }
      },
    });
    group.set(record.prefix, { record, folder });
    return folder;
  }
  function files(snap: Snapshot, prefix: string) {
    const snapshot = new Map<string, Buffer>();
    for (const e of snap.entries)
      if (e.path.startsWith(`${prefix}/`)) {
        const data = mirror.open(snap.network, e.oid);
        if (!data) throw Error('Missing file.');
        snapshot.set(e.path, data);
      }
    return snapshot;
  }
  // The installed settings' rule (materializer `authorized`): a sensitive change needs the owner's
  // own approval at the version that made it, since the latest approver may not have seen it.
  function approvals(snap: Snapshot, after: number): Approved {
    const { network, version: head } = snap;
    type Seen = { approvedBy: string; files: Map<string, string> };
    let loading: Promise<Seen[]> | undefined;
    const filesOf = (entries: { path: string; oid: string }[]) =>
      new Map(entries.map((e) => [e.path, e.oid]));
    async function load(): Promise<Seen[]> {
      if (!head) return [];
      const between: Seen[] = [];
      if (after < head.n - 1) {
        const query = { before: head.n };
        const history = await answer(cloud.library(network, 'GET history', { query }));
        for (const v of history.filter((v) => v.n > after).sort((a, b) => a.n - b.n)) {
          const params = { n: String(v.n) };
          const tree = await answer(cloud.library(network, 'GET versions/:n/tree', { params }));
          between.push({ approvedBy: v.approvedBy, files: filesOf(tree) });
        }
        if (between.length !== head.n - after - 1) throw Error('Incomplete history.');
      }
      return [...between, { approvedBy: head.approvedBy, files: filesOf(snap.entries) }];
    }
    return async (path, base) => {
      loading ??= load();
      // Unreadable history approves nothing; the file waits for the owner's choice.
      const versions = await loading.catch(() => undefined);
      if (!versions) return false;
      let previous = base;
      for (const { approvedBy, files } of versions) {
        const next = files.get(path);
        if (next !== previous && approvedBy !== snap.person) return false;
        previous = next;
      }
      return true;
    };
  }
  async function suspend(network: string) {
    const group = active.get(network);
    active.delete(network);
    for (const { folder } of group?.values() ?? []) await folder.disconnect();
  }
  async function update(snap: Snapshot, networkOwner: string) {
    const { network, version } = snap;
    if (!active.has(network)) {
      active.set(network, new Map());
      const stored = mirror.open(network, `folders:${snap.person}`);
      if (stored)
        for (const record of JSON.parse(stored.toString()) as Folder[])
          if (record.person === snap.person) attach(network, record);
    }
    let failure: unknown;
    for (const { record, folder } of active.get(network)?.values() ?? []) {
      if (!record.ready) continue;
      try {
        if (
          networkOwner !== snap.person &&
          !snap.collections.some(
            (c) =>
              c.people.some((p) => p.id === snap.person) &&
              c.paths.some((p) => record.prefix === p || record.prefix.startsWith(`${p}/`)),
          )
        ) {
          await disconnect(network, record.prefix);
          continue;
        }
        folder.start();
        const changed = version && version.n > record.version;
        if (changed) {
          await folder.apply(
            files(snap, record.prefix),
            snap.blocked,
            approvals(snap, record.version),
          );
          if (folder.status() !== 'unavailable') record.version = version.n;
          save(network);
        }
        if (changed || folder.retry()) await folder.scan();
      } catch (e) {
        failure ??= e;
      }
    }
    if (failure) throw failure;
  }
  async function connect(
    network: string,
    root: string,
    prefix: string,
    exclude: string[],
    preview: Preview,
  ) {
    if (active.get(network)?.has(prefix)) throw Error('Choose an unused folder.');
    const snapshot = mirror.current(network);
    if (!snapshot || snapshot.person !== person()) throw Error('Library unavailable.');
    if (
      [...snapshot.entries.map((e) => e.path), ...(snapshot.blocked ?? [])].some(
        (p) => p === prefix || p.startsWith(`${prefix}/`),
      )
    )
      throw Error('Choose an unused folder.');
    if (snapshot.entries.reduce((size, e) => size + e.size, preview.total) > LIBRARY_BYTES)
      throw Error('Library exceeds 500 MB.');
    const record: Folder = {
      root,
      prefix,
      exclude,
      base: [],
      version: snapshot.version?.n ?? 0,
      person: snapshot.person,
      pending: [],
      ready: false,
    };
    const folder = attach(network, record);
    try {
      await folder.scan(preview);
      if (snapshot.person !== person()) throw Error('Signed out.');
      record.ready = true;
      save(network);
      folder.start();
      return folder.status();
    } catch (e) {
      await folder.disconnect();
      active.get(network)?.delete(prefix);
      for (const id of record.pending)
        if (person() === record.person)
          await cloud
            .library(network, 'POST changes/:id/withdraw', { params: { id } })
            // At worst the change waits for the owner, who can decline it.
            .catch(() => undefined);
      throw e;
    }
  }
  async function locate(network: string, prefix: string, root: string) {
    const group = active.get(network),
      item = group?.get(prefix);
    if (
      !group ||
      !item ||
      item.record.person !== person() ||
      item.folder.status() !== 'unavailable'
    )
      throw Error('Folder unavailable.');
    const preview = await previewFolder(root, item.record.exclude);
    if (!preview.files.size || group.get(prefix) !== item || item.record.person !== person())
      throw Error('Folder unavailable.');
    await item.folder.disconnect();
    if (group.get(prefix) !== item || item.record.person !== person())
      throw Error('Folder unavailable.');
    const record = {
      ...item.record,
      ...item.folder.metadata(),
      base: item.folder.baseline(),
      root,
    };
    group.delete(prefix);
    const folder = attach(network, record);
    save(network);
    folder.start();
    await folder.scan(preview);
  }
  async function disconnect(network: string, prefix: string) {
    const group = active.get(network);
    const item = group?.get(prefix);
    if (!item || item.record.person !== person()) throw Error('Folder unavailable.');
    await item.folder.disconnect();
    group?.delete(prefix);
    save(network);
  }
  // The folder and the Library content a conflict is between, for its owner.
  function inConflict(network: string, prefix: string, rel: string) {
    const item = active.get(network)?.get(prefix),
      snap = mirror.current(network);
    if (
      !item ||
      item.record.person !== person() ||
      !snap ||
      snap.person !== person() ||
      snap.blocked?.includes(`${prefix}/${rel}`) ||
      item.record.version !== snap.version?.n
    )
      throw Error('Conflict unavailable.');
    return { folder: item.folder, library: files(snap, prefix) };
  }
  async function resolveConflict(
    network: string,
    prefix: string,
    rel: string,
    choice: 'mine' | 'library',
  ) {
    const { folder, library } = inConflict(network, prefix, rel);
    await folder.resolve(rel, choice, library);
    save(network);
  }
  async function retain(networks: Set<string>) {
    for (const [network, group] of active)
      if (!networks.has(network) || [...group.values()].some((x) => x.record.person !== person()))
        await suspend(network);
  }
  return {
    connect,
    locate,
    disconnect,
    update,
    retain,
    suspend,
    resolve: resolveConflict,
    async compare(network: string, prefix: string, rel: string) {
      const { folder, library } = inConflict(network, prefix, rel);
      return folder.sides(rel, library);
    },
    status: (id: string) =>
      [...(active.get(id)?.values() ?? [])]
        .filter((x) => x.record.ready && x.record.person === person())
        .map(({ record, folder }) => ({
          prefix: record.prefix,
          state: folder.status(),
          pending: record.pending[0],
          parts: record.pending.slice(),
          conflicts: folder.metadata().conflicts,
        })),
  };
}
