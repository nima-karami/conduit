import { split } from '@conduit/workspace/contracts/machine-id';
import type { WriteConflict, WriteOptions, WriteResult } from '@conduit/workspace/path-guard';
import type { AutoSaveMode } from '@conduit/workspace/settings';
import { AUTO_SAVE_COPY } from './auto-save-copy';
import {
  type AutoSaveEvent,
  type AutoSavePhase,
  type AutoSaveState,
  type AutoSaveTrigger,
  autoSaveStep,
  INITIAL_AUTO_SAVE_STATE,
  type SaveKind,
  stronger,
} from './auto-save-policy';
import type { SaveEntry } from './save-registry';

/**
 * The per-path save store: one entry per open file tab, backed by its Monaco model, so it
 * outlives the editor and the tab's unmount (C9): a background tab still saves. Every dependency
 * is injected. Contract: docs/plans/2026-09-28-auto-save.plan.md (Contracts → Store).
 */

export interface SaveModel {
  getValue(): string;
  setValue(value: string): void;
  onDidChangeContent(cb: () => void): { dispose(): void };
}

export interface FileSaveDeps {
  getModel(path: string): SaveModel | null;
  write(path: string, content: string, opts?: WriteOptions): Promise<WriteResult>;
  canWrite: boolean;
  isMarkedDirty(path: string): boolean;
  setDirty(path: string, baseline: string, buffer: string): void;
  clearDirty(path: string): void;
  register(path: string, entry: SaveEntry): () => void;
  onSaved(path: string, content: string, hash?: string): void;
  requestRead(path: string): void;
  readVersion?(path: string): Promise<string | null | undefined>;
  toast(message: string): void;
  setTimer(cb: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface AttachOpts {
  diskContent: string;
  hash?: string;
  /** Set when this doc is never written; null when writable. Binary docs never attach. */
  readOnly: ReadOnlyAttach | null;
}

export interface ReadOnlyAttach {
  /** Why a save is refused: the buffer is a window of the file, or a save would change bytes the
   *  user never touched. */
  refusal: string;
  /** The buffer is only part of the file (`isPartial`). */
  partial: boolean;
}

export interface FileSaveStatus {
  phase: AutoSavePhase;
  /** A user edit since attach / the last save; false for a seed-only difference (C10). */
  edited: boolean;
  conflict: WriteConflict | null;
  /** Last write failure reason; cleared when a write starts. */
  error: string | null;
}

export interface FileSaves {
  configure(cfg: { mode: AutoSaveMode; delayMs: number }): void;
  attach(path: string, opts: AttachOpts): void;
  dispose(path: string): void;
  /** Whether `rename(from, to)` would move anything aside: `to` must not have an entry. */
  canRename(from: string, to: string): boolean;
  /** The file moved on disk: the entry follows it to `to`, whose model must already exist. */
  rename(from: string, to: string): void;
  /** The file was deleted or replaced on disk under this buffer (the policy's `diskConflict`). */
  markConflict(path: string, conflict: WriteConflict, currentHash?: string): void;
  save(path: string, kind: SaveKind): Promise<boolean>;
  trigger(path: string, trigger: AutoSaveTrigger): void;
  flushAll(trigger: 'windowBlur'): Promise<void>;
  reload(path: string): void;
  revert(path: string): void;
  getStatus(path: string): FileSaveStatus | undefined;
  getStatusSnapshot(): ReadonlyMap<string, FileSaveStatus>;
  subscribe(cb: () => void): () => void;
  whenIdle(): Promise<void>;
  setToastsSuppressed(on: boolean): void;
  isPartial(path: string): boolean;
  /** Every buffer that differs from its file. One that can't be saved holds no work. */
  unsavedTexts(): { path: string; baseline: string; text: string; conflict: boolean }[];
}

interface Entry {
  path: string;
  model: SaveModel;
  sub: { dispose(): void } | null;
  unregister: () => void;
  baseline: string;
  hash: string | undefined;
  reapply: string | null | undefined;
  readOnly: ReadOnlyAttach | null;
  state: AutoSaveState;
  timer: unknown;
  /** The single write chain in flight (E1); a trailing save joins it via `next`. */
  chain: Promise<void> | null;
  next: SaveKind | null;
  lastOk: boolean;
  seeding: boolean;
  error: string | null;
  disposed: boolean;
}

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

export function createFileSaves(deps: FileSaveDeps): FileSaves {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlyMap<string, FileSaveStatus> = new Map();
  let mode: AutoSaveMode = 'off';
  let delayMs = 1000;
  // While flushAll runs, failures are gathered into one toast instead of one per file.
  let collecting: { path: string; error: string }[] | null = null;
  let toastsSuppressed = false;

  const toast = (message: string) => {
    if (!toastsSuppressed) deps.toast(message);
  };

  const notify = () => {
    for (const l of listeners) l();
  };

  const publish = (e: Entry) => {
    const prev = snapshot.get(e.path);
    const { phase, edited, conflict } = e.state;
    if (
      prev &&
      prev.phase === phase &&
      prev.edited === edited &&
      prev.conflict === conflict &&
      prev.error === e.error
    ) {
      return;
    }
    snapshot = new Map(snapshot).set(e.path, { phase, edited, conflict, error: e.error });
    notify();
  };

  const clearTimer = (e: Entry) => {
    if (e.timer === null) return;
    deps.clearTimer(e.timer);
    e.timer = null;
  };

  const reportFailure = (e: Entry) => {
    const error = e.error ?? '';
    if (collecting) collecting.push({ path: e.path, error });
    else toast(AUTO_SAVE_COPY.saveFailed(baseName(e.path), error));
  };

  const write = async (e: Entry, kind: SaveKind) => {
    const content = e.model.getValue();
    const path = e.path;
    e.error = null;
    publish(e);
    const remote = split(path).machine !== null;
    let expected = remote
      ? kind === 'force'
        ? e.reapply
        : e.hash
      : kind === 'auto'
        ? e.baseline
        : undefined;
    let res: WriteResult;
    try {
      if (remote && kind === 'force' && expected === undefined) {
        expected = await deps.readVersion?.(path);
        if (e.disposed) return;
        if (e.path !== path) {
          e.next = stronger(e.next, kind);
          return;
        }
      }
      res =
        remote && expected === undefined
          ? {
              ok: false,
              ...(kind === 'force' ? { conflict: 'changed' as const } : {}),
              error: 'Couldn’t check the file on the other machine. Try saving again.',
            }
          : await deps.write(path, content, expected === undefined ? undefined : { expected });
    } catch (err) {
      res = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (e.disposed) return;
    // Renamed while the write was out: it landed (or failed) at the old path, which says nothing
    // about the new one — so the chain writes again, there.
    if (e.path !== path) {
      e.next = stronger(e.next, kind);
      return;
    }
    e.lastOk = res.ok;
    if (res.ok) {
      e.baseline = content;
      e.hash = res.hash;
      e.reapply = undefined;
      deps.setDirty(e.path, content, e.model.getValue());
      if (res.hash === undefined) deps.onSaved(e.path, content);
      else deps.onSaved(e.path, content, res.hash);
      step(e, { type: 'writeDone', outcome: 'ok', dirty: e.model.getValue() !== e.baseline });
      return;
    }
    e.error = res.error;
    if (res.conflict) {
      e.reapply = res.currentHash;
      if (kind === 'force' && expected === undefined) reportFailure(e);
    }
    step(
      e,
      res.conflict
        ? { type: 'writeDone', outcome: 'conflict', conflict: res.conflict }
        : { type: 'writeDone', outcome: 'failed', kind },
    );
  };

  const startChain = (e: Entry, kind: SaveKind) => {
    if (e.chain) {
      e.next = kind;
      return;
    }
    e.chain = (async () => {
      let k: SaveKind | null = kind;
      while (k !== null && !e.disposed) {
        e.next = null;
        await write(e, k);
        k = e.next;
      }
      e.chain = null;
    })();
  };

  function step(e: Entry, event: AutoSaveEvent) {
    const r = autoSaveStep(e.state, event, mode);
    e.state = r.state;
    for (const fx of r.effects) {
      if (fx.type === 'arm') {
        clearTimer(e);
        e.timer = deps.setTimer(() => {
          e.timer = null;
          trigger(e.path, 'timer');
        }, delayMs);
      } else if (fx.type === 'clear') clearTimer(e);
      else if (fx.type === 'reportFailure') reportFailure(e);
      else startChain(e, fx.kind);
    }
    publish(e);
  }

  function trigger(path: string, t: AutoSaveTrigger) {
    const e = entries.get(path);
    if (!e || e.readOnly !== null || !deps.canWrite) return;
    step(e, { type: 'trigger', trigger: t });
  }

  const onContent = (e: Entry) => {
    const value = e.model.getValue();
    deps.setDirty(e.path, e.baseline, value);
    if (!e.seeding) step(e, { type: 'edit', dirty: value !== e.baseline });
  };

  const save = async (path: string, kind: SaveKind): Promise<boolean> => {
    const e = entries.get(path);
    if (!e) return true;
    // A read-only buffer is refused whichever path asked for the save: writing a truncated one
    // back would cut the file short, and the others would change bytes the user never touched.
    const refusal =
      e.readOnly !== null
        ? e.readOnly.refusal
        : !deps.canWrite
          ? 'Saving is unavailable in the browser preview.'
          : null;
    if (refusal !== null) {
      if (e.model.getValue() === e.baseline) return true;
      if (kind === 'auto') return false;
      e.error = refusal;
      publish(e);
      toast(AUTO_SAVE_COPY.saveFailed(baseName(path), e.error));
      return false;
    }
    step(e, { type: 'request', kind });
    if (e.chain) {
      await e.chain;
      return e.lastOk;
    }
    return e.state.phase === 'clean';
  };

  const revert = (path: string) => {
    const e = entries.get(path);
    if (e) e.model.setValue(e.baseline);
  };

  const registerEntry = (e: Entry) =>
    deps.register(e.path, {
      save: (o) => save(e.path, o?.kind ?? 'manual'),
      revert: () => revert(e.path),
    });

  const bindModel = (e: Entry, model: SaveModel) => {
    e.sub?.dispose();
    e.model = model;
    e.sub = model.onDidChangeContent(() => onContent(e));
  };

  return {
    configure(cfg) {
      delayMs = cfg.delayMs;
      if (cfg.mode === mode) return;
      mode = cfg.mode;
      for (const e of entries.values()) step(e, { type: 'modeChanged' });
    },

    attach(path, opts) {
      const model = deps.getModel(path);
      if (!model) return;
      let e = entries.get(path);
      if (!e) {
        const created: Entry = {
          path,
          model,
          sub: null,
          unregister: () => {},
          baseline: opts.diskContent,
          hash: opts.hash,
          reapply: undefined,
          readOnly: opts.readOnly,
          state: INITIAL_AUTO_SAVE_STATE,
          timer: null,
          chain: null,
          next: null,
          lastOk: true,
          seeding: false,
          error: null,
          disposed: false,
        };
        created.unregister = registerEntry(created);
        entries.set(path, created);
        e = created;
      }
      const entry = e;
      if (entry.sub === null || entry.model !== model) bindModel(entry, model);
      if (
        split(path).machine !== null &&
        deps.isMarkedDirty(path) &&
        entry.hash !== opts.hash &&
        entry.model.getValue() !== opts.diskContent
      ) {
        entry.reapply = opts.hash;
        if (entry.state.phase !== 'saving')
          step(entry, { type: 'diskConflict', conflict: 'changed' });
        return;
      }
      // see docs/plans/2026-09-28-auto-save.plan.md P5: a reseed is a seed, never an edit.
      if (!deps.isMarkedDirty(path) && model.getValue() !== opts.diskContent) {
        entry.seeding = true;
        try {
          model.setValue(opts.diskContent);
        } finally {
          entry.seeding = false;
        }
      }
      entry.baseline = opts.diskContent;
      entry.hash = opts.hash;
      if (entry.state.phase === 'conflict' && opts.hash !== undefined) entry.reapply = opts.hash;
      entry.readOnly = opts.readOnly;
      // Monaco may store a read-only doc differently from disk (EOL normalisation); that seed is
      // not work, and a buffer that can never be saved must not hold up a close or a quit.
      if (entry.readOnly !== null) {
        deps.clearDirty(path);
        step(entry, { type: 'seed', dirty: false });
        return;
      }
      deps.setDirty(path, entry.baseline, model.getValue());
      step(entry, { type: 'seed', dirty: model.getValue() !== entry.baseline });
    },

    dispose(path) {
      const e = entries.get(path);
      if (!e) return;
      e.disposed = true;
      clearTimer(e);
      e.sub?.dispose();
      e.unregister();
      entries.delete(path);
      const next = new Map(snapshot);
      next.delete(path);
      snapshot = next;
      notify();
    },

    canRename: (from, to) => from !== to && !entries.has(to),

    markConflict(path, conflict, currentHash) {
      const e = entries.get(path);
      if (!e) return;
      e.error = null;
      e.reapply = conflict === 'deleted' ? null : currentHash;
      step(e, { type: 'diskConflict', conflict });
    },

    rename(from, to) {
      const e = entries.get(from);
      const model = deps.getModel(to);
      if (!e || !model || from === to || entries.has(to)) return;
      entries.delete(from);
      e.unregister();
      e.path = to;
      bindModel(e, model);
      e.unregister = registerEntry(e);
      entries.set(to, e);
      deps.clearDirty(from);
      deps.setDirty(to, e.baseline, model.getValue());
      const next = new Map(snapshot);
      next.delete(from);
      snapshot = next;
      publish(e);
    },

    save,
    trigger,

    async flushAll(t) {
      const failures: { path: string; error: string }[] = [];
      collecting = failures;
      try {
        for (const path of entries.keys()) trigger(path, t);
        await Promise.all([...entries.values()].map((e) => e.chain));
      } finally {
        collecting = null;
      }
      if (failures.length >= 2) toast(AUTO_SAVE_COPY.saveFailedMany(failures.length));
      else if (failures.length === 1) {
        toast(AUTO_SAVE_COPY.saveFailed(baseName(failures[0].path), failures[0].error));
      }
    },

    reload(path) {
      const e = entries.get(path);
      if (!e) return;
      // see docs/specs/archive/2026-09-28-auto-save.md §2.3: clear first, then read.
      deps.clearDirty(path);
      e.error = null;
      step(e, { type: 'reset' });
      deps.requestRead(path);
    },

    revert,
    getStatus: (path) => snapshot.get(path),
    getStatusSnapshot: () => snapshot,
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async whenIdle() {
      for (;;) {
        const chains = [...entries.values()].flatMap((e) => (e.chain ? [e.chain] : []));
        if (chains.length === 0) return;
        await Promise.all(chains);
      }
    },
    setToastsSuppressed(on) {
      toastsSuppressed = on;
    },
    isPartial: (path) => entries.get(path)?.readOnly?.partial === true,
    unsavedTexts: () =>
      [...entries.values()].flatMap(({ path, baseline, model, readOnly, state }) => {
        const text = model.getValue();
        return readOnly === null && text !== baseline
          ? [{ path, baseline, text, conflict: state.phase === 'conflict' }]
          : [];
      }),
  };
}
