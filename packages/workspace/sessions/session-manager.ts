import type { AgentRegistry } from '../agents/agent-registry';
import {
  initialNaming,
  normalizeSessionLabel,
  restoreNaming,
} from '../agents/session-agent-identity';
import type { NativeNameSync, SessionNamingState } from '../contracts/agent-identity';
import type { SessionAutoResume } from '../contracts/scheduler';
import { folderKey } from '../files/folder-key';
import type {
  BriefState,
  PendingParent,
  Session,
  SessionCommand,
  SessionOpener,
  SessionStatus,
} from '../types';
import { COMMAND_AGENT_ID, effectiveDef } from './session-command';
import { iconKindFromText } from './session-icon';
import { sessionNameFromPath } from './session-name';
import { resolveTitleSync } from './session-title';

export type ReparentResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'invalid_selection' | 'agent_ended' | 'parent_ended' | 'cycle' | 'no_access';
    }
  /** These work for a parent and stay until someone says when. The others have moved. */
  | { ok: false; reason: 'busy'; busy: string[] };

export interface SessionCreateOpts {
  name?: string;
  roots?: string[];
  missingRoots?: string[];
  projectId?: string;
  rulesFrom?: Session['rulesFrom'];
  /** Pre-minted via {@link SessionManager.mintId}; the role brief's canonical file is keyed by it. */
  id?: string;
  brief?: BriefState;
  /** Requires agentId === COMMAND_AGENT_ID. */
  command?: SessionCommand;
  openedBy?: SessionOpener;
  lockTitle?: boolean;
  closeWhenDone?: boolean;
  model?: string;
}

function setMissing(s: Session, keys: ReadonlySet<string>) {
  const missing = s.roots.filter((r) => keys.has(folderKey(r)));
  if (missing.length > 0) s.missingRoots = missing;
  else delete s.missingRoots;
}

const missingKeys = (s: Session) => new Set((s.missingRoots ?? []).map(folderKey));

/**
 * Authoritative store of agent sessions. Pure model — it does not spawn
 * terminals (the webview's xterm + the host's PtyHost own the processes, keyed
 * by session id). Persisted via {@link list} / {@link restore}.
 */
