import * as fs from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { TomlError } from 'smol-toml';
import { z } from 'zod';
import { errorCodeOf } from '../conduit-mcp/install/config-file-io';
import { type Choice, changedRisk, resolveText, sensitive as risky } from './apply/plan';
import { editSettings, ManagedConflict, type Setting, sameValue } from './harness-settings';

const harnesses = ['claude', 'codex'] as const;
type Harness = (typeof harnesses)[number];
const name = z
  .string()
  .min(1)
  .max(128)
  .refine((key) => !['__proto__', 'constructor', 'prototype'].includes(key) && !key.includes('\0'));
const path = z.array(name).min(1).max(16);
const localPath = z
  .string()
  .min(1)
  .max(512)
  .refine((value) =>
    value
      .split('/')
      .every(
        (part) =>
          part !== '' &&
          !Array.from(part).some((character) => character.charCodeAt(0) < 32) &&
          !/^[.]{1,2}$|[<>:"\\|?*]|[. ]$|^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(
            part,
          ),
      ),
  );
const operation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('key'), path, value: z.json() }),
  z.strictObject({ kind: z.literal('list'), path, value: z.json() }),
  z.strictObject({ kind: z.literal('hook'), event: name, value: z.record(name, z.json()) }),
  z.strictObject({ kind: z.literal('registration'), name, value: z.record(name, z.json()) }),
  z.strictObject({ kind: z.literal('block'), text: z.string() }),
  z.strictObject({ kind: z.literal('file'), path: localPath, source: localPath }),
]);
const manifestSchema = z.strictObject({
  claude: z.array(operation).max(1024).default([]),
  codex: z.array(operation).max(1024).default([]),
});

export function settingsSources(text?: string) {
  const manifest = manifestSchema.parse(JSON.parse(text ?? '{}'));
  return harnesses.flatMap((h) =>
    manifest[h].flatMap((op) => (op.kind === 'file' ? [op.source] : [])),
  );
}
const harnessSchema = z.enum(harnesses);
const owned = z.discriminatedUnion('format', [
  z.object({ format: z.enum(['json', 'toml']), path, value: z.json(), list: z.boolean() }),
  z.object({ format: z.enum(['block', 'file']), text: z.string() }),
]);
const ownership = z.array(
  z.object({
    harness: harnessSchema,
    file: z.string(),
    path: localPath,
    owned: z.array(owned).min(1),
  }),
);
const snapshot = z.object({ text: z.string(), mode: z.number() }).nullable();
const consent = z.object({
  person: z.string(),
  version: z.int().nonnegative(),
  ignored: z.array(z.string()),
});
const pending = z.object({
  consent: consent.optional(),
  revision: z.string(),
  next: z.number().int().nonnegative(),
  targets: ownership,
  writes: z.array(
    z.object({
      harness: harnessSchema,
      file: z.string(),
      path: localPath,
      before: snapshot,
      after: z.string().nullable(),
    }),
  ),
});
const record = z.object({
  removing: z.string().optional(),
  consent: consent.optional(),
  profileKey: z.string().optional(),
  applied: z.string().nullable(),
  targets: ownership,
  pending: pending.optional(),
});

export type Journal = z.infer<typeof pending>;
export type Owned = z.infer<typeof owned>;
type Ownership = z.infer<typeof ownership>;
type Target = Omit<Ownership[number], 'owned'>;
type Snapshot = z.infer<typeof snapshot>;
type RecordState = z.infer<typeof record>;

export type MaterializerIo = Pick<
  typeof fs,
  | 'lstatSync'
  | 'readFileSync'
  | 'mkdirSync'
  | 'unlinkSync'
  | 'openSync'
  | 'closeSync'
  | 'fsyncSync'
  | 'writeFileSync'
  | 'renameSync'
  | 'fchmodSync'
>;

export type MaterializerProfile = {
  root: string;
  settings?: string;
  registrations?: string;
  defaultClaudeHome?: boolean;
  instructions?: string;
  hooks?: string;
};

