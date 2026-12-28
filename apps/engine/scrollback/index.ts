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
   * The ring as a search reads it: `version` changes with it, and `segments` joins it only when asked. `at`: when
   * output last came in this run.
   */
  read(sessionId: string) {
    if (!this.hydrate(sessionId)) return null;
    const ring = this.store.ring(sessionId);
    if (!ring) return null;
    return {
      version: ring.version,
      at: this.outputAt.get(sessionId),
      segments: () => ring.toRing(),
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
  launchStarted(sessionId: string): void {
    if (this.forgotten.delete(sessionId)) this.hydrated.add(sessionId);
    this.hydrate(sessionId);
    this.store.markLaunch(sessionId);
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
      this.store.markLaunch(sessionId, restored.beforeLaunch);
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
