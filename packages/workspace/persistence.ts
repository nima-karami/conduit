import { restoreNaming, validConversationRef } from './agents/session-agent-identity';
import {
  coercePolicyLayer,
  migrateToolOverrides,
  type PolicyLayer,
  TOOL_NAMES,
  withPolicyPatch,
} from './conduit-mcp/tool-policy';
import { split } from './contracts/machine-id';
import { judgePersistedVersion } from './contracts/session-identity';
import { folderKey } from './files/folder-key';
import type { HostToWebview, PersistedDoc } from './protocol';
import { coerceModel, coerceOpenedBy, coerceSessionCommand } from './sessions/session-command';
import type { Session } from './types';

const VERSION = 1;

/**
 * The old v0.50 key overlays the new one: only v0.50 writes it, so a file holding both was edited
 * by v0.50 last (spec 2026-10-30-conduit-mcp-tool-policy §3.1).
 */
function sessionPolicyOf(policy: unknown, legacy: unknown): PolicyLayer | undefined {
  let layer = coercePolicyLayer(policy);
  const old = migrateToolOverrides(legacy);
  for (const t of TOOL_NAMES) {
    const fields = old?.[t];
    if (fields) layer = withPolicyPatch(layer, t, fields);
  }
  return layer;
}

export function serializeSessions(sessions: Session[]): string {
  // `repoGit`, `completedRun`, the repo-* fields and the missing-folder marks are
  // runtime-derived (the host re-interrogates/re-scans on every cwd change and re-checks folders
  // on restore); persisting them would write a stale
  // snapshot that lies until the first refresh. Strip them all.
  const persisted = sessions.map(
    ({
      repoGit: _repoGit,
      repos: _repos,
      activeRepoRoot: _activeRepoRoot,
      repoPinned: _repoPinned,
      pinnedRepoRoot: _pinnedRepoRoot,
      autoRepoRoot: _autoRepoRoot,
      completedRun: _completedRun,
      attentionReason: _attentionReason,
      stuckReason: _stuckReason,
      completions: _completions,
      episode: _episode,
      seenCompletions: _seenCompletions,
      statusText: _statusText,
      blockedStatusText: _blockedStatusText,
      finishedMessage: _finishedMessage,
      missingRoots: _missingRoots,
      homeMissing: _homeMissing,
      agentScope: _agentScope,
      restartSeq: _restartSeq,
      startRefusal: _startRefusal,
      namingUnavailableReason: _namingUnavailableReason,
      startedNewConversation: _startedNewConversation,
      ...rest
    }) => ({ ...rest, projectPath: rest.home }), // downgrade mirror; see mf-model spec §2.3
  );
  return JSON.stringify({ version: VERSION, sessions: persisted });
}

export type SessionsParse =
  | { kind: 'empty' }
  | { kind: 'newer' }
  | { kind: 'ok'; sessions: Session[]; legacyIds: string[]; dropped: number };

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== '';

function coerceRoots(raw: unknown, home: string): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set([folderKey(home)]);
  const roots: string[] = [];
  for (const r of raw) {
    if (!nonEmpty(r) || seen.has(folderKey(r))) continue;
    seen.add(folderKey(r));
    roots.push(r);
  }
  return roots;
}

