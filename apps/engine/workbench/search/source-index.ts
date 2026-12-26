import fs from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { readFile } from '@conduit/workspace/file-service';
import { folderKey } from '@conduit/workspace/folder-key';
import type { IndexedFile } from '@conduit/workspace/path-resolve';
import type { WebviewToHost } from '@conduit/workspace/protocol';
import { type TsconfigDTO, toTsconfigDTO } from '@conduit/workspace/tsconfig-map';
import { importClosure } from '@conduit/workspace/workbench/import-graph';
import { staleIndexRoots } from '@conduit/workspace/workbench/index-resync';
import {
  type IndexMode,
  indexQueueSlot,
  planIndexPass,
  type RootIndexState,
  takeChunks,
  wantsFullIndex,
} from '@conduit/workspace/workbench/index-streams';
import {
  type CachedResolution,
  dropResolutionsForRoot,
  rememberResolution,
  resolveCacheKey,
  resolveModuleWithClosure,
  scopedFs,
  touchResolution,
} from '@conduit/workspace/workbench/module-resolver-fs';
import {
  type ProjectFileIndexFn,
  repoSetOf,
} from '@conduit/workspace/workbench/project-file-index';
import {
  INDEX_FILE_CAP,
  isOversizedForIndex,
  selectIndexCandidates,
} from '@conduit/workspace/workbench/source-index';
import { loadTsconfigChain } from '@conduit/workspace/workbench/tsconfig-discovery';
import type { WindowScope } from '../git/scope';
import { fileAccess, readableFiles } from './file-access';

