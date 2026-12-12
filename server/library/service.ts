import * as fs from 'node:fs';
import * as path from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { DirWatch, watchDir } from '../../electron/watch-dir';
import {
  type AssignResult,
  type BrowseArgs,
  type BrowseResult,
  INDEX_FALLBACK,
  LIBRARY_LIMITS,
  type LibraryCaller,
  type LibraryCollection,
  type LibraryEntry,
  type LibraryErrorCode,
  type LibraryOutcome,
  type LibraryServer,
  type LibrarySource,
  type LibraryWireOp,
  type PreviewEntry,
  type ReadArgs,
  type ReadResult,
  type RefusalReason,
  type SessionRef,
  type SourceCheck,
  type SourceStatus,
} from '../../src/contracts/library';
import { ceilingFor, collectionsFor } from '../../src/library/access';
import { openConfined, readPrefix, resolveInSource } from '../../src/library/confine';
import { formatLibraryPath, parseLibraryPath, validRelative } from '../../src/library/library-path';
import { neverServedReason } from '../../src/library/never-served';
import { searchIndexes } from '../../src/library/search';
import {
  createSourceIndex,
  entryFor,
  type IndexedEntry,
  type SourceIndex,
  sourceAccess,
} from '../../src/library/source-index';
import { isInsideRoot, realPathLeaf } from '../../src/path-guard';
import { LibraryConfigStore } from './config-store';

export type LibraryActivityRow = {
  principal: string;
  op: LibraryWireOp;
  target: string | null;
  outcome: 'answered' | LibraryErrorCode;
  reason?: RefusalReason;
};

interface IndexJob {
  source: LibrarySource;
  index?: SourceIndex;
  watch?: DirWatch;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  dirty: boolean;
}

const indexing = { state: 'indexing', files: 0, capped: false } satisfies SourceStatus;
const epoch = new Date(0).toISOString();
const NOT_FOUND = Object.freeze({
  ok: false as const,
  error: Object.freeze({ code: 'not_found' as const, message: 'Library entry not found.' }),
});
const success = <T>(value: T): LibraryOutcome<T> => ({ ok: true, value });
const failure = (code: LibraryErrorCode, message: string): LibraryOutcome<never> => ({
  ok: false,
  error: { code, message },
});
const rateLimited = () => failure('rate_limited', 'Library calls are limited to 60 per minute.');
const keyFor = ({ machine, sessionId }: SessionRef) => JSON.stringify([machine, sessionId]);
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const synthetic = (name: string, path: string): LibraryEntry => ({
  name,
  path,
  kind: 'folder',
  bytes: 0,
  modified: epoch,
});

function displayEntry(collection: string, source: LibrarySource, item: IndexedEntry): LibraryEntry {
  const { rel, ...entry } = item;
  return { ...entry, path: formatLibraryPath(collection, source.name, rel) };
}

function location(
  collections: LibraryCollection[],
  parsed: NonNullable<ReturnType<typeof parseLibraryPath>>,
) {
  const [name, sourceName, rel = ''] = parsed;
  const collection = collections.find((item) => sameName(item.name, name));
  const source = sourceName && collection?.sources.find((item) => sameName(item.name, sourceName));
  return { collection, source, rel };
}