export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private listeners: (() => void)[] = [];

  constructor(
    private readonly registry: AgentRegistry,
    private readonly newId: () => string = () => Math.random().toString(36).slice(2),
    private readonly now: () => number = () => Date.now(),
  ) {}

  onChange(cb: () => void) {
    this.listeners.push(cb);
    return { dispose: () => (this.listeners = this.listeners.filter((l) => l !== cb)) };
  }

  private emit() {
    this.listeners.forEach((l) => {
      l();
    });
  }

  /** An id no live session holds. */
  mintId(): string {
    let id = this.newId();
    while (this.sessions.has(id)) id = this.newId();
    return id;
  }

  create(agentId: string, home: string, opts: SessionCreateOpts = {}): Session {
    const { name, projectId } = opts;
    if (opts.command && agentId !== COMMAND_AGENT_ID)
      throw new Error(`command requires agent ${COMMAND_AGENT_ID}`);
    const def = effectiveDef({ agentId, command: opts.command }, this.registry);
    if (!def) throw new Error(`Unknown agent: ${agentId}`);
    const id = opts.id ?? this.newId();
    if (this.sessions.has(id)) throw new Error(`Session id in use: ${id}`);
    const ts = this.now();
    const session: Session = {
      id,
      // Default name is the folder basename only — no agent suffix or counter.
      name: (name && normalizeSessionLabel(name)) || sessionNameFromPath(home),
      agentId,
      home,
      roots: [...(opts.roots ?? [])],
      status: 'running',
      createdAt: ts,
      lastActiveAt: ts,
      ...(projectId ? { projectId } : {}),
      ...(opts.rulesFrom !== undefined ? { rulesFrom: opts.rulesFrom } : {}),
      ...(opts.brief ? { brief: opts.brief } : {}),
      ...(opts.command
        ? { command: { command: opts.command.command, args: [...opts.command.args] } }
        : {}),
      ...(opts.openedBy ? { openedBy: { ...opts.openedBy } } : {}),
      ...(opts.lockTitle ? { titleLocked: true } : {}),
      ...(opts.closeWhenDone ? { closeWhenDone: true } : {}),
      ...(opts.model !== undefined ? { model: opts.model } : {}),
    };
    session.namingState = initialNaming(session, Boolean(name || opts.lockTitle));
    setMissing(session, new Set((opts.missingRoots ?? []).map(folderKey)));
    this.sessions.set(id, session);
    this.emit();
    return session;
  }

  /**
   * Mark a session as active now (cheap signal: terminal start / user input).
   * `minIntervalMs` coalesces high-frequency callers (e.g. per-keystroke input):
   * if the last bump was within the window, it's skipped so we don't persist +
   * broadcast on every character. Relative-time granularity is minutes, so
   * sub-minute precision is invisible anyway. Pass 0 (default) to always bump.
   */
  touch(id: string, minIntervalMs = 0) {
    const s = this.sessions.get(id);
    if (!s) return;
    const ts = this.now();
    if (minIntervalMs > 0 && ts - s.lastActiveAt < minIntervalMs) return;
    s.lastActiveAt = ts;
    this.emit();
  }

  /** Reorder sessions to match `orderedIds` (unknown ids ignored, missing appended). */
  reorder(orderedIds: string[]) {
    const ordered = new Map<string, Session>();
    for (const id of orderedIds) {
      const s = this.sessions.get(id);
      if (s) ordered.set(id, s);
    }
    for (const [id, s] of this.sessions) if (!ordered.has(id)) ordered.set(id, s);
    this.sessions.clear();
    for (const [id, s] of ordered) this.sessions.set(id, s);
    this.emit();
  }

  /** Clone an existing session (same agent + folder), as a new running session. */
  duplicate(id: string, opts: { id?: string; brief?: BriefState } = {}): Session | undefined {
    const src = this.sessions.get(id);
    if (!src) return undefined;
    return this.create(src.agentId, src.home, {
      name: `${src.name} (copy)`,
      roots: src.roots,
      missingRoots: src.missingRoots,
      projectId: src.projectId,
      rulesFrom: src.rulesFrom,
      // Tool policy, overrides and openedBy are deliberately not copied (control-tools spec §3.1).
      ...(src.command ? { command: src.command } : {}),
      ...(src.model !== undefined ? { model: src.model } : {}),
      ...(opts.id !== undefined ? { id: opts.id } : {}),
      ...(opts.brief ? { brief: opts.brief } : {}),
    });
  }

  /** undefined deletes the key. */
  setBrief(id: string, brief: BriefState | undefined): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    if (s.brief === brief) return true;
    if (brief === undefined) delete s.brief;
    else s.brief = brief;
    this.emit();
    return true;
  }

  // The folder mutations below take already-validated input (apps/engine/sessions/session-ops.ts validates).
  addRoot(id: string, stored: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    s.roots.push(stored);
    this.emit();
    return true;
  }

  removeRoot(id: string, key: string): boolean {
    const s = this.sessions.get(id);
    const i = s ? s.roots.findIndex((r) => folderKey(r) === key) : -1;
    if (!s || i < 0) return false;
    const missing = missingKeys(s);
    s.roots.splice(i, 1);
    setMissing(s, missing);
    this.emit();
    return true;
  }

  replaceRoot(id: string, oldKey: string, stored: string): boolean {
    const s = this.sessions.get(id);
    const i = s ? s.roots.findIndex((r) => folderKey(r) === oldKey) : -1;
    if (!s || i < 0) return false;
    const missing = missingKeys(s);
    missing.delete(oldKey);
    s.roots[i] = stored;
    setMissing(s, missing);
    this.emit();
    return true;
  }

  /** See mf-model plan Contracts "SessionManager" for how the missing flags travel. */
  setHome(id: string, stored: string, keepOldHome: boolean): boolean {
    const s = this.sessions.get(id);
    const key = folderKey(stored);
    if (!s || folderKey(s.home) === key) return false;
    const missing = missingKeys(s);
    const oldHome = s.home;
    const oldHomeMissing = s.homeMissing === true;
    const i = s.roots.findIndex((r) => folderKey(r) === key);
    if (i >= 0) s.roots.splice(i, 1);
    if (i >= 0 && missing.has(key)) s.homeMissing = true;
    else delete s.homeMissing;
    missing.delete(key);
    if (keepOldHome) {
      s.roots.push(oldHome);
      if (oldHomeMissing) missing.add(folderKey(oldHome));
    }
    s.home = stored;
    setMissing(s, missing);
    this.emit();
    return true;
  }

  setProject(id: string, projectId: string | undefined): boolean {
    const s = this.sessions.get(id);
    if (!s || s.projectId === projectId) return false;
    if (projectId) s.projectId = projectId;
    else delete s.projectId;
    this.emit();
    return true;
  }

  setLocalRepoPin(id: string, root: string | undefined, persist: () => void): void {
    const session = this.sessions.get(id);
    if (!session || session.localRepoPin === root) return;
    const previous = session.localRepoPin;
    if (root === undefined) delete session.localRepoPin;
    else session.localRepoPin = root;
    try {
      persist();
    } catch (error) {
      if (previous === undefined) delete session.localRepoPin;
      else session.localRepoPin = previous;
      throw error;
    }
    this.emit();
  }

  /** `undefined` once the rules of its own space hold in full. */
  setRulesFrom(id: string, from: string | null | undefined): void {
    const s = this.sessions.get(id);
    if (!s || s.rulesFrom === from) return;
    if (from === undefined) delete s.rulesFrom;
    else s.rulesFrom = from;
    this.emit();
  }

  clearProject(projectId: string): number {
    let n = 0;
    for (const s of this.sessions.values()) {
      if (s.projectId !== projectId) continue;
      delete s.projectId;
      n++;
    }
    if (n > 0) this.emit();
    return n;
  }

  /** A health result measured against an earlier home leaves `homeMissing` alone (S2). */
  setFolderHealth(
    id: string,
    h: { homeKey: string; missingRoots: string[]; homeMissing: boolean },
  ): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    const before = JSON.stringify([s.missingRoots, s.homeMissing]);
    setMissing(s, new Set(h.missingRoots.map(folderKey)));
    if (h.homeKey === folderKey(s.home)) {
      if (h.homeMissing) s.homeMissing = true;
      else delete s.homeMissing;
    }
    if (JSON.stringify([s.missingRoots, s.homeMissing]) === before) return false;
    this.emit();
    return true;
  }

  /** Load persisted sessions as stale (their terminals are gone after reload). */
  restore(sessions: Session[]) {
    for (const s of sessions) {
      // Back-compat: sessions persisted before lastActiveAt/createdAt existed.
      const createdAt = s.createdAt ?? this.now();
      const lastActiveAt = s.lastActiveAt ?? createdAt;
      const namingState = restoreNaming(s);
      this.sessions.set(s.id, {
        ...s,
        name: namingState.name,
        namingState,
        status: 'stale',
        createdAt,
        lastActiveAt,
      });
    }
    this.emit();
  }

  rename(id: string, name: string, native = false, persist?: () => void): boolean {
    const s = this.sessions.get(id);
    const label = normalizeSessionLabel(name);
    if (!s || !label) return false;
    const state = s.namingState ?? restoreNaming(s);
    if (native && (state.naming !== 'coupled' || state.name === label)) return false;
    const next: SessionNamingState =
      state.naming === 'coupled'
        ? {
            ...state,
            name: label,
            revision: state.revision + 1,
            nativeSync: { status: native ? 'synced' : 'pending' },
          }
        : { ...state, name: label, revision: state.revision + 1, followTerminalTitle: false };
    this.updateNaming(s, next, persist);
    return true;
  }

  setNativeSync(id: string, revision: number, nativeSync: NativeNameSync): void {
    const s = this.sessions.get(id);
    const state = s?.namingState;
    if (!s || state?.naming !== 'coupled' || state.revision !== revision) return;
    this.updateNaming(s, { ...state, nativeSync });
  }

  private updateNaming(s: Session, next: SessionNamingState, persist?: () => void): void {
    const previous = s.namingState ?? restoreNaming(s);
    s.name = next.name;
    s.namingState = next;
    try {
      persist?.();
    } catch (error) {
      s.name = previous.name;
      s.namingState = previous;
      throw error;
    }
    this.emit();
  }

  /**
   * Set or clear a user-chosen Lucide icon override for a session (D3). Pass a
   * Lucide icon name (kebab-case) to set the override, or `null`/`undefined` to
   * clear it and fall back to appIcon / agent-derived icon.
   */
  setIconOverride(id: string, icon: string | null | undefined) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (icon) {
      s.iconOverride = icon;
    } else {
      delete s.iconOverride;
    }
    this.emit();
  }

  setMcp(id: string, patch: Partial<Pick<Session, 'mcpHandle' | 'mcpNoticesPaused'>>): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    if ('mcpHandle' in patch) s.mcpHandle = patch.mcpHandle;
    if ('mcpNoticesPaused' in patch) s.mcpNoticesPaused = patch.mcpNoticesPaused;
    this.emit();
    return true;
  }

  /** `inherit` removes the override; false for an unknown id. */
  setAutoResume(id: string, mode: SessionAutoResume): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    if ((s.autoResume ?? 'inherit') === mode) return true;
    if (mode === 'inherit') delete s.autoResume;
    else s.autoResume = mode;
    this.emit();
    return true;
  }

  // see spec 2026-11-07-flexible-agent-contracts §3.2.1
  applyTitle(id: string, title: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    let changed = false;
    const naming = s.namingState;
    const next =
      naming?.naming === 'decoupled' && naming.followTerminalTitle
        ? resolveTitleSync(s, title)
        : null;
    if (next && naming?.naming === 'decoupled') {
      s.name = next;
      s.namingState = { ...naming, name: next, revision: naming.revision + 1 };
      changed = true;
    }
    // Sticky icon: if the title names a known app (e.g. `claude` running inside a
    // plain shell), adopt that glyph and keep it even after a later /rename.
    const kind = iconKindFromText(title);
    if (kind && s.appIcon !== kind) {
      s.appIcon = kind;
      changed = true;
    }
    if (changed) this.emit();
  }

  setStatus(id: string, status: SessionStatus) {
    const s = this.sessions.get(id);
    if (s && s.status !== status) {
      s.status = status;
      this.emit();
    }
  }

  /**
   * Update the session's live working directory (E2a). Only emits when the cwd
   * actually changes; does NOT touch home (the stable group key).
   */
  setCwd(id: string, cwd: string) {
    const s = this.sessions.get(id);
    if (s && s.cwd !== cwd) {
      s.cwd = cwd;
      this.emit();
    }
  }

  /** Only writes. apps/engine/sessions/parent-moves.ts decides whether a move may be made. */
  setParent(id: string, parentId: string | null, byOther = false) {
    const s = this.sessions.get(id);
    if (!s || (s.treeParentId === parentId && !!s.parentByOther === byOther)) return;
    s.treeParentId = parentId;
    if (byOther) s.parentByOther = true;
    else delete s.parentByOther;
    this.emit();
  }

  setLocalOpener(id: string, openerId: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    s.openedBy = {
      handle: this.sessions.get(openerId)?.mcpHandle ?? openerId,
      sessionId: openerId,
    };
    this.emit();
  }

  setPendingParent(ids: readonly string[], pending: PendingParent | undefined) {
    let changed = false;
    for (const id of ids) {
      const s = this.sessions.get(id);
      if (!s || (!pending && !s.pendingParent)) continue;
      if (pending) s.pendingParent = pending;
      else delete s.pendingParent;
      changed = true;
    }
    if (changed) this.emit();
  }

  remove(id: string) {
    if (this.sessions.delete(id)) this.emit();
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  list(): Session[] {
    return [...this.sessions.values()];
  }
}
