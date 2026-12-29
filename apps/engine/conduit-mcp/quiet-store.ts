import * as fs from 'node:fs';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import type { QuietState, QuietUntil } from '@conduit/workspace/conduit-mcp/ui-types';
import { QUIET_MAX_MS } from '@conduit/workspace/contracts/attention';
import {
  judgePersistedVersion,
  SERVER_FILE_VERSION,
} from '@conduit/workspace/contracts/session-identity';

/** Far more than a person quiets, and small enough to read at start. */
const FILE_MAX_BYTES = 256 * 1024;
const ENTRIES_MAX = 1000;
const WAKE_MS = 60_000;

export type QuietKind = 'sessions' | 'threads';

export interface QuietStore {
  load(): void;
  /** What is still in force; a snooze whose time is over is not. */
  state(): QuietState;
  /** False when `until` is over or more than a day away. */
  set(kind: QuietKind, id: string, until: QuietUntil | null): boolean;
  /** Ends the entries whose id `keep` turns down: what they were about is gone. */
  retain(kind: QuietKind, keep: (id: string) => boolean): void;
  stop(): void;
}

interface QuietStoreDeps {
  file: string;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Something is quiet, or has stopped being. */
  changed(): void;
  warn(message: string, reason: string): void;
}

export function createQuietStore(d: QuietStoreDeps): QuietStore {
  const kept: Record<QuietKind, Map<string, QuietUntil>> = {
    sessions: new Map(),
    threads: new Map(),
  };
  const kinds = ['sessions', 'threads'] as const;
  let timer: unknown;
  /**
   * A file a newer version wrote, or one that could not be read (I/O, too large), is not written
   * over. One that was read and is damaged is replaced by the next change.
   */
  let writable = true;

  const live = (until: QuietUntil) => until === 'muted' || until > d.now();

  // An error's text can quote the file, ids and all: only its code or name is logged.
  const reasonOf = (error: unknown) => {
    const { code, name } = error as NodeJS.ErrnoException;
    return code ?? name;
  };

  const read = (): unknown => {
    let text: string;
    try {
      if (fs.statSync(d.file).size > FILE_MAX_BYTES) {
        writable = false;
        d.warn('quiet state could not be read', 'too large');
        return undefined;
      }
      text = fs.readFileSync(d.file, 'utf8');
    } catch (error) {
      if (reasonOf(error) !== 'ENOENT') {
        writable = false;
        d.warn('quiet state could not be read', reasonOf(error));
      }
      return undefined;
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      d.warn('quiet state is damaged', reasonOf(error));
      return undefined;
    }
  };

  const save = () => {
    if (!writable) return;
    const file = {
      version: SERVER_FILE_VERSION['conduit-mcp/quiet.json'],
      sessions: Object.fromEntries(kept.sessions),
      threads: Object.fromEntries(kept.threads),
    };
    try {
      atomicWriteFileSync(d.file, JSON.stringify(file), undefined, { mode: 0o600 });
    } catch (error) {
      d.warn('quiet state could not be saved', reasonOf(error));
    }
  };

  const arm = () => {
    d.clearTimer(timer);
    const next = kinds
      .flatMap((kind) => [...kept[kind].values()])
      .filter((until) => until !== 'muted')
      .reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
    if (next === Number.POSITIVE_INFINITY) return;
    // A timer stands still while the computer sleeps, so it never waits long before looking again.
    timer = d.setTimer(
      () => {
        let ended = false;
        for (const kind of kinds)
          for (const [id, until] of kept[kind]) if (!live(until)) ended = kept[kind].delete(id);
        if (ended) save();
        arm();
        if (ended) d.changed();
      },
      Math.min(WAKE_MS, Math.max(0, next - d.now())),
    );
  };

  const changed = () => {
    save();
    arm();
    d.changed();
  };

  return {
    load() {
      const file = read() as Record<string, unknown> | null | undefined;
      if (file === undefined) return;
      if (judgePersistedVersion('conduit-mcp/quiet.json', file?.version) === 'newer') {
        writable = false;
        return;
      }
      for (const kind of kinds) {
        const entries = file?.[kind];
        if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) continue;
        for (const [id, until] of Object.entries(entries)) {
          if (kept[kind].size >= ENTRIES_MAX) break;
          // One damaged entry is skipped, not the file.
          const valid =
            until === 'muted' ||
            (Number.isInteger(until) && (until as number) <= d.now() + QUIET_MAX_MS);
          if (valid && live(until as QuietUntil)) kept[kind].set(id, until as QuietUntil);
        }
      }
      arm();
    },

    state() {
      const of = (kind: QuietKind) =>
        Object.fromEntries([...kept[kind]].filter(([, until]) => live(until)));
      return { sessions: of('sessions'), threads: of('threads') };
    },

    set(kind, id, until) {
      if (until === null) {
        if (kept[kind].delete(id)) changed();
        return true;
      }
      if (!live(until) || (until !== 'muted' && until > d.now() + QUIET_MAX_MS)) return false;
      const entries = kept[kind];
      // The newest is last. The oldest gives way: it may be of a session that is long gone.
      entries.delete(id);
      const [oldest] = entries.keys();
      if (oldest !== undefined && entries.size >= ENTRIES_MAX) entries.delete(oldest);
      entries.set(id, until);
      changed();
      return true;
    },

    retain(kind, keep) {
      const gone = [...kept[kind].keys()].filter((id) => !keep(id));
      for (const id of gone) kept[kind].delete(id);
      if (gone.length > 0) changed();
    },

    stop() {
      d.clearTimer(timer);
    },
  };
}
