import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile, retrySharingViolation } from '@conduit/workspace/atomic-write';
import { readBlob } from '@conduit/workspace/config';
import type { FirstPaint } from '@conduit/workspace/contracts/terminal-link';
import type { TermGeometry } from '@conduit/workspace/protocol';
import type { ScrollbackPort, ServerEventSink } from '../contracts/server-ports';
import type { RuntimeRing } from '../runtime/runtime';
import { ScrollbackWriteGate } from '../sessions/persistence-write-gates';
import { scrollbackFileName } from '../sessions/scrollback-files';
import {
  restoreScrollback,
  ringFrom,
  type ScrollbackRing,
  type SearchedRing,
  withClearAt,
} from '../sessions/scrollback-persistence';
import { ScrollbackStore } from '../sessions/scrollback-store';

/**
 * Appended before a `paint{cause:'gap'}`: output between the last byte and the repaint may be
 * missing, and a later cold replay must show that rather than splice two screens (D18).
 */
export const GAP_MARKER = '\r\n\x1b[2m— output may be missing here —\x1b[0m\r\n';

export interface ScrollbackFiles {
  read(fileName: string): string | undefined;
  write(fileName: string, blob: string): void | Promise<void>;
  remove(fileName: string): void | Promise<void>;
}

export function diskScrollbackFiles(dir: string, log: (message: string) => void): ScrollbackFiles {
  return {
    read: (fileName) => readBlob(join(dir, fileName)),
    write(fileName, blob) {
      return new Promise<void>((resolve, reject) => {
        atomicWriteFile(join(dir, fileName), blob, (error) => {
          if (error) {
            log(`scrollback: write ${fileName} failed: ${String(error)}`);
            reject(error);
          } else resolve();
        });
      });
    },
    async remove(fileName) {
      try {
        await retrySharingViolation(() => unlink(join(dir, fileName)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },
  };
}

export interface ServerScrollbackDeps {
  files: ScrollbackFiles;
  emit: ServerEventSink;
  /** The session's current PTY size, else its last requested one: host bytes are recorded at it. */
  sizeOf(sessionId: string): TermGeometry | undefined;
  /** `scrollbackPersistence`: the ring is kept in memory regardless, only the file is gated. */
  recording(): boolean;
  log?(message: string): void;
}

interface SnapshotWrite {
  blob: string;
  onFailure: () => void;
}

interface PendingFile {
  done: Promise<void>;
  remove: boolean;
  snapshot?: SnapshotWrite;
}

/** The ring + files (D18). The runtime appends on its credit path; W4 uses the ScrollbackPort half. */
export class ServerScrollback implements ScrollbackPort, RuntimeRing {
  private readonly store: ScrollbackStore;
  /** A file a newer version wrote is never read back or overwritten this run. */
  private readonly gate: ScrollbackWriteGate;
  private readonly hydrated = new Set<string>();
  private readonly forgotten = new Set<string>();
  private readonly pendingFiles = new Map<string, PendingFile>();
  private readonly writeFailures = new Map<string, { error: unknown; snapshot: SnapshotWrite }>();
  private readonly outputAt = new Map<string, number>();
  private readonly forgetting = new Set<(sessionId: string) => void>();

  constructor(private readonly deps: ServerScrollbackDeps) {
    this.gate = new ScrollbackWriteGate((name) => deps.files.read(name));
    this.store = new ScrollbackStore(
      (sessionId, blob, onFailure) => {
        const name = scrollbackFileName(sessionId);
        this.updateFile(name, { blob, onFailure });
      },
      {
        send: (sessionId, data) => deps.emit('term.show', { sessionId, data }),
        recording: () => true,
        persisting: deps.recording,
      },
    );
  }

  /** PTY output from the active stream; the caller grants hc credit after this returns. */
  append(sessionId: string, data: string, size: TermGeometry | undefined): void {
    if (!this.hydrate(sessionId)) return;
    if (data) this.outputAt.set(sessionId, Date.now());
    this.store.append(sessionId, data, size);
  }

  /**
   * The ring as a search reads it: `version` changes with what `segments` answers, which joins it only when asked.
   * `launch`: only what the launch of `generation` wrote, which is the one of the terminal that runs. `at`: when
   * output last came in this run. `asker`: whose Clear marks apply. `launch` and `clears` change only when a search
   * would no longer cover what an earlier one did.
   */
  read(sessionId: string, part: 'all' | 'launch' = 'all', generation?: number, asker?: string) {
    if (this.forgotten.has(sessionId)) return null;
    // Reading for a search keeps nothing in memory and writes nothing.
    if (!this.hydrated.has(sessionId)) return this.readFile(sessionId, part, generation);
    const ring = this.store.ring(sessionId);
    if (!ring) return null;
    const from = () => (part === 'all' ? 0 : this.store.writtenBy(sessionId, generation));
    const mark = () => (asker === undefined ? undefined : this.store.clearMark(sessionId, asker));
    return {
      part,
      launch: part === 'launch' ? generation : undefined,
      clears: asker === undefined ? 0 : this.store.clearStamp(sessionId, asker),
      version: `${ring.version}:${from()}:${mark()?.at ?? ''}`,
      output: ring.version,
      at: this.outputAt.get(sessionId),
      segments: (): SearchedRing => {
        if (this.forgotten.has(sessionId)) return [];
        const start = from();
        const kept = ringFrom(ring.toRing(), start);
        const at = mark()?.at;
        return at === undefined || at <= start ? kept : withClearAt(kept, at - start);
      },
    };
  }

  /** `asker` emptied their pane: their searches pass over what the ring holds now. Nothing is deleted. */
  cleared(sessionId: string, asker: string): void {
    if (this.hydrate(sessionId)) this.store.markCleared(sessionId, asker);
  }

  /** Drops the asker's Clear marks of the sessions that `keep` says no to. */
  keepCleared(asker: string, keep: (sessionId: string) => boolean): void {
    this.store.keepCleared(asker, keep);
  }

  /** `read` of a session this run has not touched: its file, which then doesn't change until it is. */
  private readFile(sessionId: string, part: 'all' | 'launch', generation: number | undefined) {
    return {
      part,
      launch: part === 'launch' ? generation : undefined,
      clears: 0,
      version: `file:${part === 'all' ? '' : generation}`,
      output: 'file',
      at: undefined,
      segments: (): ScrollbackRing => {
        if (this.forgotten.has(sessionId)) return [];
        const restored = restoreScrollback(this.deps.files.read(scrollbackFileName(sessionId)));
        if (restored.kind !== 'ok') return [];
        const { segments, beforeLaunch, launchGeneration } = restored.scrollback;
        if (part === 'all') return segments;
        if (generation === undefined || generation !== launchGeneration) return [];
        return ringFrom(segments, beforeLaunch ?? 0);
      },
    };
  }

  onForgotten(listener: (sessionId: string) => void): void {
    this.forgetting.add(listener);
  }

  /** The ring never resets on a gap: it records that output may be missing, then the repaint. */
  gap(sessionId: string, paint: string, size: TermGeometry): void {
    this.append(sessionId, GAP_MARKER + paint, size);
  }

  /** Ends the current segment even if nothing follows: a cold replay resizes there too. */
  resized(sessionId: string, size: TermGeometry): void {
    this.append(sessionId, '', size);
  }

  /** A launch is about to run: what the ring holds now precedes it (`replayBeforeLaunch`). */
  launchStarted(sessionId: string, generation?: number): void {
    if (this.forgotten.delete(sessionId)) this.hydrated.add(sessionId);
    this.hydrate(sessionId);
    this.store.markLaunch(sessionId, undefined, generation);
  }

  replayBeforeLaunch(sessionId: string): FirstPaint | null {
    if (!this.hydrate(sessionId)) return null;
    const replay = this.store.replayBeforeLaunch(sessionId);
    return replay ? { data: replay.data, replay: replay.runs } : null;
  }

  replayForColdStart(sessionId: string): FirstPaint | null {
    if (!this.hydrate(sessionId)) return null;
    const replay = this.store.replayForColdStart(sessionId, () => undefined);
    return replay?.data ? { data: replay.data, replay: replay.runs } : null;
  }

  replayForView(sessionId: string): FirstPaint | null {
    if (!this.hydrate(sessionId)) return null;
    const replay = this.store.replayForView(sessionId);
    return replay?.data ? { data: replay.data, replay: replay.runs } : null;
  }

  show(sessionId: string, data: string): void {
    if (!this.hydrate(sessionId)) return;
    const size = this.deps.sizeOf(sessionId);
    if (size) this.store.show(sessionId, data, size);
    else {
      this.deps.emit('term.show', { sessionId, data });
      this.store.append(sessionId, data, undefined);
    }
  }

  record(sessionId: string, data: string): void {
    this.append(sessionId, data, this.deps.sizeOf(sessionId));
  }

  forget(sessionId: string): void {
    if (this.forgotten.has(sessionId)) return;
    this.forgotten.add(sessionId);
    this.store.drop(sessionId);
    this.hydrated.delete(sessionId);
    this.outputAt.delete(sessionId);
    for (const listener of this.forgetting) listener(sessionId);
    const name = scrollbackFileName(sessionId);
    this.writeFailures.delete(name);
    this.updateFile(name, undefined);
  }

  recordingChanged(): void {
    this.store.persistenceChanged();
  }

  async flushPending(): Promise<void> {
    if (!this.deps.recording()) {
      // A failed final checkpoint is still owed, but the live ring can now contain off-record bytes.
      for (const [name, { snapshot }] of this.writeFailures) {
        if (!this.pendingFiles.has(name)) this.updateFile(name, snapshot);
      }
    }
    this.store.flushPending();
    await Promise.all(Array.from(this.pendingFiles.values(), (file) => file.done));
    for (const { error } of this.writeFailures.values()) throw error;
  }

  private hydrate(sessionId: string): boolean {
    if (this.forgotten.has(sessionId)) return false;
    if (this.hydrated.has(sessionId)) return true;
    this.hydrated.add(sessionId);
    const restored = this.gate.restore(scrollbackFileName(sessionId));
    for (const segment of restored?.segments ?? [])
      this.store.append(sessionId, segment.data, segment.geometry);
    if (restored?.beforeLaunch !== undefined)
      this.store.markLaunch(sessionId, restored.beforeLaunch, restored.launchGeneration);
    this.store.markRestored(sessionId);
    return true;
  }

  private updateFile(name: string, snapshot: SnapshotWrite | undefined): void {
    this.gate.run(name, () => {
      const pending = this.pendingFiles.get(name);
      if (pending) {
        // A delete invalidates queued snapshots from the old launch. A snapshot from a new
        // launch follows that delete and replaces any earlier snapshot from the new launch.
        if (snapshot === undefined) pending.remove = true;
        pending.snapshot = snapshot;
        return;
      }
      const file: PendingFile = {
        done: Promise.resolve(),
        remove: snapshot === undefined,
        snapshot,
      };
      this.pendingFiles.set(name, file);
      file.done = this.drainFile(name, file);
    });
  }

  private async drainFile(name: string, file: PendingFile): Promise<void> {
    try {
      while (file.remove || file.snapshot !== undefined) {
        const snapshot = file.remove ? undefined : file.snapshot;
        if (file.remove) file.remove = false;
        else file.snapshot = undefined;
        try {
          const pending = snapshot
            ? this.deps.files.write(name, snapshot.blob)
            : this.deps.files.remove(name);
          if (pending) await pending;
          if (snapshot) this.writeFailures.delete(name);
        } catch (error) {
          if (!snapshot) this.deps.log?.(`scrollback: remove ${name} failed: ${String(error)}`);
          else if (!file.remove) {
            this.writeFailures.set(name, { error, snapshot });
            snapshot.onFailure();
          }
        }
      }
    } finally {
      this.pendingFiles.delete(name);
    }
  }
}
