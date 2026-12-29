import type { ReplayRun, TermGeometry } from '@conduit/workspace/protocol';
import {
  attachReplay,
  type ColdReplay,
  coldReplay,
  lastRelaunchAt,
  RingBuffer,
  ringPrefix,
  SCROLLBACK_CAP_BYTES,
  type ScrollbackRing,
  serializeScrollback,
} from './scrollback-persistence';

const PERSIST_CHECKPOINT_MS = 5000;

export interface ScrollbackStoreOptions {
  /** Delivers a host-composed line to the session's terminal. */
  send: (sessionId: string, data: string) => void;
  /** Whether the session's stream is being recorded (scrollback persistence is on). */
  recording: () => boolean;
  /** Whether to write the in-memory ring to disk. */
  persisting?: () => boolean;
  cap?: number;
}

/**
 * Every session's scrollback ring (T2) and its disk checkpoints. A segment's geometry is
 * stamped when its bytes arrive, so a flush never has to ask a PTY that may already be gone.
 */
/** People whose Clear marks a terminal keeps. */
const CLEARERS = 64;

export class ScrollbackStore {
  private readonly rings = new Map<string, RingBuffer>();
  /** The latest submitted snapshot, whether pending or saved, for deduplicating flushes. */
  private readonly submitted = new Map<
    string,
    { version: number; beforeLaunch?: number; launchGeneration?: number }
  >();
  /** Characters of each ring recorded before the session's current launch; trimmed with it. */
  private readonly beforeLaunch = new Map<string, number>();
  /** The launch each mark in `beforeLaunch` belongs to, where that is known. */
  private readonly generations = new Map<string, number>();
  /** Characters of each ring that came from its file; trimmed with it. */
  private readonly restored = new Map<string, number>();
  /**
   * For each person who cleared a terminal, the latest `CLEARERS` of them: the characters it held then, trimmed with
   * the ring, and a stamp that no other Clear gets. Not written to disk.
   */
  private readonly cleared = new Map<string, Map<string, { at: number; stamp: number }>>();
  /** For each person who has lost their mark of a terminal: a stamp from when they last did. */
  private readonly unmarked = new Map<string, Map<string, number>>();
  private stamps = 0;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly send: (sessionId: string, data: string) => void;
  private readonly recording: () => boolean;
  private readonly cap: number;
  private readonly persisting: () => boolean;

  constructor(
    private readonly persist: (sessionId: string, blob: string, onFailure: () => void) => void,
    options: ScrollbackStoreOptions,
  ) {
    this.send = options.send;
    this.recording = options.recording;
    this.cap = options.cap ?? SCROLLBACK_CAP_BYTES;
    this.persisting = options.persisting ?? (() => true);
  }

  /** The ring itself, for a reader that goes by its `version`. */
  ring(sessionId: string): RingBuffer | undefined {
    return this.rings.get(sessionId);
  }

  append(sessionId: string, chunk: string, geometry: TermGeometry | undefined): void {
    let ring = this.rings.get(sessionId);
    if (!ring) {
      ring = new RingBuffer();
      this.rings.set(sessionId, ring);
    }
    const had = ring.charCount;
    ring.append(chunk, geometry, this.cap);
    const trimmed = had + chunk.length - ring.charCount;
    for (const marks of [this.beforeLaunch, this.restored]) {
      const mark = marks.get(sessionId);
      if (mark !== undefined) marks.set(sessionId, Math.max(0, mark - trimmed));
    }
    for (const mark of this.cleared.get(sessionId)?.values() ?? [])
      mark.at = Math.max(0, mark.at - trimmed);
    this.scheduleCheckpoint(sessionId);
  }

  private scheduleCheckpoint(sessionId: string): void {
    if (!this.persisting() || this.timers.has(sessionId)) return;
    this.timers.set(
      sessionId,
      setTimeout(() => {
        this.timers.delete(sessionId);
        this.flush(sessionId);
      }, PERSIST_CHECKPOINT_MS),
    );
  }