export type MaterializerOptions = {
  stateDir: string;
  profiles: Partial<Record<Harness, MaterializerProfile>>;
  io?: MaterializerIo;
};

const begin = '<!-- conduit:managed:start -->';
const end = '<!-- conduit:managed:end -->';
function applyBlock(raw: string | null, previous?: string, desired?: string): string | null {
  const text = raw ?? '',
    eol = text.includes('\r\n') ? '\r\n' : '\n';
  const render = (body: string) => [begin, body.replace(/\r?\n/g, eol), end].join(eol);
  const start = text.indexOf(begin);
  if (previous === undefined) {
    if (start !== -1 || text.includes(end)) throw new ManagedConflict();
    return desired === undefined ? raw : text + eol + render(desired) + eol;
  }
  const block = text.slice(start, text.indexOf(end) + end.length);
  const normalize = (s: string) => s.replaceAll('\r\n', '\n');
  if (
    start < 0 ||
    normalize(block) !== normalize(render(previous)) ||
    text.lastIndexOf(begin) !== start ||
    text.indexOf(end) !== text.lastIndexOf(end)
  )
    throw new ManagedConflict();
  const left = text.slice(0, start),
    right = text.slice(start + block.length);
  if (desired !== undefined) return left + render(desired) + right;
  return left.replace(/\r?\n$/, '') + right.replace(/^\r?\n/, '');
}

function itemKey(file: string, item: Owned) {
  return JSON.stringify([
    file,
    item.format,
    'path' in item ? item.path : [],
    'list' in item && item.list ? item.value : null,
  ]);
}
function targetText(raw: string | null, previous: Owned[], desired: Owned[]): string | null {
  const head = desired[0] ?? previous[0];
  switch (head.format) {
    case 'file': {
      const old = previous[0];
      const next = desired[0];
      if ((old?.format === 'file' ? old.text : null) !== raw) throw new ManagedConflict();
      return next?.format === 'file' ? next.text : null;
    }
    case 'block': {
      const old = previous[0];
      const next = desired[0];
      return applyBlock(
        raw,
        old?.format === 'block' ? old.text : undefined,
        next?.format === 'block' ? next.text : undefined,
      );
    }
    default: {
      const settings = (items: Owned[]): Setting[] =>
        items.map((item) => {
          if (item.format !== head.format) throw new ManagedConflict();
          return item as Setting;
        });
      return editSettings(head.format, raw, settings(previous), settings(desired));
    }
  }
}

function plainPath(io: MaterializerIo, file: string, leafDirectory = false): fs.Stats | null {
  const parent = dirname(file);
  if (parent !== file) plainPath(io, parent, true);
  let info: fs.Stats;
  try {
    info = io.lstatSync(file);
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') return null;
    throw error;
  }
  if (leafDirectory ? !info.isDirectory() : !info.isFile()) throw new ManagedConflict();
  return info;
}

function inspect(io: MaterializerIo, file: string): Snapshot {
  const info = plainPath(io, file);
  if (!info) return null;
  const bytes = io.readFileSync(file);
  const content = bytes.toString('utf8');
  if (!Buffer.from(content).equals(bytes)) throw new ManagedConflict();
  return { text: content, mode: info.mode & 0o777 };
}

function local(root: string, path: string): string {
  return join(root, ...localPath.parse(path).split('/'));
}