export function createLibraryServer(deps: {
  userData: string;
  now: () => number;
  record: (row: LibraryActivityRow) => void;
  watchDir: typeof watchDir;
  home: string;
}): LibraryServer {
  const store = new LibraryConfigStore(deps.userData);
  const assignments = new Map<string, Map<string, string[]>>();
  const calls = new Map<string, number[]>();
  const jobs = new Map<string, IndexJob>();
  const listeners = new Set<() => void>();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const collectionsOf = (caller: SessionRef) => collectionsFor(store.config, assignments, caller);
  const collectionReason = (name: string): RefusalReason =>
    store.config.collections.some((collection) => sameName(collection.name, name))
      ? 'not_in_collections'
      : 'absent';
  const active = (job: IndexJob) => !signal.aborted && jobs.get(job.source.id) === job;
  const home = realPathLeaf(deps.home);
  const { privateRoot } = store;

  function budget(caller: LibraryCaller): boolean {
    const now = deps.now();
    const key = keyFor(caller);
    const recent = (calls.get(key) ?? []).filter((time) => now - time < 60_000);
    if (recent.length >= LIBRARY_LIMITS.perSessionPerMinute) return false;
    recent.push(now);
    calls.set(key, recent);
    return true;
  }

  function answer<T>(
    caller: LibraryCaller | null,
    op: LibraryWireOp,
    target: string | null,
    outcome: LibraryOutcome<T>,
    reason?: RefusalReason,
  ) {
    if (caller && caller.machine !== 'local')
      deps.record({
        principal: `${caller.handle}@${caller.machine}`,
        op,
        target,
        outcome: outcome.ok ? 'answered' : outcome.error.code,
        ...(reason && { reason }),
      });
    return outcome;
  }

  function queue(job: IndexJob, delay = 200) {
    if (!active(job) || job.timer) return;
    job.timer = setTimeout(() => {
      job.timer = undefined;
      if (job.running) job.dirty = true;
      else void rebuild(job);
    }, delay);
    job.timer.unref?.();
  }

  function arm(job: IndexJob) {
    if (job.watch || !active(job)) return;
    const source = job.source;
    const folder = source.kind === 'folder';
    const dir = folder ? source.path : path.dirname(source.path);
    if (isInsideRoot(dir, privateRoot) || !resolveInSource(dir, '').ok) return;
    try {
      job.watch = deps.watchDir(
        dir,
        {
          recursive: folder,
          ignore: (rel) =>
            isInsideRoot(path.join(dir, rel), privateRoot) ||
            (neverServedReason(path.join(dir, rel), dir) === 'never_served' &&
              !['.claude', '.codex'].includes(path.basename(rel).toLowerCase())),
        },
        (_event, file) => {
          if (
            folder ||
            file === null ||
            file === path.basename(source.path) ||
            file === '.gitignore'
          ) {
            job.dirty = true;
            queue(job);
          }
        },
        () => {
          job.watch = undefined;
          queue(job);
        },
      );
    } catch (error) {
      if (fs.existsSync(dir))
        console.warn('Could not watch a Library source.', (error as NodeJS.ErrnoException).code);
    }
  }

  async function rebuild(job: IndexJob) {
    job.running = true;
    job.dirty = false;
    arm(job);
    try {
      const index = await createSourceIndex(job.source, privateRoot, signal);
      if (active(job)) job.index = index;
    } catch {
      if (active(job))
        job.index = { entries: new Map(), status: { state: 'missing', files: 0, capped: false } };
    } finally {
      job.running = false;
      if (active(job)) {
        if (job.dirty) queue(job);
        else if (!job.watch || job.index?.status.state === 'missing') queue(job, 2000);
        notify();
      }
    }
  }

  function closeJob(job: IndexJob) {
    if (job.timer) clearTimeout(job.timer);
    job.watch?.close();
  }

  function watchSources() {
    const sources = store.config.collections.flatMap(({ sources }) => sources);
    const incoming = new Map(sources.map((source) => [source.id, source]));
    for (const [id, job] of jobs) {
      if (JSON.stringify(incoming.get(id)) === JSON.stringify(job.source)) continue;
      jobs.delete(id);
      closeJob(job);
    }
    for (const source of sources) {
      if (jobs.has(source.id)) continue;
      const job: IndexJob = { source, running: false, dirty: false };
      jobs.set(source.id, job);
      void rebuild(job);
    }
  }

  function status(job: IndexJob): SourceStatus {
    return job.index?.status ?? indexing;
  }

  function currentIndex(source: LibrarySource): SourceIndex | undefined {
    const job = jobs.get(source.id);
    if (!job?.index) return undefined;
    if (!job.dirty && !job.running) return job.index;
    return { entries: job.index.entries, status: { ...job.index.status, state: 'indexing' } };
  }

  async function browseEntries(collection: LibraryCollection, source: LibrarySource, rel: string) {
    const index = currentIndex(source);
    const access = sourceAccess(source, privateRoot, signal);
    const direct = await access.check(rel);
    const checked =
      direct.ok || direct.reason !== 'never_served' ? direct : await access.heading(rel);
    if (!checked.ok) return checked;
    if (!checked.stat.isDirectory()) {
      const item = index?.entries.get(rel) ?? entryFor(rel, checked.stat, source.name);
      return { ok: true as const, entries: [displayEntry(collection.name, source, item)] };
    }
    const candidates = [...(index?.entries.values() ?? [])].filter(
      (entry) => entry.rel && path.posix.dirname(entry.rel) === (rel || '.'),
    );
    const eligible = await access.checkMany(candidates.map((entry) => entry.rel));
    const entries = await Promise.all(
      candidates.map(async (entry, i) => {
        const current = eligible[i];
        if (!current.ok) {
          return current.reason === 'never_served' &&
            entry.kind === 'folder' &&
            entry.modified === epoch &&
            (await access.heading(entry.rel)).ok
            ? [displayEntry(collection.name, source, entry)]
            : [];
        }
        if (entry.kind === 'skill' && !(await access.check(`${entry.rel}/SKILL.md`)).ok) {
          return [
            displayEntry(collection.name, source, entryFor(entry.rel, current.stat, source.name)),
          ];
        }
        return [displayEntry(collection.name, source, entry)];
      }),
    );
    return { ok: true as const, entries: entries.flat() };
  }

  async function browse(
    caller: LibraryCaller,
    args: BrowseArgs,
  ): Promise<LibraryOutcome<BrowseResult>> {
    const parsed = args.path === undefined ? undefined : parseLibraryPath(args.path);
    const target = parsed ? formatLibraryPath(...parsed) : null;
    const finish = (outcome: LibraryOutcome<BrowseResult>, reason?: RefusalReason) =>
      answer(caller, 'browse', target, outcome, reason);
    if (!budget(caller)) return finish(rateLimited());
    if (parsed === null) return finish(NOT_FOUND, 'traversal');
    if (args.collection && !validRelative(args.collection)) return finish(NOT_FOUND, 'traversal');
    const shared = collectionsOf(caller);
    const scoped = args.collection
      ? shared.filter(({ name }) => sameName(name, args.collection ?? ''))
      : shared;
    if (args.collection && !scoped.length)
      return finish(NOT_FOUND, collectionReason(args.collection));
    if (!scoped.length && !parsed)
      return finish(
        success({ entries: [], message: 'No collections are shared with this session.' }),
      );
    const cursor = args.cursor === undefined ? 0 : Number(args.cursor);
    if (
      !Number.isSafeInteger(cursor) ||
      cursor < 0 ||
      (args.cursor !== undefined && String(cursor) !== args.cursor)
    ) {
      return finish(failure('invalid_args', 'Invalid browse cursor.'));
    }
    const query = parsed ?? (args.collection ? ([args.collection] as const) : undefined);
    let entries: LibraryEntry[];
    if (!query) entries = scoped.map(({ name }) => synthetic(name, formatLibraryPath(name)));
    else {
      const { collection, source, rel } = location(scoped, [...query]);
      if (!collection) return finish(NOT_FOUND, collectionReason(query[0]));
      if (query[1] && !source) return finish(NOT_FOUND, 'absent');
      if (source) {
        const found = await browseEntries(collection, source, rel);
        if (!found.ok) return finish(NOT_FOUND, found.reason);
        entries = found.entries;
      } else {
        const items = await Promise.all(
          collection.sources.map(async (candidate) => {
            const cached = currentIndex(candidate)?.entries.get('');
            const access = sourceAccess(candidate, privateRoot, signal);
            const rels = cached?.kind === 'skill' ? ['', 'SKILL.md'] : [''];
            const [root, skill] = await access.checkMany(rels);
            if (!root.ok) return [];
            const entry =
              cached && (cached.kind !== 'skill' || skill?.ok)
                ? cached
                : entryFor('', root.stat, candidate.name);
            return [displayEntry(collection.name, candidate, entry)];
          }),
        );
        entries = items.flat();
      }
    }
    entries.sort((a, b) => a.path.localeCompare(b.path, 'en'));
    const next = cursor + LIBRARY_LIMITS.browsePage;
    return finish(
      success({
        entries: entries.slice(cursor, next),
        ...(next < entries.length && { nextCursor: String(next) }),
      }),
    );
  }

  async function read(caller: LibraryCaller, args: ReadArgs): Promise<LibraryOutcome<ReadResult>> {
    const parsed = parseLibraryPath(args.path);
    const target = parsed ? formatLibraryPath(...parsed) : null;
    const finish = (outcome: LibraryOutcome<ReadResult>, reason?: RefusalReason) =>
      answer(caller, 'read', target, outcome, reason);
    if (!budget(caller)) return finish(rateLimited());
    if (!parsed) return finish(NOT_FOUND, 'traversal');
    const { collection, source, rel } = location(collectionsOf(caller), parsed);
    if (!collection || !source)
      return finish(NOT_FOUND, collection ? 'absent' : collectionReason(parsed[0]));
    const checked = await sourceAccess(source, privateRoot, signal).check(rel);
    if (!checked.ok) return finish(NOT_FOUND, checked.reason);
    const opened = openConfined(checked);
    if (!opened.ok) return finish(NOT_FOUND, opened.reason);
    try {
      return finish(
        await readPage(
          opened.fd,
          opened.stat.size,
          formatLibraryPath(collection.name, source.name, rel),
          args,
        ),
      );
    } catch {
      return finish(NOT_FOUND, 'absent');
    } finally {
      fs.closeSync(opened.fd);
    }
  }

  function assign(
    lead: LibraryCaller | null,
    child: SessionRef,
    names: string[],
  ): LibraryOutcome<AssignResult> {
    const finish = (outcome: LibraryOutcome<AssignResult>, reason?: RefusalReason) =>
      answer(lead, 'assign', null, outcome, reason);
    if (lead && !budget(lead)) return finish(rateLimited());
    if (lead && lead.machine !== 'local' && child.machine !== lead.machine)
      return finish(NOT_FOUND, 'not_in_collections');
    const allowed = lead ? new Set(collectionsOf(lead).map(({ id }) => id)) : undefined;
    const assigned = new Map<string, string>();
    for (const name of names) {
      const collection = store.config.collections.find((item) => sameName(item.name, name));
      if (!collection) return finish(NOT_FOUND, 'absent');
      if (allowed && !allowed.has(collection.id)) {
        return finish(
          failure(
            'not_permitted',
            `Ask the owner to give this session ${collection.name} in Settings › Library or New session.`,
          ),
          'not_in_collections',
        );
      }
      assigned.set(collection.id, collection.name);
    }
    const machine = assignments.get(child.machine) ?? new Map<string, string[]>();
    machine.set(child.sessionId, [...assigned.keys()]);
    assignments.set(child.machine, machine);
    notify();
    return finish(success({ collections: [...assigned.values()] }));
  }

  watchSources();

  return {
    browse,
    read,
    assign,
    async search(caller, args) {
      if (!budget(caller)) return answer(caller, 'search', null, rateLimited());
      const shared = collectionsOf(caller);
      const scoped = args.collection
        ? shared.filter(({ name }) => sameName(name, args.collection ?? ''))
        : shared;
      if (args.collection && !scoped.length)
        return answer(caller, 'search', null, NOT_FOUND, collectionReason(args.collection));
      const sources = scoped.flatMap(({ name, sources }) =>
        sources.map((source) => ({ name, source, index: currentIndex(source) })),
      );
      return answer(
        caller,
        'search',
        null,
        success(await searchIndexes(sources, args, deps.now, privateRoot, signal)),
      );
    },
    indexText(caller) {
      if (!budget(caller)) {
        answer(caller, 'index', null, rateLimited());
        return INDEX_FALLBACK;
      }
      const collections = collectionsOf(caller);
      answer(caller, 'index', null, success(null));
      if (!collections.length) return INDEX_FALLBACK;
      let text = `Library: you can read the collections ${collections.map(({ name }) => name).join(', ')}. Skills:`;
      text = truncate(text, LIBRARY_LIMITS.indexBytes);
      let count = 0;
      for (const collection of collections) {
        for (const source of collection.sources) {
          const index = currentIndex(source);
          if (index?.status.state !== 'ok') continue;
          for (const entry of index.entries.values()) {
            if (entry.kind !== 'skill') continue;
            const line =
              '\n' +
              entry.name.replace(/\s+/g, ' ') +
              ' — ' +
              (entry.description ?? '').replace(/\s+/g, ' ');
            if (Buffer.byteLength(text + line) > LIBRARY_LIMITS.indexBytes) return text;
            text += line;
            if (++count === LIBRARY_LIMITS.indexSkills) return text;
          }
        }
      }
      return text;
    },
    sessionGone(ref) {
      const machine = assignments.get(ref.machine);
      const removed = machine?.delete(ref.sessionId);
      if (!machine?.size) assignments.delete(ref.machine);
      calls.delete(keyFor(ref));
      if (removed) notify();
    },
    ui() {
      const config = store.config;
      const sources = Object.fromEntries([...jobs].map(([id, job]) => [id, status(job)]));
      const machines = [
        ...new Set(['local', ...Object.keys(config.machineDefaults), ...assignments.keys()]),
      ];
      const sessions = [...assignments.values()].flatMap((machine) => [...machine.values()]);
      const usage = Object.fromEntries(
        config.collections.map(({ id }) => [
          id,
          {
            machines: machines.filter(
              (key) =>
                Object.hasOwn(config.machineDefaults, key) &&
                config.machineDefaults[key].includes(id),
            ),
            sessions: sessions.filter((ids) => ids.includes(id)).length,
          },
        ]),
      );
      return structuredClone({
        config,
        sources,
        usage,
        ceilings: Object.fromEntries(
          machines.map((machine) => [machine, ceilingFor(config, assignments, machine, sources)]),
        ),
      });
    },
    save(next) {
      const saved = store.save(next);
      if (saved.ok) {
        const ids = new Set(store.config.collections.map(({ id }) => id));
        for (const machine of assignments.values()) {
          for (const [session, assigned] of machine)
            machine.set(
              session,
              assigned.filter((id) => ids.has(id)),
            );
        }
        watchSources();
        notify();
      }
      return saved;
    },
    async checkSource(absPath): Promise<SourceCheck> {
      const refused = { verdict: 'refused', message: 'This source is unreadable.' } as const;
      if (!path.isAbsolute(absPath)) return refused;
      const real = realPathLeaf(absPath);
      if (isInsideRoot(absPath, privateRoot) || isInsideRoot(real, privateRoot)) {
        return { verdict: 'refused', message: 'Conduit never shares its private data folder.' };
      }
      if (neverServedReason(absPath, real) || neverServedReason(real, real)) {
        return { verdict: 'refused', message: 'Conduit never shares credential folders.' };
      }
      const checked = resolveInSource(real, '');
      if (!checked.ok) return refused;
      const kind = checked.stat.isDirectory() ? 'folder' : 'file';
      const index = await createSourceIndex(
        { id: '', name: 'Source', path: real, kind, exclude: [] },
        privateRoot,
        signal,
      ).catch((error: unknown) => {
        if (signal.aborted) return undefined;
        throw error;
      });
      if (!index || index.status.state === 'missing') return refused;
      const files = index.status.files;
      const containsHome = kind === 'folder' && isInsideRoot(home, real);
      if (kind === 'folder' && (containsHome || path.parse(real).root === real)) {
        const count = index.status.capped ? `at least ${files}` : String(files);
        const folder =
          containsHome && isInsideRoot(real, home) ? 'your home folder' : 'this folder';
        return {
          verdict: 'warning',
          kind,
          files,
          message: `This shares everything under ${folder} except credentials and secrets. Agents will see ${count} files.`,
        };
      }
      return { verdict: 'ok', kind, files };
    },
    async preview(collectionId, sourceId, rel) {
      const source = store.config.collections
        .find(({ id }) => id === collectionId)
        ?.sources.find(({ id }) => id === sourceId);
      if (!source || (rel && !validRelative(rel))) return NOT_FOUND;
      return previewSource(source, rel, privateRoot, signal, currentIndex(source));
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      lifetime.abort();
      for (const job of jobs.values()) closeJob(job);
      jobs.clear();
      listeners.clear();
      calls.clear();
      assignments.clear();
    },
  };
}