export function createSourceIndex(
  projectFileIndexMeta: ProjectFileIndexFn,
  trackedReposUnder: (key: string) => readonly { key: string }[],
  allowed: (file: string, id?: string) => boolean,
  emit: WindowScope['emit'],
  d: WindowScope & {
    pause?: import('../inspection').Pause;
    note?: (what: string, counts: Record<string, number>) => void;
  },
) {
  const projectIndexState = new Map<string, RootIndexState>();
  const INDEX_CHUNK_SIZE = 200;
  const senderId = 0;
  const moduleResolveCache = new Map<string, CachedResolution>();

  /** In-flight index work per root: the run to chain behind, and the slots (indexQueueSlot)
   *  already waiting behind it. */
  const indexRuns = new Map<string, { tail: Promise<void>; queued: Set<string> }>();

  /**
   * Run at most ONE index per root at a time, with at most one top-up per slot (indexQueueSlot)
   * queued behind it.
   *
   * Overlapping runs share `projectIndexState`: a `fsChanged` top-up that starts while the full
   * index is still streaming reads a half-filled "already sent" set and re-streams everything the
   * full run has not reached yet. That is not theoretical — it turned the cap fixture's 5000-file
   * index into 8502 files across 52 chunks. Coalescing the queued top-up also means a burst of
   * watcher events costs one extra pass, not one per event.
   */
  function queueProjectIndex(
    root: string,
    seeds: string[],
    windowId: number | null,
    mode: IndexMode,
  ): Promise<void> {
    const run = indexRuns.get(root) ?? { tail: Promise.resolve(), queued: new Set<string>() };
    indexRuns.set(root, run);
    const slot = indexQueueSlot(projectIndexState.get(root), windowId, mode);
    if (slot !== null && run.queued.has(slot)) return run.tail;
    if (slot !== null) run.queued.add(slot);
    run.tail = run.tail.then(async () => {
      if (slot !== null) run.queued.delete(slot);
      try {
        await indexProjectSources(root, seeds, windowId, mode);
      } catch {
        d.note?.('project not indexed', {});
        if (allowed(root)) emit({ type: 'error', message: 'Could not index project.' });
      }
    });
    return run.tail;
  }

  /** Size in bytes, or 0 for anything that can't be stat'ed (a file deleted between the listing
   *  and now) — the read that follows will fail honestly rather than being pre-judged here. */
  async function fileSizeBytes(absPath: string): Promise<number> {
    try {
      return (await fs.stat(absPath)).size;
    } catch {
      return 0;
    }
  }

  /** Read `<root>/tsconfig.json` and its `extends` chain — now including the PACKAGE form that
   *  `@tsconfig/*` presets use, which the old relative-only walk dropped (spec row 22). Returns
   *  undefined when there's nothing readable. */
  function readProjectTsconfig(root: string): TsconfigDTO | undefined {
    const dir = root.replace(/\\/g, '/');
    const chain = loadTsconfigChain(`${dir}/tsconfig.json`, scopedFs(allowed));
    if (!chain) {
      return undefined;
    }
    // Options resolve against the OUTERMOST config's directory: that's where a `baseUrl` in
    // an inherited config is anchored for the project actually being indexed.
    return toTsconfigDTO(chain.options, dir);
  }
  async function indexProjectSources(
    root: string,
    seeds: string[],
    windowId: number | null,
    requested: IndexMode,
  ): Promise<void> {
    // A host-started re-sync for a root every window has since stopped indexing.
    if (!allowed(root)) return;
    if (windowId === null && !projectIndexState.has(root)) return;
    // A re-index means the tree was re-read; a resolution cached against the old one may name a
    // file that has since moved.
    dropResolutionsForRoot(moduleResolveCache, root);

    const meta = await projectFileIndexMeta(root, {
      fresh: !wantsFullIndex(projectIndexState.get(root), windowId, requested),
    });

    await d.pause?.('index');
    // Keep the same locale order and cap without sorting a whole repository in one turn.
    let withinCap: IndexedFile[] = [];
    let selected = 0;
    for (let i = 0; i < meta.files.length; i += 2048) {
      await setImmediate();
      if (!allowed(root)) return;
      const batch = selectIndexCandidates(meta.files.slice(i, i + 2048));
      selected += batch.length;
      withinCap = withinCap
        .concat(batch)
        .sort((a, b) => a.rel.localeCompare(b.rel))
        .slice(0, INDEX_FILE_CAP);
    }
    const capped = selected - withinCap.length;

    // Oversized files leave the SELECTION rather than being read and dropped later: counted in
    // `total` they would stall the progress counter short of its own target forever, and read
    // at all they cost 2 MB+ of I/O for content the worker must not have (a truncated file makes
    // it confidently deny every symbol past the cut). See spec contract 5, row 17.
    let skipped = 0;
    const hits: IndexedFile[] = [];
    const canRead = await fileAccess(d);
    const visible = await readableFiles(
      withinCap,
      (h) => h.abs,
      canRead,
      () => !allowed(root),
    );
    for (let i = 0; i < visible.length; i += 64) {
      const batch = visible.slice(i, i + 64);
      const sizes = await Promise.all(batch.map((h) => fileSizeBytes(h.abs)));
      for (const [j, h] of batch.entries()) {
        if (isOversizedForIndex(sizes[j])) skipped++;
        else hits.push(h);
      }
    }
    const hitPaths = hits.map((h) => h.abs);

    // Read once, reuse for the closure walk and every window's chunks.
    const cache = new Map<string, { content: string; language: string } | null>();
    const readCached = async (abs: string) => {
      if (!(await canRead(abs))) return null;
      const hit = cache.get(abs);
      if (hit !== undefined) return hit;
      const dto = await readFile(abs);
      const value =
        dto.binary || dto.error ? null : { content: dto.content, language: dto.language };
      cache.set(abs, value);
      return value;
    };

    const closure = wantsFullIndex(projectIndexState.get(root), windowId, requested)
      ? await importClosure(
          seeds.map((s) => s.replace(/\\/g, '/')),
          new Set(hitPaths),
          async (p) => {
            await d.pause?.('closure');
            const v = await readCached(p);
            return v?.content ?? null;
          },
        )
      : [];

    // Everything from here to the state write is synchronous, after the pass's last await: the
    // requester may have closed, or a prune dropped this root, during any read above, so neither
    // may be stored now (search-scope review r3 SF-A, r4 SF-A).
    if (!allowed(root)) return;
    const requester = windowId !== null && allowed(root) ? windowId : null;
    const prior = projectIndexState.get(root);
    if (requester === null && !prior) return;
    const state: RootIndexState = prior ?? { repoSet: meta.repoSet, streams: new Map() };
    const full = wantsFullIndex(state, requester, requested);
    // A prune during the reads can turn this pass full for a requester that held a stream; it
    // still streams everything, only without the seeds' imports first.
    const priority = full ? closure : [];

    const prioritySet = new Set(priority);
    const fullOrder = full ? [...priority, ...hitPaths.filter((p) => !prioritySet.has(p))] : [];

    const plans = planIndexPass(state, {
      requester,
      mode: requested,
      repoSet: meta.repoSet,
      selected: hitPaths,
      fullOrder,
    });
    projectIndexState.set(root, state);
    // A repo registered while the listing above was built found no state here to re-sync, so
    // this run catches it (search-scope review r2 SF1).
    if (meta.repoSet !== null && meta.repoSet !== repoSetOf(trackedReposUnder(folderKey(root))))
      void queueProjectIndex(root, [], null, 'resync');
    if (!plans.length) {
      return;
    }

    const tsconfig = full ? readProjectTsconfig(root) : undefined;
    for (const plan of plans) {
      const stream = state.streams.get(plan.windowId);
      if (!stream) continue;
      const total = plan.paths.length;
      for (const chunk of takeChunks(plan, stream, INDEX_CHUNK_SIZE)) {
        const files: { path: string; content: string; language: string }[] = [];
        for (const abs of chunk.paths) {
          const dto = await readCached(abs);
          if (dto) files.push({ path: abs, content: dto.content, language: dto.language });
        }
        if (
          (
            await readableFiles(
              files,
              (f) => f.path,
              canRead,
              () => !allowed(root),
            )
          ).length !== files.length ||
          !allowed(root)
        )
          return;
        emit({
          type: 'projectFiles',
          root,
          files,
          seq: chunk.seq,
          total,
          done: chunk.done,
          skipped,
          capped,
          ...(plan.full ? {} : { supplemental: true as const }),
          ...(chunk.removed.length ? { removed: chunk.removed } : {}),
          ...(chunk.tsconfig && tsconfig ? { tsconfig } : {}),
        });
      }
    }
  }

  async function resolve(
    m: Extract<WebviewToHost, { type: 'resolveModule' }>,
    root: string | undefined,
  ) {
    const fail = (reason: string) =>
      emit({ type: 'resolveModuleResult', requestId: m.requestId, ok: false, reason });
    const safe = (file: string) => allowed(file, m.sessionId);
    if (!root || !safe(root) || !safe(m.fromFile)) return fail('no session');
    const key = resolveCacheKey(root, m.fromFile, m.specifier);
    let value = touchResolution(moduleResolveCache, key);
    if (!value) {
      const from = Date.now();
      const result = await resolveModuleWithClosure(m.fromFile, m.specifier, root, safe);
      if (!safe(root)) return;
      value = result.ok ? result.value : { failed: result.reason };
      rememberResolution(moduleResolveCache, key, value);
      d.note?.('package read', {
        files: 'failed' in value ? 0 : value.files.length,
        ms: Date.now() - from,
      });
    }
    if ('failed' in value) return fail(value.failed);
    if (!safe(value.entry) || value.files.some((f) => !safe(f.path))) return fail('unreadable');
    const stream = projectIndexState.get(root)?.streams.get(senderId);
    if (stream)
      for (const f of value.files) {
        stream.sent.add(f.path);
        stream.resolved.add(f.path);
      }
    emit({
      type: 'resolveModuleResult',
      requestId: m.requestId,
      ok: true,
      entry: value.entry,
      files: value.files,
    });
  }
  function sync() {
    for (const root of projectIndexState.keys())
      if (!allowed(root)) {
        projectIndexState.delete(root);
        dropResolutionsForRoot(moduleResolveCache, root);
      }
    for (const root of staleIndexRoots(projectIndexState, (r) =>
      repoSetOf(trackedReposUnder(folderKey(r))),
    ))
      void queueProjectIndex(root, [], null, 'resync');
  }
  return {
    roots: () => [...projectIndexState.keys()],
    resolve,
    sync,
    drop: (root: string) => dropResolutionsForRoot(moduleResolveCache, root),
    index: (root: string, seeds: string[], incremental?: boolean) =>
      queueProjectIndex(root, seeds, senderId, incremental ? 'incremental' : 'full'),
    close() {
      projectIndexState.clear();
      moduleResolveCache.clear();
      indexRuns.clear();
    },
  };
}