function contains(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function settingsOverlap(a: Owned, b: Owned): boolean {
  if (a.format !== b.format || !('path' in a) || !('path' in b)) return true;
  if (a.path.some((part, i) => i < b.path.length && part !== b.path[i])) return false;
  return !(a.list && b.list && a.path.length === b.path.length && !sameValue(a.value, b.value));
}

type ReadSource = (path: string) => string | undefined;
function compile(
  read: ReadSource,
  profiles: MaterializerOptions['profiles'],
  manifest: z.infer<typeof manifestSchema>,
  stateDir: string,
): Ownership {
  const targets = new Map<string, Ownership[number]>();
  for (const harness of harnesses) {
    const profile = profiles[harness];
    if (!profile) continue;
    const format = harness === 'claude' ? 'json' : 'toml';
    const settings = profile.settings ?? (harness === 'claude' ? 'settings.json' : 'config.toml');
    for (const item of manifest[harness]) {
      let path: string;
      let owned: Owned;
      switch (item.kind) {
        case 'file': {
          path = item.path;
          const source = read(item.source);
          // Losing access to a source removes just the contribution it supplied.
          if (source === undefined) continue;
          owned = { format: 'file', text: source };
          break;
        }
        case 'block':
          path = profile.instructions ?? (harness === 'claude' ? 'CLAUDE.md' : 'AGENTS.md');
          if (item.text.includes(begin) || item.text.includes(end)) throw new ManagedConflict();
          owned = { format: 'block', text: item.text };
          break;
        case 'registration':
          path = profile.registrations ?? (harness === 'claude' ? '.claude.json' : settings);
          owned = {
            format,
            path: [harness === 'claude' ? 'mcpServers' : 'mcp_servers', item.name],
            value: item.value,
            list: false,
          };
          break;
        case 'hook':
          path = profile.hooks ?? (harness === 'claude' ? settings : 'hooks.json');
          owned = { format: 'json', path: ['hooks', item.event], value: item.value, list: true };
          break;
        default:
          path = settings;
          owned = { format, path: item.path, value: item.value, list: item.kind === 'list' };
      }
      const file =
        item.kind === 'registration' && harness === 'claude' && profile.defaultClaudeHome
          ? join(dirname(profile.root), '.claude.json')
          : local(profile.root, path);
      if (contains(stateDir, file) || contains(file, stateDir)) throw new ManagedConflict();
      const key = file.toLowerCase();
      const target = targets.get(key);
      if (target) {
        if (
          target.file !== file ||
          target.harness !== harness ||
          target.owned.some((existing) => settingsOverlap(existing, owned))
        )
          throw new ManagedConflict();
        target.owned.push(owned);
      } else {
        targets.set(key, { harness, file, path, owned: [owned] });
      }
    }
  }
  return [...targets.values()];
}

function validateTarget(
  target: Target,
  profiles: MaterializerOptions['profiles'],
  stateDir: string,
): void {
  const profile = profiles[target.harness];
  if (
    !profile ||
    (local(profile.root, target.path) !== target.file &&
      !(
        target.harness === 'claude' &&
        profile.defaultClaudeHome &&
        target.path === '.claude.json' &&
        target.file === join(dirname(profile.root), '.claude.json')
      )) ||
    contains(stateDir, target.file) ||
    contains(target.file, stateDir)
  )
    throw new ManagedConflict();
}

function syncParent(io: MaterializerIo, file: string) {
  if (process.platform === 'win32') return;
  const fd = io.openSync(dirname(file), 'r');
  try {
    io.fsyncSync(fd);
  } finally {
    io.closeSync(fd);
  }
}

function writeGuarded(io: MaterializerIo, file: string, before: Snapshot, after: string | null) {
  const guard = () => {
    if (!sameValue(inspect(io, file), before)) throw new ManagedConflict();
  };
  guard();
  if (after === null) {
    io.unlinkSync(file);
    syncParent(io, file);
    return;
  }
  plainPath(io, dirname(file), true);
  const created = io.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (created) {
    for (let dir = dirname(file); contains(created, dir); dir = dirname(dir)) {
      syncParent(io, dir);
      if (dir === created) break;
    }
  }
  atomicWriteFileSync(
    file,
    after,
    {
      openSync: io.openSync,
      closeSync: io.closeSync,
      fsyncSync: io.fsyncSync,
      unlinkSync: io.unlinkSync,
      writeFileSync: io.writeFileSync,
      renameSync(from, to) {
        if (before) {
          const fd = io.openSync(from, 'r+');
          try {
            io.fchmodSync(fd, before.mode);
            io.fsyncSync(fd);
          } finally {
            io.closeSync(fd);
          }
        }
        guard();
        io.renameSync(from, to);
        syncParent(io, file);
      },
    },
    { mode: before?.mode ?? 0o600, syncData: true, retryLockedRename: true },
  );
}

function classify(error: unknown) {
  if (error instanceof ManagedConflict) return 'conflict';
  if (
    error instanceof SyntaxError ||
    error instanceof TomlError ||
    error instanceof z.ZodError ||
    ['EJSON', 'ETOML', 'EGUARD', 'EUNEDITABLE', 'ERR_TOML_IMPOSSIBLE_CONVERSION'].includes(
      errorCodeOf(error),
    )
  ) {
    return 'invalid';
  }
  return 'unavailable';
}

export class PlanFailure extends Error {
  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}
export function createMaterializer(options: MaterializerOptions) {
  const { io = fs } = options;
  const profiles = { ...options.profiles };
  for (const harness of harnesses) {
    const profile = profiles[harness];
    if (profile) profiles[harness] = { ...profile, root: resolve(profile.root) };
  }
  const profileKey = JSON.stringify(harnesses.map((h) => profiles[h] ?? null));
  const stateDir = resolve(options.stateDir);
  const stateFile = join(stateDir, 'materialization.json');
  function readState(): RecordState {
    const state = inspect(io, stateFile)?.text;
    if (state === undefined) return { applied: null, targets: [] };
    // A previous rename can be visible even if its directory flush failed.
    // Re-establish durability before trusting an applied marker or replaying intent.
    syncParent(io, stateFile);
    syncParent(io, stateDir);
    const saved = record.parse(JSON.parse(state));
    if (saved.profileKey === profileKey || saved.removing) return saved;
    if (saved.pending) throw new ManagedConflict();
    return { ...saved, applied: null, consent: undefined };
  }

  function save(state: RecordState) {
    writeGuarded(io, stateFile, inspect(io, stateFile), JSON.stringify({ ...state, profileKey }));
  }

  type Mark = (target: Target) => void;
  function prepare(
    input: { revision: string; read: ReadSource },
    state: RecordState,
    mark: Mark,
    choices: Choice[] = [],
  ) {
    const { read } = input;
    if (!/^[0-9a-f]{64}$/.test(input.revision) || state.pending) throw new ManagedConflict();
    let sensitive = false;
    const manifestPath = 'materialization.json';
    const manifest = manifestSchema.parse(JSON.parse(read(manifestPath) ?? '{}'));
    const ignored = new Set(state.consent?.ignored ?? []);
    const targets = compile(read, profiles, manifest, stateDir)
      .map((t) => ({ ...t, owned: t.owned.filter((i) => !ignored.has(itemKey(t.file, i))) }))
      .filter((t) => t.owned.length > 0 && !ignored.has(t.file));
    const skipped = state.targets.filter((target) => !profiles[target.harness]);
    const targetsByPath = new Map(targets.map((target) => [target.file, target]));
    const oldByPath = new Map(
      state.targets
        .filter((target) => profiles[target.harness])
        .map((target) => [target.file, target]),
    );
    const writes: NonNullable<RecordState['pending']>['writes'] = [];
    const allFiles = [...new Set([...oldByPath.keys(), ...targetsByPath.keys()])].sort();
    const foldedFiles = new Set(allFiles.map((file) => file.toLowerCase()));
    if (foldedFiles.size !== allFiles.length) throw new ManagedConflict();
    for (const file of foldedFiles) {
      for (
        let ancestor = dirname(file);
        ancestor !== dirname(ancestor);
        ancestor = dirname(ancestor)
      ) {
        if (foldedFiles.has(ancestor)) throw new ManagedConflict();
      }
    }
    for (const file of allFiles) {
      const old = oldByPath.get(file);
      const next = targetsByPath.get(file);
      const target = next ?? old;
      if (!target) throw new ManagedConflict();
      const { harness, path } = target;
      mark(target);
      const choice = choices.find((x) => x.harness === harness && x.path === path)?.choice;
      validateTarget(target, profiles, stateDir);
      if (
        old &&
        next &&
        (old.harness !== next.harness || old.owned[0].format !== next.owned[0].format)
      ) {
        throw new ManagedConflict();
      }
      const before = inspect(io, file);
      let prev = old?.owned ?? [],
        desired = next?.owned ?? [];
      if (choice === 'mine') {
        const raw = before?.text ?? null;
        const items = new Map([...desired, ...prev].map((i) => [itemKey(file, i), i]));
        for (const [id, item] of items) {
          const existing = prev.find((i) => itemKey(file, i) === id);
          try {
            targetText(raw, existing ? [existing] : [], [item]);
          } catch (error) {
            if (!(error instanceof ManagedConflict)) throw error;
            ignored.add(id);
          }
        }
        prev = prev.filter((i) => !ignored.has(itemKey(file, i)));
        desired = desired.filter((i) => !ignored.has(itemKey(file, i)));
        if (next) next.owned = desired;
        if (!prev.length && !desired.length) continue;
      }
      sensitive ||= changedRisk(prev, desired);
      let after: string | null;
      try {
        after = targetText(before?.text ?? null, prev, desired);
      } catch (error) {
        if (!(error instanceof ManagedConflict) || choice !== 'library') throw error;
        after = resolveText(before?.text ?? null, prev, desired, begin, end);
      }
      if (after !== (before?.text ?? null)) writes.push({ harness, file, path, before, after });
    }

    const journal: Journal = {
      revision: input.revision,
      targets: [...skipped, ...targets.filter((t) => t.owned.length && !ignored.has(t.file))],
      writes,
      next: 0,
    };
    return { journal, sensitive, ignored: [...ignored] };
  }
  function replay(state: RecordState, mark: Mark) {
    const journal = state.pending;
    if (!journal) throw new ManagedConflict();
    for (const target of journal.targets) {
      if (profiles[target.harness]) validateTarget(target, profiles, stateDir);
    }
    while (journal.next < journal.writes.length) {
      const write = journal.writes[journal.next];
      mark(write);
      validateTarget(write, profiles, stateDir);
      const current = inspect(io, write.file);
      // A recursive mkdir may also have completed only in the page cache.
      const root = profiles[write.harness]?.root;
      if (root)
        for (let dir = dirname(write.file); contains(root, dir); dir = dirname(dir)) {
          if (plainPath(io, dir, true)) syncParent(io, dir);
          if (dir === root) break;
        }
      if ((current?.text ?? null) !== write.after)
        writeGuarded(io, write.file, write.before, write.after);
      else syncParent(io, write.file);
      journal.next++;
      save(state);
    }
    for (const target of journal.targets) {
      if (!profiles[target.harness]) continue;
      mark(target);
      const raw = inspect(io, target.file)?.text ?? null;
      targetText(raw, target.owned, target.owned);
    }
    const complete = {
      consent: journal.consent,
      applied: journal.revision,
      targets: journal.targets,
    };
    save(complete);
  }
  function preview(
    input: { revision: string; read: ReadSource },
    person: string,
    version: number,
    choices: Choice[] = [],
  ) {
    const state = readState();
    if (state.removing) throw new ManagedConflict();
    if (state.consent && (state.consent.person !== person || state.consent.version > version))
      throw new ManagedConflict();
    let path = 'materialization.json';
    try {
      const plan = prepare(
        input,
        state,
        (target) => {
          path = target.path;
        },
        choices,
      );
      plan.journal.consent = { person, version, ignored: plan.ignored };
      return plan;
    } catch (error) {
      throw new PlanFailure(path, classify(error));
    }
  }
  function authorized(
    person: string,
    versions: { read: ReadSource; n: number; approvedBy: string }[],
  ) {
    const state = readState();
    if (state.consent?.person !== person) return false;
    let n = state.consent.version;
    const ignored = new Set(state.consent.ignored);
    const risk = (targets: Ownership) =>
      targets
        .flatMap((t) => {
          const items = risky(t.owned).filter((i) => !ignored.has(itemKey(t.file, i)));
          return items.length && !ignored.has(t.file) ? [{ file: t.file, items }] : [];
        })
        .sort((a, b) => a.file.localeCompare(b.file));
    let previous = risk(state.targets);
    for (const version of versions) {
      if (version.n !== ++n) return false;
      const manifest = manifestSchema.parse(
        JSON.parse(version.read('materialization.json') ?? '{}'),
      );
      const next = risk(compile(version.read, profiles, manifest, stateDir));
      if (!sameValue(previous, next) && version.approvedBy !== person) return false;
      previous = next;
    }
    return true;
  }
  function discard(person: string) {
    const state = readState(),
      journal = state.pending;
    if (!journal || journal.consent?.person !== person) throw new ManagedConflict();
    const applied = new Map(state.targets.map((t) => [t.file, t]));
    for (const [index, w] of journal.writes.entries()) {
      validateTarget(w, profiles, stateDir);
      if (index >= journal.next && (inspect(io, w.file)?.text ?? null) !== w.after) continue;
      const next = journal.targets.find((t) => t.file === w.file);
      if (next) applied.set(w.file, next);
      else applied.delete(w.file);
    }
    save({ targets: [...applied.values()], applied: null });
  }
  function remove(person: string) {
    if (readState().pending) discard(person);
    const state = readState();
    if (
      (state.consent && state.consent.person !== person) ||
      (state.removing && state.removing !== person)
    )
      throw new ManagedConflict();
    const original = state.profileKey ?? profileKey;
    const roots = JSON.parse(original) as (MaterializerProfile | null)[];
    const recorded = { claude: roots[0] ?? undefined, codex: roots[1] ?? undefined };
    const remaining: Ownership = [];
    let failure: PlanFailure | undefined;
    for (const target of state.targets) {
      try {
        validateTarget(target, recorded, stateDir);
        for (const item of target.owned) {
          const before = inspect(io, target.file);
          if (!before) continue;
          try {
            const after = targetText(before.text, [item], []);
            if (after !== before.text) writeGuarded(io, target.file, before, after);
          } catch (error) {
            if (error instanceof ManagedConflict) {
              // If it is still exactly ours, a write guard raced the editor. Try again on recovery.
              const text = inspect(io, target.file)?.text ?? null;
              try {
                targetText(text, [item], [item]);
              } catch (changed) {
                if (changed instanceof ManagedConflict) continue;
                throw changed;
              }
            }
            remaining.push({ ...target, owned: [item] });
            failure ??= new PlanFailure(target.path, classify(error));
          }
        }
      } catch (error) {
        remaining.push(target);
        failure ??= new PlanFailure(target.path, classify(error));
      }
    }
    const saved = inspect(io, stateFile);
    if (failure) {
      writeGuarded(
        io,
        stateFile,
        saved,
        JSON.stringify({
          profileKey: original,
          targets: remaining,
          applied: null,
          removing: person,
        }),
      );
      throw failure;
    }
    if (saved) writeGuarded(io, stateFile, saved, null);
  }
  function resume(state: RecordState) {
    let path = 'materialization.json';
    try {
      replay(state, (target) => {
        path = target.path;
      });
    } catch (error) {
      throw new PlanFailure(path, classify(error));
    }
  }
  function install(journal: Journal) {
    const state = readState();
    if (state.pending) throw new ManagedConflict();
    state.pending = journal;
    save(state);
    resume(state);
  }
  function recover(person: string) {
    const state = readState();
    if (state.removing === person) return remove(person);
    if (state.pending?.consent?.person === person) resume(state);
  }
  return {
    authorized,
    discard,
    remove,
    preview,
    install,
    recover,
    readState,
  };
}

export type AgentHomes = Record<Harness, string> & { homeDir: string };

function removeTemps(
  state: RecordState,
  profiles: MaterializerOptions['profiles'],
  stateDir: string,
) {
  const targets = [...state.targets, ...(state.pending?.targets ?? [])];
  const writes = state.pending?.writes ?? [];
  const seen = new Set<string>();
  for (const target of [...targets, ...writes]) {
    validateTarget(target, profiles, stateDir);
    const { file } = target;
    if (seen.has(file)) continue;
    seen.add(file);
    const parent = dirname(file);
    if (!plainPath(fs, parent, true)) continue;
    const prefix = `${basename(file)}.tmp-`;
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        !entry.name.startsWith(prefix) ||
        !/^\d+-\d+$/.test(entry.name.slice(prefix.length))
      )
        continue;
      const temp = join(parent, entry.name);
      let saved: Snapshot;
      try {
        saved = inspect(fs, temp);
      } catch {
        // Other writers may use the same naming convention for binary files.
        continue;
      }
      if (!saved) continue;
      const matches =
        writes.some(
          (w) =>
            w.file === file &&
            saved.text.length > 0 &&
            w.after?.startsWith(saved.text) &&
            !w.before?.text.startsWith(saved.text),
        ) ||
        targets.some((t) => {
          if (t.file !== file) return false;
          const start = saved.text.indexOf(begin);
          if (
            t.owned.some(
              (item) =>
                item.format === 'file' && saved.text.length > 0 && item.text.startsWith(saved.text),
            )
          )
            return true;
          if (
            start >= 0 &&
            t.owned.some(
              (item) =>
                item.format === 'block' &&
                [begin, item.text, end]
                  .join('\n')
                  .startsWith(saved.text.slice(start).replaceAll('\r\n', '\n')),
            )
          )
            return true;
          try {
            targetText(saved.text, t.owned, []);
            return true;
          } catch {
            return false;
          }
        });
      if (matches) writeGuarded(fs, temp, saved, null);
    }
  }
}