function truncate(value: string, max: number): string {
  if (Buffer.byteLength(value) <= max) return value;
  const bytes = Buffer.from(value);
  let end = max;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString();
}

async function readPage(
  fd: number,
  size: number,
  path: string,
  args: ReadArgs,
): Promise<LibraryOutcome<ReadResult>> {
  const prefix = readPrefix(fd, LIBRARY_LIMITS.binarySniffBytes);
  if (prefix.includes(0)) return failure('binary', 'This Library file is binary.');
  const large = size > LIBRARY_LIMITS.readBytes;
  const tooLarge = () => failure('too_large', 'Use offset and limit to read a smaller page.');
  if (large && args.offset === undefined && args.limit === undefined) return tooLarge();
  const offset = args.offset ?? 0;
  const limit = args.limit ?? LIBRARY_LIMITS.readLines;
  const chunk = Buffer.alloc(64 * 1024);
  const lines: string[] = [];
  const current: Buffer[] = [];
  let position = 0;
  let totalLines = 0;
  let bytesInPage = 0;
  const deadline = performance.now() + LIBRARY_LIMITS.callMs;
  const insidePage = () => totalLines >= offset && totalLines - offset < limit;
  function accumulate(buffer: Buffer) {
    if (!insidePage()) return true;
    bytesInPage += buffer.length;
    if (bytesInPage > LIBRARY_LIMITS.readBytes) return false;
    current.push(Buffer.from(buffer));
    return true;
  }
  function finishLine() {
    if (insidePage()) lines.push(Buffer.concat(current).toString('utf8').replace(/\r$/, ''));
    current.length = 0;
    totalLines++;
  }
  while (position < size) {
    if (performance.now() >= deadline)
      return failure('timed_out', 'This Library read exceeded its time limit.');
    const read = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - position), position);
    if (!read) break;
    let start = 0;
    for (let i = 0; i < read; i++) {
      if (chunk[i] !== 10) continue;
      if (!accumulate(chunk.subarray(start, i))) return tooLarge();
      finishLine();
      if (insidePage() && lines.length) bytesInPage++;
      start = i + 1;
    }
    if (!accumulate(chunk.subarray(start, read))) return tooLarge();
    position += read;
    if (large) await yieldTurn();
  }
  finishLine();
  const nextOffset = offset + lines.length;
  return success({
    path,
    text: lines.join('\n'),
    totalLines,
    ...(nextOffset < totalLines && { nextOffset }),
  });
}