/** See mf-model spec §2.3 "Parse (sessions)". A legacy entry is one without a `home`. */
export function parseSessions(blob: string | undefined): SessionsParse {
  if (!blob) return { kind: 'empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob);
  } catch {
    return { kind: 'empty' };
  }
  const { version, sessions: entries } = (parsed ?? {}) as {
    version?: unknown;
    sessions?: unknown;
  };
  if (judgePersistedVersion('sessions.json', version) === 'newer') return { kind: 'newer' };
  if (version !== VERSION || !Array.isArray(entries)) return { kind: 'empty' };

  const sessions: Session[] = [];
  const legacyIds: string[] = [];
  let dropped = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      dropped++;
      continue;
    }
    const {
      home: rawHome,
      projectPath,
      roots,
      projectId,
      // v0.50 per-session switches: read once for the migration below, never written back.
      mcpToolOverrides: legacyToolOverrides,
      // Server runtime facts: a restored record starts without them, whatever the file says.
      attentionReason: _attentionReason,
      stuckReason: _stuckReason,
      completions: _completions,
      episode: _episode,
      seenCompletions: _seenCompletions,
      statusText: _statusText,
      blockedStatusText: _blockedStatusText,
      finishedMessage: _finishedMessage,
      namingUnavailableReason: _namingUnavailableReason,
      startedNewConversation: _startedNewConversation,
      // The icon a person could choose until 0.85: ignored, so the next save drops it.
      iconOverride: _iconOverride,
      ...rest
    } = entry as Record<string, unknown>;
    const legacy = !nonEmpty(rawHome);
    const home = legacy ? projectPath : rawHome;
    if (!nonEmpty(home)) {
      dropped++;
      continue;
    }
    // The id keys every per-session file on disk, so an entry without one is unusable.
    if (!nonEmpty(rest.id)) {
      dropped++;
      continue;
    }
    const s = rest as Omit<Session, 'home' | 'roots' | 'projectId'>;
    // Back-compat: blobs written before lastActiveAt/createdAt existed.
    const createdAt = s.createdAt ?? Date.now();
    if (s.brief !== 'pending' && s.brief !== 'sent') delete s.brief;
    if (s.autoResume !== 'on' && s.autoResume !== 'off') delete s.autoResume;
    if (s.titleLocked !== true) delete s.titleLocked;
    if (s.rulesFrom !== null && !nonEmpty(s.rulesFrom)) delete s.rulesFrom;
    if (!nonEmpty(s.localRepoPin)) delete s.localRepoPin;
    // A command session whose command fails coercion is kept and refused at spawn (control-tools plan T1.3).
    const mcpToolPolicy = sessionPolicyOf(s.mcpToolPolicy, legacyToolOverrides);
    const openedBy = coerceOpenedBy(s.openedBy);
    const command = coerceSessionCommand(s.command);
    // A model that fails coercion is dropped: the session relaunches with its agent's default.
    const model = coerceModel(s.model);
    delete s.mcpToolPolicy;
    delete s.openedBy;
    if (s.treeParentId !== null && !nonEmpty(s.treeParentId)) delete s.treeParentId;
    const waiting = s.pendingParent?.parentId;
    if (waiting !== null && !nonEmpty(waiting)) delete s.pendingParent;
    // Whatever else stands there, it was marked: the safe reading.
    if (s.parentByOther) s.parentByOther = true;
    else delete s.parentByOther;
    delete s.command;
    delete s.model;
    if (!validConversationRef(s.conversationRef)) delete s.conversationRef;
    const namingState = restoreNaming({ ...s, home, roots: [] });
    sessions.push({
      ...s,
      name: namingState.name,
      namingState,
      ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
      ...(openedBy ? { openedBy } : {}),
      ...(command ? { command } : {}),
      ...(model ? { model } : {}),
      home,
      roots: coerceRoots(roots, home),
      ...(typeof projectId === 'string' ? { projectId } : {}),
      status: 'stale',
      createdAt,
      lastActiveAt: s.lastActiveAt ?? createdAt,
    });
    if (legacy) legacyIds.push(s.id);
  }
  return { kind: 'ok', sessions, legacyIds, dropped };
}

// Editor tabs persist to a SIBLING docs.json (not inside sessions.json) so a corrupt tab blob
// can never break session restore (ADR-style isolation; spec §3.2 D3). Versioned: an absent or
// older blob parses to [] ⇒ "no tabs", exactly like restoreSessions degrades.
const DOCS_VERSION = 1;

export function serializeDocs(docs: PersistedDoc[]): string {
  return JSON.stringify({ version: DOCS_VERSION, docs });
}

// A present-but-unknown diffScope drops the entry rather than widening it to unscoped, which
// would show different content under the same title (spec 2026-09-22-scoped-diff-tabs §3).
function isRestorableDoc(d: unknown): d is PersistedDoc {
  if (!d || typeof d !== 'object') return false;
  const { kind, path, sessionId, diffScope, group } = d as PersistedDoc;
  if (typeof path !== 'string' || typeof sessionId !== 'string') return false;
  // A web page comes back only for an agent on another machine, which opened it there.
  const remotePage = kind === 'web' && split(sessionId).machine !== null;
  if (kind !== 'file' && kind !== 'diff' && !remotePage) return false;
  if (group !== undefined && group !== 2) return false;
  return (
    diffScope === undefined ||
    (kind === 'diff' && (diffScope === 'staged' || diffScope === 'unstaged'))
  );
}

// A bad `focus` costs the tab its active group, never the tab itself.
function withoutBadFocus(d: unknown): unknown {
  if (!d || typeof d !== 'object' || !('focus' in d) || d.focus === true) return d;
  const { focus: _, ...rest } = d;
  return rest;
}

/**
 * The host's answer to every `ready`, sent even when there is nothing to restore: the renderer uses
 * only its load's first answer (webview/restore-gate.ts), so a missing one lets a later `ready`
 * restore over the open tabs. Gated like session restore, off ⇒ no tabs (spec §3.3 D5).
 */
export function restoreDocsReply(opts: {
  restoreSessions: boolean;
  reopened: boolean;
  lastDocs: PersistedDoc[];
}): Extract<HostToWebview, { type: 'restoreDocs' }> {
  return {
    type: 'restoreDocs',
    docs: opts.restoreSessions || opts.reopened ? opts.lastDocs : [],
  };
}

export function parseDocs(blob: string | undefined): PersistedDoc[] {
  if (!blob) return [];
  try {
    const parsed = JSON.parse(blob);
    if (!parsed || parsed.version !== DOCS_VERSION || !Array.isArray(parsed.docs)) return [];
    return parsed.docs.map(withoutBadFocus).filter(isRestorableDoc);
  } catch {
    return [];
  }
}
