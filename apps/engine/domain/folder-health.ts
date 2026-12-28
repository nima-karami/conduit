import { promises as fsp } from 'node:fs';
import type { WindowPresence } from '@conduit/workspace/contracts/server-protocol';
import { folderKey } from '@conduit/workspace/folder-key';
import type { SessionOpReason } from '@conduit/workspace/folder-validation';
import type { SessionManager } from '@conduit/workspace/session-manager';
import {
  applyHealthReport,
  type Bounded,
  FolderHealth,
  type FolderHealthReport,
} from '../sessions/folder-health';
import type { DomainLog } from './index';

export interface ServerFolderHealthDeps {
  mgr: Pick<SessionManager, 'get' | 'list' | 'setFolderHealth'>;
  revalidate: (sessionId: string, folder: string) => Promise<SessionOpReason | null>;
  realKeys: Map<string, string>;
  log: DomainLog;
  /** A session's missing marks changed: what its agent can still see may have too. */
  healthChanged: (sessionId: string) => void;
}

const isDir = (p: string) =>
  fsp.stat(p).then(
    (st) => st.isDirectory(),
    () => false,
  );

/** How long after a lost watch its folder is looked at once more. */
export const SUSPECT_AGAIN_MS = 2_000;

/**
 * The health half of apps/desktop/main/terminal/session-folder-runtime.ts: marks and clears missing folders on the
 * session records. Watchers, repo scans and plan reconcile stay in the app (W7), which reports a
 * lost watch as C2 `folders.suspect`.
 */
export class ServerFolderHealth {
  private readonly health: FolderHealth;
  private readonly loggedRejections = new Map<string, SessionOpReason>();
  private focusedWindow: number | null = null;
  private visible = new Set<string>();
  private readonly again = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: ServerFolderHealthDeps) {
    this.health = new FolderHealth({
      isDir,
      get: (id) => deps.mgr.get(id),
      sessions: () => deps.mgr.list(),
      apply: (r, bounded) => this.apply(r, bounded),
    });
  }

  check(sessionId: string, only?: readonly string[]): Promise<void> {
    return this.health.check(sessionId, only);
  }

  pending(sessionId: string): Promise<void> | undefined {
    return this.health.pending(sessionId);
  }

  /** `only` limits the check to the session's own folders; the app's watcher may cover others. */
  suspect(sessionId: string, path: string): Promise<void> {
    this.deps.log.warn('folders', 'watch suspect', { sessionId, path });
    // While it is being deleted it can still look present, and with its watch gone nothing would tell of the end.
    const key = JSON.stringify([sessionId, folderKey(path)]);
    clearTimeout(this.again.get(key));
    this.again.set(
      key,
      setTimeout(() => {
        this.again.delete(key);
        void this.check(sessionId, [path]);
      }, SUSPECT_AGAIN_MS),
    );
    return this.check(sessionId, [path]);
  }

  /**
   * Today's folders.focused(): a window gaining focus rechecks what it shows, and the focused
   * window rechecks a session it newly shows.
   */
  presence(windows: readonly WindowPresence[]): void {
    const focused = windows.find((w) => w.focused);
    const id = focused?.windowId ?? null;
    const visible = new Set(focused?.visibleSessionIds ?? []);
    const recheck =
      id === this.focusedWindow ? [...visible].filter((s) => !this.visible.has(s)) : [...visible];
    this.focusedWindow = id;
    this.visible = visible;
    for (const sessionId of recheck) void this.check(sessionId);
  }

  dispose(): void {
    for (const timer of this.again.values()) clearTimeout(timer);
    this.again.clear();
    this.health.dispose();
  }

  // FolderHealth awaits this, so it must not reject.
  private async apply(r: FolderHealthReport, bounded: Bounded): Promise<void> {
    try {
      await this.reconcile(r, bounded);
    } catch (e) {
      this.deps.log.warn('folders', 'health apply failed', {
        error: e,
        sessionId: r.sessionId,
      });
    }
  }

  private async reconcile(r: FolderHealthReport, bounded: Bounded) {
    const s = this.deps.mgr.get(r.sessionId);
    if (!s) return;
    const { realKeys } = this.deps;
    const present = (key: string) => r.states.get(key) === 'present';
    const marked = new Set((s.missingRoots ?? []).map(folderKey));
    if (s.homeMissing && r.homeKey === folderKey(s.home)) marked.add(r.homeKey);
    const rejected = new Set<string>();
    for (const folder of [s.home, ...s.roots]) {
      const key = folderKey(folder);
      if (!present(key) || !marked.has(key)) continue;
      const reason = await bounded(() => this.deps.revalidate(s.id, folder));
      // Not revalidated in time: the mark stays until a later check finishes it.
      if (reason !== null) rejected.add(key);
      if (reason !== undefined) this.noteRejection(key, folder, reason);
    }
    for (const folder of [s.home, ...s.roots]) {
      const key = folderKey(folder);
      if (!present(key) || rejected.has(key) || realKeys.has(key)) continue;
      try {
        const real = await bounded(() => fsp.realpath(folder));
        if (real !== undefined) realKeys.set(key, folderKey(real));
      } catch {
        // Gone again since its stat: the next check marks it, and its key stays lexical-only.
      }
    }
    const cur = this.deps.mgr.get(r.sessionId);
    if (cur && this.deps.mgr.setFolderHealth(cur.id, applyHealthReport(cur, r, rejected)))
      this.deps.healthChanged(cur.id);
  }

  // Re-probed every poll tick, so only a new reason is worth a line (mf-model plan, Decisions).
  private noteRejection(key: string, folder: string, reason: SessionOpReason | null) {
    if (!reason) {
      this.loggedRejections.delete(key);
      return;
    }
    if (this.loggedRejections.get(key) === reason) return;
    this.loggedRejections.set(key, reason);
    this.deps.log.warn('folders', 'returning folder failed revalidation', { folder, reason });
  }
}