  /**
   * The replay for a fresh pane over a new child: this app run's ring when it has one, else the
   * one `restore` reads from disk (kept segment by segment, so the new child's output doesn't
   * relabel it). The replay's tail is recorded too: the terminal is shown it.
   */
  replayForColdStart(
    sessionId: string,
    restore: () => ScrollbackRing | undefined,
  ): ColdReplay | undefined {
    let buffer = this.rings.get(sessionId);
    if (!buffer) {
      const restored = restore();
      if (!restored) return undefined;
      buffer = RingBuffer.from(restored);
      this.rings.set(sessionId, buffer);
    }
    const replay = coldReplay(buffer.toRing());
    if (replay.tail) this.append(sessionId, replay.tail.data, replay.tail.geometry);
    return replay;
  }

  /** `replayForColdStart` for a pane over no child: nothing follows the replay, so nothing is recorded. */
  replayForView(sessionId: string): ColdReplay | undefined {
    const ring = this.rings.get(sessionId);
    return ring ? coldReplay(ring.toRing()) : undefined;
  }

  /**
   * A host-composed line in the session's stream. The ring must hold exactly what the terminal
   * was shown, or a later replay drifts from it: a spawn clear replayed without the padding that
   * preceded it erased the run before.
   */
  show(sessionId: string, data: string, geometry: TermGeometry): void {
    this.send(sessionId, data);
    if (this.recording()) this.append(sessionId, data, geometry);
  }

  /** A new launch starts here: what the ring holds now is the launches before it. */
  markLaunch(sessionId: string, at = this.heldChars(sessionId), generation?: number): void {
    this.beforeLaunch.set(sessionId, at);
    if (generation === undefined) this.generations.delete(sessionId);
    else this.generations.set(sessionId, generation);
    if (this.rings.has(sessionId)) this.scheduleCheckpoint(sessionId);
  }
  private heldChars(sessionId: string): number {
    const ring = this.rings.get(sessionId);
    return ring ? ring.charCount : 0;
  }

  /** What the ring holds now came from its file. */
  markRestored(sessionId: string): void {
    this.restored.set(sessionId, this.heldChars(sessionId));
  }

  /**
   * Where what the launch of this generation wrote begins. Only its own mark says which part of a file it wrote;
   * without that, only output of this run counts.
   */
  writtenBy(sessionId: string, generation: number | undefined): number {
    const known = generation !== undefined && this.generations.get(sessionId) === generation;
    const at = this.launchAt(sessionId);
    return known ? at : Math.max(at, this.restored.get(sessionId) ?? 0);
  }

  markCleared(sessionId: string, asker: string): void {
    const marks = this.cleared.get(sessionId) ?? new Map<string, { at: number; stamp: number }>();
    this.cleared.set(sessionId, marks);
    // Set anew, so that the map stays in the order of the latest Clear.
    marks.delete(asker);
    marks.set(asker, { at: this.heldChars(sessionId), stamp: ++this.stamps });
    const [oldest] = marks.keys();
    if (marks.size > CLEARERS && oldest !== undefined) this.unmark(sessionId, oldest);
  }

  /** Drops the asker's marks of the terminals that `keep` says no to. */
  keepCleared(asker: string, keep: (sessionId: string) => boolean): void {
    for (const [sessionId, marks] of this.cleared)
      if (marks.has(asker) && !keep(sessionId)) this.unmark(sessionId, asker);
  }

  private unmark(sessionId: string, asker: string): void {
    this.cleared.get(sessionId)?.delete(asker);
    const lost = this.unmarked.get(sessionId) ?? new Map<string, number>();
    this.unmarked.set(sessionId, lost.set(asker, ++this.stamps));
  }

  clearMark(sessionId: string, asker: string): { at: number; stamp: number } | undefined {
    return this.cleared.get(sessionId)?.get(asker);
  }