async function previewSource(
  source: LibrarySource,
  rel: string,
  privateRoot: string,
  signal: AbortSignal,
  index?: SourceIndex,
): Promise<LibraryOutcome<PreviewEntry[]>> {
  const access = sourceAccess(source, privateRoot, signal);
  const direct = await access.check(rel);
  const container =
    direct.ok || direct.reason !== 'never_served' ? direct : await access.heading(rel);
  if (!container.ok || (source.kind === 'file' && rel)) return NOT_FOUND;
  let candidates: { rel: string; abs: string; directory: boolean }[];
  try {
    candidates = container.stat.isDirectory()
      ? (await fs.promises.readdir(container.real, { withFileTypes: true })).map((entry) => ({
          rel: [rel, entry.name].filter(Boolean).join('/'),
          abs: path.join(container.abs, entry.name),
          directory: entry.isDirectory(),
        }))
      : [{ rel, abs: container.abs, directory: false }];
  } catch {
    return NOT_FOUND;
  }
  const eligible = candidates.filter((entry) => validRelative(entry.rel) || !entry.rel);
  const checked = await access.checkMany(eligible.map((entry) => entry.rel));
  const ignored = await access.checkIgnored(
    eligible.filter(({ abs, directory }) => !access.staticReason(abs, directory)),
  );
  const entries = await Promise.all(
    eligible.map(async ({ rel, abs, directory }, i): Promise<PreviewEntry> => {
      const item = checked[i];
      let excluded: PreviewEntry['excluded'] =
        access.staticReason(abs, directory) ??
        (ignored.has(abs) ? 'gitignored' : !item.ok ? 'never_served' : undefined);
      if (!item.ok) {
        if (directory && excluded === 'never_served' && (await access.heading(rel)).ok) {
          return { rel, kind: 'folder' };
        }
        return { rel, kind: directory ? 'folder' : 'doc', ...(excluded && { excluded }) };
      }
      const meta = entryFor(rel, item.stat, source.name);
      if (
        !excluded &&
        index?.entries.get(rel)?.kind === 'skill' &&
        (await access.check(rel ? `${rel}/SKILL.md` : 'SKILL.md')).ok
      ) {
        return { rel, kind: 'skill' };
      }
      const opened = excluded ? undefined : openConfined(item);
      if (opened?.ok) {
        try {
          if (readPrefix(opened.fd, LIBRARY_LIMITS.binarySniffBytes).includes(0))
            excluded = 'binary';
        } catch {
          excluded = 'never_served';
        } finally {
          fs.closeSync(opened.fd);
        }
      }
      return { rel, kind: meta.kind, ...(excluded && { excluded }) };
    }),
  );
  return success(entries.sort((a, b) => a.rel.localeCompare(b.rel, 'en')));
}
