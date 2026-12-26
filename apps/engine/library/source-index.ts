import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  type EntryKind,
  LIBRARY_LIMITS,
  type LibraryEntry,
  type LibrarySource,
  type RefusalReason,
  type SourceStatus,
} from '@conduit/workspace/contracts/library';
import { walkFilesAsync } from '@conduit/workspace/file-search';
import { isInsideRoot } from '@conduit/workspace/path-guard';
import { openConfined, readPrefix, resolveInSource } from './confine';
import { createSourcePolicy } from './never-served';
import { readSkillMeta } from './skill-meta';

type Checked = Extract<ReturnType<typeof resolveInSource>, { ok: true }>;

export interface IndexedEntry extends Omit<LibraryEntry, 'path'> {
  rel: string;
}
export interface SourceIndex {
  entries: Map<string, IndexedEntry>;
  status: SourceStatus;
}

const isInstructions = (name: string) => /^(claude|agents)\.md$/i.test(name);

export function entryFor(rel: string, stat: fs.Stats, fallbackName: string): IndexedEntry {
  const name = rel ? path.posix.basename(rel) : fallbackName;
  const kind: EntryKind = stat.isDirectory()
    ? 'folder'
    : isInstructions(name)
      ? 'instructions'
      : 'doc';
  return {
    rel,
    name,
    kind,
    bytes: stat.isDirectory() ? 0 : stat.size,
    modified: stat.mtime.toISOString(),
  };
}

const agentContainer = (abs: string) =>
  ['.claude', '.codex'].includes(path.basename(abs).toLowerCase());

export function sourceAccess(source: LibrarySource, privateRoot?: string, signal?: AbortSignal) {
  const file = source.kind === 'file';
  const policy = createSourcePolicy(source.path, source.exclude, file, signal);
  const staticReason = (abs: string, directory: boolean) =>
    privateRoot && isInsideRoot(abs, privateRoot)
      ? 'never_served'
      : policy.staticReason(abs, directory);
  let git: ReturnType<typeof policy.git> | undefined;
  const checkIgnored = async (candidates: Parameters<typeof policy.ignored>[0]) => {
    if (!candidates.length) return new Set<string>();
    if (signal?.aborted) return new Set(candidates.map(({ abs }) => abs));
    git ??= policy.git();
    return policy.ignored(candidates, await git);
  };

  type Result = Checked | { ok: false; reason: RefusalReason };

  function checkPath(rel: string): Result {
    const checked = resolveInSource(source.path, rel);
    if (!checked.ok) return checked;
    const directory = checked.stat.isDirectory();
    if ((!rel && directory === file) || (file && rel)) return { ok: false, reason: 'absent' };
    for (const abs of [checked.abs, checked.real]) {
      const reason = staticReason(abs, directory);
      if (reason) return { ok: false, reason: reason === 'excluded' ? 'excluded' : 'never_served' };
    }
    return checked;
  }

  async function checkMany(rels: string[]): Promise<Result[]> {
    if (signal?.aborted) return rels.map(() => ({ ok: false, reason: 'absent' }));
    const checked = rels.map(checkPath);
    const candidates = new Map<string, boolean>();
    for (const item of checked) {
      if (!item.ok) continue;
      for (const abs of [item.abs, item.real]) {
        if (file || abs !== source.path) candidates.set(abs, item.stat.isDirectory());
      }
    }
    const blocked = await checkIgnored(
      [...candidates].map(([abs, directory]) => ({ abs, directory })),
    );
    if (signal?.aborted) return rels.map(() => ({ ok: false, reason: 'absent' }));
    return checked.map((item) =>
      item.ok && (blocked.has(item.abs) || blocked.has(item.real))
        ? { ok: false, reason: 'never_served' }
        : item,
    );
  }

  const check = async (rel: string) => (await checkMany([rel]))[0];

  async function heading(rel: string): Promise<Result> {
    if (!rel || !agentContainer(rel)) return { ok: false, reason: 'never_served' };
    const checked = resolveInSource(source.path, rel, true);
    if (!checked.ok) return checked;
    const carveOuts = await checkMany(
      ['skills', 'CLAUDE.md', 'AGENTS.md'].map((name) => `${rel}/${name}`),
    );
    return carveOuts.some(
      (item, i) => item.ok && (i === 0 ? item.stat.isDirectory() : item.stat.isFile()),
    )
      ? checked
      : { ok: false, reason: 'never_served' };
  }

  async function children(dir: string, entries: fs.Dirent[], traverseAgentContainers = false) {
    const absOf = (entry: fs.Dirent) => path.join(dir, entry.name);
    const eligible = entries.filter((entry) => {
      if (!entry.isDirectory() && !entry.isFile()) return false;
      const abs = absOf(entry);
      const reason = staticReason(abs, entry.isDirectory());
      if (!reason) return true;
      return (
        traverseAgentContainers &&
        entry.isDirectory() &&
        agentContainer(abs) &&
        ['skills', 'CLAUDE.md', 'AGENTS.md'].some(
          (name) => !staticReason(path.join(abs, name), name === 'skills'),
        )
      );
    });
    const blocked = await checkIgnored(
      eligible.map((entry) => ({ abs: absOf(entry), directory: entry.isDirectory() })),
    );
    return eligible.filter((entry) => !blocked.has(absOf(entry)));
  }

  return { check, checkMany, checkIgnored, heading, children, staticReason };
}

