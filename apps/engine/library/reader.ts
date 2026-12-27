import { basename, join } from 'node:path';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import type { Collection, FileChange } from '@conduit/protocol/network/library';
import { hasSecret } from '@conduit/protocol/network/library-policy';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { agentToolArgs, type CallOutcome } from '@conduit/protocol/network/tasks';
import {
  type LibraryEntry,
  type LibraryServer,
  LIBRARY_LIMITS as limits,
} from '@conduit/workspace/contracts/library';
import type { EngineModule, LibraryTools, NetworkView, SessionReader } from '../compose/module';
import { createMachineSettings, type SettingsOptions } from './apply/materializer';
import { createFolderConnections, previewFolder } from './connected-folders';
import { createFolderImport, createLocalReads } from './folder-import';
import { answer, CloudError, createMirror, type LibraryCloud, type Snapshot } from './mirror';
import { createSearch } from './mirror-search';
import { blockedFile, contentOf } from './secret-patterns';
import { readSkillMeta } from './skill-meta';

type Dependencies = {
  directory: string;
  key: Buffer;
  cloud: LibraryCloud;
  network: NetworkView;
  sessions: SessionReader;
  clock?: () => number;
  local?: LibraryServer;
  onProposalRefused?: (notice: {
    network: string;
    id: string;
    session?: string;
    error: NetworkErrorCode;
  }) => void;
  settings?: SettingsOptions;
};
const failure = (error: NetworkErrorCode, message: string = error): CallOutcome => ({
  ok: false,
  error,
  message,
});
const success = (value: unknown): CallOutcome => ({ ok: true, value });
const lifetime = 7 * 86400000;
// Announcements bring news at once; this only finds what an announcement missed.
const ASK_MS = 60000;
const RETRY_MS = 5000;
/**
 * Only these can change what may be read. A person's entry comes with every report of their machine, and an
 * engine's access doesn't depend on roles.
 */
const concerns = (event: NetworkEvent | null) => {
  if (!event) return true;
  if (event.t !== 'directory') return ['library', 'access', 'signed-out'].includes(event.t);
  const { changed, removed } = event;
  return (['networks', 'spaces'] as const).some(
    (kind) => changed[kind]?.length || removed[kind].length,
  );
};
const matches = (c: Collection, path: string) =>
  c.paths.some((p) => path === p || path.startsWith(`${p}/`));