  /**
   * Differs from what it was before every later Clear of this asker, also once that mark has gone. Only their own
   * Clears and marks change it.
   */
  clearStamp(sessionId: string, asker: string): number {
    return this.clearMark(sessionId, asker)?.stamp ?? this.unmarked.get(sessionId)?.get(asker) ?? 0;
  }

  /**
   * Where the current launch begins in the ring. With no recorded mark (a file written without one), at the last
   * relaunch marker.
   */
  launchAt(sessionId: string): number {
    const mark = this.beforeLaunch.get(sessionId);
    return mark ?? lastRelaunchAt(this.rings.get(sessionId)?.toRing() ?? []) ?? 0;
  }

  /**
   * The ring before the current launch, for a pane attaching to it live: its own output comes from
   * the core's history instead, so nothing of the live launch is shown twice.
   */
  replayBeforeLaunch(sessionId: string): { data: string; runs: ReplayRun[] } | undefined {
    const ring = this.rings.get(sessionId)?.toRing() ?? [];
    const replay = attachReplay(ringPrefix(ring, this.launchAt(sessionId)));
    return replay.data ? replay : undefined;
  }

  /** The replay for a pane attaching to the session's live child (see `attachReplay`). */
  attachReplay(sessionId: string): { data: string; runs: ReplayRun[] } {
    return attachReplay(this.rings.get(sessionId)?.toRing() ?? []);
  }

  /** Writes now and cancels the pending checkpoint for this ring. */
  flush(sessionId: string): void {
    this.cancelTimer(sessionId);
    if (this.persisting()) this.writeSnapshot(sessionId);
  }

  private writeSnapshot(sessionId: string): void {
    const ring = this.rings.get(sessionId);
    if (!ring) return;
    const beforeLaunch = this.beforeLaunch.get(sessionId);
    const launchGeneration = this.generations.get(sessionId);
    if (this.isSubmitted(sessionId, ring.version)) return;
    const snapshot = { version: ring.version, beforeLaunch, launchGeneration };
    this.submitted.set(sessionId, snapshot);
    const segments = ring.toRing();
    this.persist(
      sessionId,
      serializeScrollback({
        version: 2,
        sessionId,
        segments,
        ...(beforeLaunch === undefined ? {} : { beforeLaunch }),
        ...(launchGeneration === undefined ? {} : { launchGeneration }),
      }),
      () => {
        // A late failure must not invalidate a newer snapshot or a replacement ring.
        if (this.submitted.get(sessionId) !== snapshot) return;
        this.submitted.delete(sessionId);
        this.scheduleCheckpoint(sessionId);
      },
    );
  }

  private isSubmitted(sessionId: string, version: number): boolean {
    const last = this.submitted.get(sessionId);
    return (
      last?.version === version &&
      last.beforeLaunch === this.beforeLaunch.get(sessionId) &&
      last.launchGeneration === this.generations.get(sessionId)
    );
  }

  flushPending(): void {
    for (const sessionId of this.rings.keys()) this.flush(sessionId);
  }

  persistenceChanged(): void {
    if (!this.persisting()) {
      for (const sessionId of this.timers.keys()) {
        this.cancelTimer(sessionId);
        this.writeSnapshot(sessionId);
      }
      return;
    }
    // Output received while disabled is still in the ring, even if the session is idle now.
    for (const [sessionId, ring] of this.rings) {
      if (!this.isSubmitted(sessionId, ring.version)) this.scheduleCheckpoint(sessionId);
    }
  }

  drop(sessionId: string): void {
    this.cancelTimer(sessionId);
    this.rings.delete(sessionId);
    this.submitted.delete(sessionId);
    this.beforeLaunch.delete(sessionId);
    this.restored.delete(sessionId);
    this.generations.delete(sessionId);
    this.cleared.delete(sessionId);
    this.unmarked.delete(sessionId);
  }

  private cancelTimer(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(sessionId);
  }
}
