import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteFile } from '../../src/atomic-write';
import { readBlob } from '../../src/config';
import type { ScrollbackPort, ServerEventSink } from '../../src/contracts/server-ports';
import type { FirstPaint } from '../../src/contracts/terminal-link';
import { ScrollbackWriteGate } from '../../src/persistence-write-gates';
import type { TermGeometry } from '../../src/protocol';
import { scrollbackFileName } from '../../src/scrollback-files';
import { ScrollbackStore } from '../../src/scrollback-store';
import type { RuntimeRing } from '../runtime/runtime';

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
        await unlink(join(dir, fileName));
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
}

/** The ring + files (D18). The runtime appends on its credit path; W4 uses the ScrollbackPort half. */
export class ServerScrollback implements ScrollbackPort, RuntimeRing {
  private readonly store: ScrollbackStore;
  /** A file a newer version wrote is never read back or overwritten this run. */
  private readonly gate: ScrollbackWriteGate;
  private readonly hydrated = new Set<string>();
  private readonly forgotten = new Set<string>();
  private readonly pendingFiles = new Map<string, Promise<void>>();
  private writeFailure: { error: unknown } | undefined;

  constructor(private readonly deps: ServerScrollbackDeps) {
    this.gate = new ScrollbackWriteGate((name) => deps.files.read(name));
    this.store = new ScrollbackStore(
      (sessionId, blob) => {
        const name = scrollbackFileName(sessionId);
        this.updateFile(name, () => deps.files.write(name, blob));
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
    this.store.append(sessionId, data, size);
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
    const name = scrollbackFileName(sessionId);
    this.updateFile(name, () => this.deps.files.remove(name));
  }

  recordingChanged(): void {
    this.store.persistenceChanged();
  }

  async flushPending(): Promise<void> {
    this.store.flushPending();
    await Promise.all(this.pendingFiles.values());
    if (this.writeFailure) throw this.writeFailure.error;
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

  private updateFile(name: string, update: () => void | Promise<void>): void {
    this.gate.run(name, () => {
      const previous = this.pendingFiles.get(name);
      try {
        const result = previous ? previous.then(update) : update();
        if (!result) return;
        const pending = result.then(
          () => {},
          (error) => {
            this.writeFailure ??= { error };
          },
        );
        this.pendingFiles.set(name, pending);
        void pending.then(() => {
          if (this.pendingFiles.get(name) === pending) this.pendingFiles.delete(name);
        });
      } catch (error) {
        this.writeFailure ??= { error };
      }
    });
  }
}