function accessible(
  snapshot: Snapshot,
  owner: string,
  role: string,
  space: string | null,
  write = false,
) {
  return snapshot.collections.filter((c) => {
    if (!write && space && c.spaces.includes(space)) return true;
    return (
      c.agentRoles.includes(role) &&
      (owner === snapshot.person ||
        c.people.some(
          (p) => p.id === snapshot.person && p.agentsToo && (!write || p.level === 'read-propose'),
        ))
    );
  });
}
function allowed(files: FileChange[], collections: Collection[]) {
  return files.every((f) =>
    (f.kind === 'rename' ? [f.from, f.to] : [f.path]).every((path) =>
      collections.some((c) => matches(c, path)),
    ),
  );
}
// A transport may ignore cancellation. Release our wait as well as aborting the request.
function scopedCloud(upstream: LibraryCloud, signal: AbortSignal): LibraryCloud {
  const ended = { ok: false, error: 'session_ended' } as const;
  return {
    async library(network, route, ...args) {
      if (signal.aborted) return ended;
      const request = args[0];
      const stop = request?.signal ? AbortSignal.any([signal, request.signal]) : signal;
      if (stop.aborted) return ended;
      const options = [{ ...request, signal: stop }] as typeof args;
      let cancel!: () => void;
      const stopped = new Promise<typeof ended>((resolve) => {
        cancel = () => resolve(ended);
      });
      stop.addEventListener('abort', cancel, { once: true });
      try {
        return await Promise.race([stopped, upstream.library(network, route, ...options)]);
      } finally {
        stop.removeEventListener('abort', cancel);
      }
    },
  };
}
export function createLibraryModule({
  directory,
  key,
  cloud: upstream,
  network,
  sessions,
  clock = Date.now,
  local,
  settings: options,
  onProposalRefused,
}: Dependencies) {
  const controller = new AbortController();
  const cloud = scopedCloud(upstream, controller.signal);
  const search = createSearch();
  const mirror = createMirror(directory, key, cloud, clock);
  const settings = options
    ? createMachineSettings(
        options,
        join(directory, 'apply'),
        mirror,
        cloud,
        () => network.self()?.person,
      )
    : undefined;
  const folders = createFolderConnections(
    cloud,
    mirror,
    () => network.self()?.person,
    () => {
      // An edit doesn't wait as long as what failed before it.
      failures = 0;
      void refresh();
    },
  );
  const legacy = local && createLocalReads(local, folders);
  const imports = local && createFolderImport(local, folders, () => network.self());
  const warnings = new Map<string, string>();
  const budgets = new Map<string, number[]>();
  let stop: (() => void) | undefined,
    timer: NodeJS.Timeout | undefined,
    closed = false;
  let pending: Promise<void> | undefined;
  let wanted = false;
  let failures = 0;
  async function update() {
    const self = network.self();
    const list = self ? network.networks() : [];
    if (!list) return;
    const ids = new Set(list.map((n) => n.id));
    await folders.retain(ids);
    if (closed || !self) return;
    if (options && self.person === options.person && !ids.has(options.network))
      settings?.revoke(options.network);
    mirror.retain(ids);
    await Promise.all(
      list.map(async ({ id, name, owner }) => {
        const active = () =>
          !closed &&
          network.self()?.person === self.person &&
          network.networks()?.some((n) => n.id === id);
        let snap: Snapshot;
        try {
          snap = await mirror.sync(id, self.person, { name, owner });
        } catch (e) {
          if (e instanceof CloudError && e.code === 'no_access') {
            mirror.discard(id);
            settings?.revoke(id);
            await folders.suspend(id);
          }
          warnings.set(id, e instanceof CloudError ? e.code : 'integrity');
          return;
        }
        if (closed) return;
        if (!active()) {
          mirror.discard(id);
          return;
        }
        warnings.delete(id);
        if (snap.blocked?.length) warnings.set(id, 'secret');
        const warn = (e: unknown, label: string) =>
          warnings.set(id, e instanceof CloudError ? e.code : label);
        async function flush() {
          for (const draft of mirror.pending(id, snap.person)) {
            if (!active()) return;
            const { body, role } = draft;
            try {
              if (!allowed(body.files, accessible(snap, owner, role, null, true)))
                throw new CloudError('no_access');
              await answer(cloud.library(id, 'POST changes', { body }));
              mirror.sent(id, body.id);
            } catch (e) {
              if (closed) return;
              warn(e, 'proposal');
              if (
                e instanceof CloudError &&
                [
                  'invalid',
                  'stale',
                  'no_access',
                  'conflict',
                  'not_found',
                  'session_ended',
                ].includes(e.code)
              ) {
                mirror.refuse(id, draft, e.code);
                if (active())
                  onProposalRefused?.({
                    network: id,
                    id: body.id,
                    session: body.session,
                    error: e.code,
                  });
              }
            }
          }
        }
        await Promise.all([
          folders.update(snap, owner).catch((e) => warn(e, 'folder')),
          settings?.update(snap).catch((e) => warn(e, 'settings')),
          flush().catch((e) => warn(e, 'proposal')),
        ]);
      }),
    );
  }
  async function run() {
    // What was asked for during an update may be newer than what that update read.
    while (wanted && !closed) {
      wanted = false;
      await update();
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (closed || !stop) return;
    const failed = (network.networks() ?? []).some(({ id }) => {
      const warning = warnings.get(id);
      return warning && warning !== 'secret' && warning !== 'no_access';
    });
    failures = failed ? failures + 1 : 0;
    const wait = failed ? Math.min(ASK_MS, RETRY_MS * 2 ** (failures - 1)) : ASK_MS;
    // Machines that reconnected together drift apart.
    timer = setTimeout(refresh, wait * (1 - Math.random() / 6));
    timer.unref();
  }
  function refresh() {
    if (closed) return Promise.resolve();
    wanted = true;
    pending ??= run().finally(() => {
      pending = undefined;
      schedule();
    });
    return pending;
  }
  const tools: LibraryTools = {
    async call(tool, raw, from) {
      if (closed || !sessions.roots(from).length) return failure('session_ended');
      const parsed = agentToolArgs[tool].safeParse(raw);
      if (!parsed.success) return failure('invalid');
      const args = parsed.data;
      const now = clock(),
        recent = (budgets.get(from) ?? []).filter((at) => now - at < 60000);
      if (recent.length >= limits.perSessionPerMinute) return failure('limit');
      budgets.set(from, [...recent, now]);
      const self = network.self(),
        nets = network.networks() ?? [];
      const name = 'network' in args ? args.network : undefined;
      const candidates = name
        ? nets.filter((n) => n.name === name || n.id === name)
        : [nets.find((n) => n.owner === self?.person) ?? nets[0]];
      const net = candidates.length === 1 ? candidates[0] : undefined;
      const existing =
        !name && legacy
          ? await legacy.read(from, tool, raw, self ? net?.id : undefined)
          : undefined;
      if (closed || network.self()?.person !== self?.person || !sessions.roots(from).length)
        return failure('no_access');
      if (!self || !net) {
        if (existing)
          return existing.ok
            ? success({ ...existing.value, version: 0 })
            : failure('not_found', existing.error.message);
        return failure(self ? 'not_found' : 'signed_out');
      }
      const previous = existing?.ok ? existing.value : undefined;
      if (previous && 'text' in previous) return success({ ...previous, version: 0 });
      const { id, owner } = net;
      try {
        if (tool === 'read_friction') {
          const { before, handled } = agentToolArgs.read_friction.parse(raw);
          const page = await answer(
            cloud.library(id, 'GET friction', {
              query: {
                session: from,
                before,
                handled: handled === undefined ? undefined : handled ? 'true' : 'false',
              },
            }),
          );
          if (
            closed ||
            network.self()?.person !== self.person ||
            !network.networks()?.some((n) => n.id === id) ||
            !sessions.roots(from).length
          )
            return failure('no_access');
          return success(page);
        }
        if ('what' in args) {
          const { requestId, ...entry } = args;
          if ([entry.what, entry.causes, entry.project].some((t) => t && hasSecret(t)))
            return failure('invalid');
          await answer(
            cloud.library(id, 'POST friction', {
              body: { ...entry, id: requestId, session: from },
            }),
          );
          return success({ entryId: requestId });
        }
        const snap = mirror.current(id);
        if (
          (!snap ||
            snap.person !== self.person ||
            now < snap.updated ||
            now - snap.updated >= lifetime) &&
          previous
        )
          return success({ ...previous, version: 0 });
        if (!snap || snap.person !== self.person) return failure('no_access');
        if (now < snap.updated || now - snap.updated >= lifetime) return failure('expired');
        const role = sessions.role(from),
          space = sessions.space(from);
        const collections = accessible(snap, owner, role, space, 'files' in args);
        if ('files' in args) {
          if (!allowed(args.files, collections)) return failure('no_access');
          if (
            args.files.some(
              (f) =>
                f.kind === 'put' &&
                'base64' in f.content &&
                'text' in contentOf(Buffer.from(f.content.base64, 'base64')),
            )
          )
            return failure('invalid', 'Use text for UTF-8 files.');
          const blocked = blockedFile(args.files);
          if (blocked) return failure('invalid', `Cannot add ${blocked}`);
          const body = {
            id: args.requestId,
            base: args.version,
            files: args.files,
            reason: args.reason,
            session: from,
          };
          try {
            const change = await answer(cloud.library(id, 'POST changes', { body }));
            if (closed) return failure('session_ended');
            mirror.sent(id, body.id);
            void refresh();
            return success({
              changeId: body.id,
              pending: change.state === 'pending',
              state: change.state,
            });
          } catch (e) {
            if (
              !(e instanceof CloudError) ||
              !['timeout', 'cloud_unreachable', 'machine_offline'].includes(e.code)
            )
              throw e;
            if (closed) return failure('session_ended');
            mirror.enqueue(id, body, self.person, role);
            void refresh();
            return success({ changeId: body.id, pending: true, queued: true });
          }
        }
        const respond = (value: object) =>
          success({
            ...value,
            version: snap.version?.n ?? 0,
            lastUpdated: snap.updated,
            warning: warnings.get(id),
          });
        const visible = collections.filter(
          (c) => !('collection' in args) || !args.collection || c.name === args.collection,
        );
        const entries = snap.entries.filter((e) => visible.some((c) => matches(c, e.path)));
        const textOf = (oid: string) => {
          const data = mirror.open(id, oid);
          if (!data) throw Error('Missing blob.');
          const text = data.toString();
          return !text.includes('\0') && Buffer.from(text).equals(data) ? text : undefined;
        };
        if (tool === 'read_library') {
          const {
            path,
            offset = 0,
            limit = limits.readLines,
          } = agentToolArgs.read_library.parse(raw);
          const entry = entries.find((e) => e.path === path);
          if (!entry) return failure('not_found');
          const text = textOf(entry.oid);
          if (text === undefined) return failure('invalid', 'Binary file.');
          const lines = text.split(/\r?\n/);
          const selected: string[] = [];
          let size = 0;
          for (const line of lines.slice(offset, offset + limit)) {
            size += Buffer.byteLength(line) + (selected.length ? 1 : 0);
            if (size > limits.readBytes) break;
            selected.push(line);
          }
          if (!selected.length && offset < lines.length) return failure('limit');
          const end = offset + selected.length;
          return respond({
            path,
            text: selected.join('\n'),
            totalLines: lines.length,
            nextOffset: end < lines.length ? end : undefined,
          });
        }
        const modified = new Date(snap.version?.at ?? 0).toISOString();
        const indexed = new Map<string, LibraryEntry>();
        for (const e of entries.slice(0, limits.indexPerSource)) {
          const meta =
            e.kind === 'skill' && !('query' in args) ? readSkillMeta(textOf(e.oid) ?? '') : {};
          indexed.set(e.path, {
            path: e.path,
            name: basename(e.path),
            kind: e.kind === 'other' ? 'doc' : e.kind,
            bytes: e.size,
            modified,
            ...meta,
          });
          const parts = e.path.split('/');
          while (parts.length > 1) {
            parts.pop();
            const path = parts.join('/');
            indexed.set(path, { path, name: basename(path), kind: 'folder', bytes: 0, modified });
          }
        }
        if ('query' in args) {
          const ids = new Map(entries.map((e) => [e.path, e.oid]));
          const { hits, partial } = await search.run({
            file: join(directory, 'library.sqlite'),
            key,
            network: id,
            limits,
            query: args.query.toLowerCase(),
            entries: [...indexed.values()]
              .filter((e) => !args.kind || e.kind === args.kind)
              .map((e) => ({ ...e, oid: ids.get(e.path) })),
          });
          const current = mirror.current(id);
          if (
            closed ||
            network.self()?.person !== self.person ||
            !network.networks()?.some((n) => n.id === id && n.owner === owner) ||
            !sessions.roots(from).length ||
            role !== sessions.role(from) ||
            space !== sessions.space(from) ||
            current?.person !== self.person ||
            current.version?.n !== snap.version?.n ||
            JSON.stringify(current.collections) !== JSON.stringify(snap.collections)
          )
            return failure('no_access');
          return respond({
            hits:
              legacy && previous && 'hits' in previous
                ? legacy.combine(hits, previous.hits, limits.searchHits)
                : hits,
            partial:
              entries.length > limits.indexPerSource ||
              partial ||
              !!(previous && 'partial' in previous && previous.partial),
          });
        }
        const { path = '', cursor } = agentToolArgs.browse_library.parse(raw);
        const start = Number(cursor ?? 0);
        if (!Number.isSafeInteger(start) || start < 0) return failure('invalid');
        const rows = [...indexed.values()]
          .filter((e) => e.path.slice(0, Math.max(0, e.path.lastIndexOf('/'))) === path)
          .sort((a, b) => a.name.localeCompare(b.name));
        const end = start + limits.browsePage;
        return respond({
          entries:
            legacy && previous && 'entries' in previous
              ? legacy.combine(rows.slice(start, end), previous.entries, limits.browsePage)
              : rows.slice(start, end),
          nextCursor: end < rows.length ? String(end) : undefined,
        });
      } catch (e) {
        return e instanceof CloudError
          ? failure(e.code)
          : failure('invalid', 'Library integrity check failed.');
      }
    },
  };
  /** The sealed copy, while it is this person's and still opens. */
  function saved(id: string) {
    const person = network.self()?.person;
    return closed || !person ? undefined : mirror.kept(id, person);
  }
  function held() {
    const person = network.self()?.person;
    return closed || !person ? [] : mirror.held(person);
  }
  function savedFile(id: string, path: string) {
    const entry = saved(id)?.entries.find((e) => e.path === path);
    const data = entry && mirror.open(id, entry.oid);
    if (!data) throw Error('Not in the saved copy.');
    const text = data.toString();
    return !text.includes('\0') && Buffer.from(text).equals(data)
      ? { text }
      : { base64: data.toString('base64') };
  }
  const refused = (id: string) =>
    mirror
      .pending(id, network.self()?.person ?? '', 'refused')
      .map((d) => ({ ...d.body, error: d.error }));
  let closing: Promise<void> | undefined;
  function close() {
    if (closing) return closing;
    closed = true;
    controller.abort();
    stop?.();
    clearTimeout(timer);
    closing = Promise.resolve(pending)
      .catch(() => {
        /* Refresh errors belong to the caller of refresh. */
      })
      .finally(() => folders.retain(new Set()))
      .finally(search.close)
      .finally(mirror.close);
    return closing;
  }
  const module: EngineModule & {
    folders: Pick<
      typeof folders,
      'connect' | 'disconnect' | 'locate' | 'status' | 'resolve' | 'compare'
    > & {
      preview: typeof previewFolder;
    };
    cloud: LibraryCloud;
    queued(id: string): string[];
    refused: typeof refused;
    saved: typeof saved;
    held: typeof held;
    savedFile: typeof savedFile;
    imports: typeof imports;
    settings: typeof settings;
    tools: LibraryTools;
    refresh: () => Promise<void>;
  } = {
    tools,
    cloud,
    imports,
    queued: (id) => mirror.pending(id, network.self()?.person ?? '').map((d) => d.body.id),
    refused,
    saved,
    held,
    savedFile,
    settings,
    folders: {
      preview: previewFolder,
      resolve: folders.resolve,
      compare: folders.compare,
      connect: folders.connect,
      disconnect: folders.disconnect,
      locate: folders.locate,
      status: folders.status,
    },
    refresh,
    handle: () => null,
    connectionClosed() {},
    async start() {
      if (closed) return;
      settings?.recover();
      stop = network.onEvent((event) => {
        if (concerns(event)) void refresh();
      });
      void refresh();
    },
    close,
  };
  return module;
}