export function removeLibrarySettings(
  directory: string,
  person: string,
  homes: AgentHomes = {
    claude: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    codex: process.env.CODEX_HOME || join(homedir(), '.codex'),
    homeDir: homedir(),
  },
) {
  if (!plainPath(fs, directory, true)) return;
  let failed = false;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      failed = true;
      continue;
    }
    if (!entry.isDirectory()) continue;
    const network = join(directory, entry.name);
    const owner = fs.readdirSync(network, { withFileTypes: true }).find((e) => e.name === person);
    if (!owner) continue;
    if (!owner.isDirectory()) {
      failed = true;
      continue;
    }
    for (const harness of harnesses) {
      try {
        const stateDir = join(network, person, harness);
        const saved = inspect(fs, join(stateDir, 'materialization.json'));
        if (!saved) continue;
        const state = record.parse(JSON.parse(saved.text));
        if (!state.profileKey) throw new ManagedConflict();
        const roots = JSON.parse(state.profileKey);
        const profile = roots[harnesses.indexOf(harness)];
        const standard = resolve(homes.homeDir, `.${harness}`);
        if (
          !Array.isArray(roots) ||
          roots.length !== 2 ||
          roots[1 - harnesses.indexOf(harness)] !== null ||
          !profile ||
          (profile.root !== resolve(homes[harness]) && profile.root !== standard) ||
          !isAbsolute(profile.root) ||
          (profile.defaultClaudeHome && (harness !== 'claude' || profile.root !== standard)) ||
          (state.consent && state.consent.person !== person) ||
          (state.removing && state.removing !== person) ||
          (state.pending?.consent && state.pending.consent.person !== person)
        )
          throw new ManagedConflict();
        const profiles = { [harness]: profile };
        removeTemps(state, profiles, stateDir);
        createMaterializer({ stateDir, profiles }).remove(person);
      } catch {
        failed = true;
      }
    }
  }
  if (failed) throw Error('Could not remove all Library settings.');
}