export async function createSourceIndex(
  source: LibrarySource,
  privateRoot?: string,
  signal?: AbortSignal,
): Promise<SourceIndex> {
  const missing: SourceIndex = {
    entries: new Map(),
    status: { state: 'missing', capped: false, files: 0 },
  };
  const entries = new Map<string, IndexedEntry>();
  const access = sourceAccess(source, privateRoot, signal);
  const root = await access.check('');
  if (!root.ok) return missing;
  try {
    fs.accessSync(root.real, fs.constants.R_OK);
  } catch {
    return missing;
  }
  const base = entryFor(
    '',
    root.stat,
    source.kind === 'file' ? path.basename(source.path) : source.name,
  );
  entries.set('', base);
  if (source.kind === 'file') {
    return { entries, status: { state: 'ok', files: 1, capped: false } };
  }

  const relative = (abs: string) => path.relative(source.path, abs).split(path.sep).join('/');
  const dirs: string[] = [];
  const hits = await walkFilesAsync(source.path, LIBRARY_LIMITS.indexPerSource + 1, undefined, {
    ignore: new Set(),
    signal,
    filter: async (dir, found) => {
      const rel = relative(dir);
      const checked = resolveInSource(source.path, rel);
      if (
        !checked.ok &&
        !(
          checked.reason === 'never_served' &&
          agentContainer(dir) &&
          resolveInSource(source.path, rel, true).ok
        )
      )
        return [];
      if (checked.ok) dirs.push(dir);
      return access.children(dir, found, true);
    },
  });
  const fileRels = hits.slice(0, LIBRARY_LIMITS.indexPerSource).map(({ rel }) => rel);
  const rels = [...dirs.map(relative).filter(Boolean), ...fileRels];
  const validated = await access.checkMany(rels);
  if (signal?.aborted) return missing;
  let files = 0;
  for (let i = 0; i < rels.length; i++) {
    const rel = rels[i];
    const checked = validated[i];
    if (!checked.ok) continue;
    if (checked.stat.isDirectory()) {
      entries.set(rel, entryFor(rel, checked.stat, ''));
      continue;
    }
    entries.set(rel, entryFor(rel, checked.stat, ''));
    files++;
    const parent = path.posix.dirname(rel);
    if (path.posix.basename(rel) !== 'SKILL.md') continue;
    const folder = entries.get(parent === '.' ? '' : parent);
    const opened = openConfined(checked);
    if (!folder || !opened.ok) {
      if (opened.ok) fs.closeSync(opened.fd);
      continue;
    }
    try {
      const prefix = readPrefix(opened.fd, 32 * 1024);
      folder.kind = 'skill';
      if (!prefix.subarray(0, LIBRARY_LIMITS.binarySniffBytes).includes(0)) {
        Object.assign(folder, readSkillMeta(prefix.toString('utf8')));
      }
    } finally {
      fs.closeSync(opened.fd);
    }
  }
  // These headings expose only the name of a container with a readable carve-out.
  for (const rel of entries.keys()) {
    let parent = path.posix.dirname(rel);
    while (parent !== '.' && !entries.has(parent)) {
      entries.set(parent, {
        rel: parent,
        kind: 'folder',
        name: path.posix.basename(parent),
        bytes: 0,
        modified: new Date(0).toISOString(),
      });
      parent = path.posix.dirname(parent);
    }
  }
  if (!resolveInSource(source.path, '').ok) return missing;
  return {
    entries,
    status: { state: 'ok', files, capped: hits.length > LIBRARY_LIMITS.indexPerSource },
  };
}
