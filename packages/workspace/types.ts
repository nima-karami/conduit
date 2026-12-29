import type { PolicyLayer } from './conduit-mcp/tool-policy';
import type {
  ConversationReference,
  ConversationResumeRefusal,
  SessionNamingState,
} from './contracts/agent-identity';
import type { NativeLaunchFailure } from './contracts/native-launch';
import type { SessionRuntime } from './contracts/session-identity';
import type { RepoInfo } from './source-control/repo-scan';

export type CwdStrategy = 'workspaceFolder' | 'gitWorktree' | 'prompt';

/** An in-progress git operation detected by a gitdir marker file (cheap fs.access). */
export type GitOperation = 'rebase' | 'merge' | 'cherry-pick' | 'revert' | 'bisect';

/**
 * Git context for a terminal session's active cwd, derived host-side (packages/workspace/source-control/git-info.ts)
 * and pushed to the renderer on the existing `state` broadcast. Runtime-only: NEVER
 * persisted to sessions.json (mirrors how `cwd` is runtime-derived). The host
 * constructor enforces the type-level invariants the renderer relies on:
 *   kind==='branch'   ⇒ branch defined
 *   kind==='detached' ⇒ sha defined
 *   isWorktree===true ⇒ worktreeName defined
 *   kind==='bare'     ⇒ branch/sha/dirty/operation all undefined
 */
export interface GitInfo {
  kind: 'branch' | 'detached' | 'bare' | 'none';
  branch?: string; // present when kind === 'branch' (incl. unborn)
  unborn?: boolean; // kind === 'branch' but HEAD has no commit yet (fresh init)
  sha?: string; // short SHA (7), present when kind === 'detached'
  isWorktree?: boolean; // true when cwd is a *linked* worktree (not the main tree)
  worktreeName?: string; // display label for the worktree dir, when isWorktree
  dirty?: boolean; // working tree has any change (porcelain non-empty)
  operation?: GitOperation; // in-progress op, if any
}

export interface AgentDefinition {
  id: string;
  label: string;
  command: string;
  args: string[];
  icon: string; // VS Code ThemeIcon id
  color: string; // VS Code ThemeColor id
  cwdStrategy: CwdStrategy;
  /** Optional facts about the CLI that Conduit can't infer from its command (agents.json). */
  capabilities?: AgentCapabilities;
}

export interface AgentCapabilities {
  /** The flag the CLI takes its model name after (flexible-agent-contracts §4.4). */
  model_flag?: string;
}

/** Where a registry entry came from, as list_agents reports it. */
export type AgentSource = 'profile' | 'launcher' | 'detected' | 'shell';

export type SessionStatus = 'running' | 'exited' | 'stale';

/**
 * The glyph shown on a session, derived from what the session runs. Metadata-based
 * (agent spec or the terminal-reported title) — never live process-tree inspection
 * (fragile on Windows; see docs/specs/archive/2026-06-11-runtime-icon.md).
 */
export type SessionIconKind =
  | 'claude'
  | 'powershell'
  | 'terminal'
  | 'codex'
  | 'opencode'
  | 'cursor'
  | 'gemini'
  | 'agent';

/** Why a session needs the human now; see docs/specs/archive/2026-11-02-sidebar-agent-tree.md §4. */
export type AttentionReason = 'blocked' | 'bell' | 'stuck' | null;

export interface AgentStatusText {
  text: string;
  more?: number;
}

export interface AgentStatusFacts {
  statusText?: AgentStatusText;
  blockedStatusText?: AgentStatusText;
  finishedMessage?: AgentStatusText;
}

/** The server's runtime attention facts (ServerAttention); never persisted. */
export interface SessionAttentionFacts extends AgentStatusFacts {
  attentionReason: AttentionReason;
  /**
   * The server started while this terminal was running, and can't tell yet whether it is at work: `busy` and the reason
   * say nothing then. An older server never says so.
   */
  activityUnknown?: true;
  /** Why a `stuck` session needs the human, in the words the sidebar shows. Absent otherwise. */
  stuckReason?: string;
  /** Qualifying run ends this server lifetime; monotonic per session until it is forgotten. */
  completions: number;
}

export interface Project {
  id: string;
  name: string;
  order: number;
  sharedIds?: string[];
  held?: { by: string };
  /** The Cloud's id of this space. Missing while signed out, or for whoever may not see it. */
  space?: string;
  /** A space of mine that other people have too. */
  shared?: boolean;
}

export type BriefState = 'pending' | 'sent';
export type AgentBriefSource = { kind: 'text'; text: string } | { kind: 'file'; path: string }; // path absolute
export type BriefRequest =
  | { kind: 'agent' }
  | { kind: 'none' }
  | { kind: 'text'; text: string }
  | { kind: 'file'; path: string };
export type BriefError = 'brief-unreadable' | 'brief-too-large' | 'brief-invalid' | 'brief-io';
/** argv for an `open_terminal` session; never a shell string (spec 2026-10-27-conduit-mcp-control-tools A2). */
export interface SessionCommand {
  command: string;
  args: string[];
}
/**
 * Both kept because handles can be reused (spec 2026-10-27-conduit-mcp-control-tools §3.3). A remote
 * lead has no session here, so its opener carries the machine instead; see
 * docs/plans/2026-11-16-remote-ssh-routed-tools.plan.md, decision 3
 */
export type SessionOpener =
  | { handle: string; sessionId: string; machineId?: undefined }
  | { handle: string; machineId: string; sessionId?: undefined };

/** A move that waits until the agent has finished. `ended`: that parent went first, so it won't happen. */
export interface PendingParent {
  parentId: string | null;
  ended?: true;
  /** See `Session.parentByOther`. */
  byOther?: true;
}

export interface Session extends AgentStatusFacts {
  id: string;
  name: string;
  namingState?: SessionNamingState;
  conversationRef?: ConversationReference;
  namingUnavailableReason?: string;
  startedNewConversation?: true;
  agentId: string;
  home: string; // absolute folder used as group key + cwd
  roots: string[]; // attached folders only: never home's key, folderKey-unique, add order
  projectId?: string; // absent = standalone
  /**
   * Moved on the Dashboard while nobody could be asked here: the space (null for none) whose rules still hold where
   * those of `projectId` allow more. Gone once the owner agreed. Persisted.
   */
  rulesFrom?: string | null;
  missingRoots?: string[]; // runtime-only, ⊆ roots in roots order, absent when empty
  homeMissing?: boolean; // runtime-only, absent when false
  worktree?: string; // optional worktree label
  status: SessionStatus;
  createdAt: number; // epoch ms, set on creation
  lastActiveAt: number; // epoch ms, set on creation, bumped on activity (term start/input)
  busy?: boolean; // produced output within the busy window (runtime-only, host-derived)
  needsAttention?: boolean; // finished a task while unfocused (runtime-only, host-derived)
  // Completed at least one busy->idle transition this run: something actually RAN here.
  // Half of the Review-state test (conductor decision D15); the other half is a dirty
  // active repo. Runtime-only, host-derived; never persisted.
  completedRun?: boolean;
  /** Runtime-only server fact; an absent value on a legacy record reads as null. */
  attentionReason?: AttentionReason;
  /** Runtime-only: the words for a `stuck` attentionReason. Never persisted. */
  stuckReason?: string;
  /** Runtime-only server fact; an absent value on a legacy record reads as 0. */
  completions?: number;
  // Sticky icon kind detected from the terminal title (e.g. running `claude` inside a
  // plain shell sets a Claude title → Claude glyph). Once set it persists across a
  // later /rename. Absent → fall back to the agent-metadata icon (iconForAgent).
  appIcon?: SessionIconKind;
  // User-set icon override: a Lucide icon name in kebab-case (e.g. "rocket"). When
  // present it takes top priority over appIcon and the agent-derived icon (D3).
  // Persisted in sessions.json via the existing spread in persistence.ts (parseSessions
  // spreads ...s so all fields round-trip). Cleared by setting to undefined.
  iconOverride?: string;
  // Conduit MCP handle (`claude-1`): assigned at the first launch with a messaging adapter and
  // never reused (docs/specs/archive/2026-10-25-conduit-mcp-server.md §3.1). Persisted.
  mcpHandle?: string;
  // The human paused message notices for this session (spec §5). Persisted.
  mcpNoticesPaused?: boolean;
  /** Role brief state (docs/specs/archive/2026-10-26-conduit-role-brief.md §2.3). Persisted. */
  brief?: BriefState;
  /** Session layer, per field; never copied by create/duplicate (spec 2026-10-30-conduit-mcp-tool-policy §3.1). Persisted. */
  mcpToolPolicy?: PolicyLayer;
  /** Only when agentId === COMMAND_AGENT_ID (packages/workspace/sessions/session-command.ts). Persisted. */
  command?: SessionCommand;
  /** Preserve a label supplied by an MCP opener across terminal title changes. Persisted. */
  titleLocked?: boolean;
  /** The MCP caller that opened this session. History: for who directs it now, use `parentOf`. Persisted. */
  openedBy?: SessionOpener;
  /** The parent a person gave it, qualified when on another machine; null is none, absent is the opener. */
  treeParentId?: string | null;
  pendingParent?: PendingParent;
  /** Someone else than this machine's owner chose treeParentId, so that parent may not close it as its lead. */
  parentByOther?: true;
  /** Opened with close_when_done: closes once its program exits. Persisted. */
  closeWhenDone?: boolean;
  /** The model the agent's CLI runs with, from open_session (CON-148); effectiveDef adds its flag. Persisted. */
  model?: string;
  /** Per-session auto-resume override; absent = inherit the global setting (spec 2026-11-13-scheduler-auto-resume §3). Persisted. */
  autoResume?: 'on' | 'off';
  /** live working dir (cd-tracked); falls back to home */
  cwd?: string;
  /** Runtime-only (stripped by serializeSessions). Keyed by RepoInfo.root exactly as in `repos`.
   *  A failed interrogation is stored as { kind: 'none' }. Absent until the first refresh. */
  repoGit?: Record<string, GitInfo>;
  /**
   * Repos detected across home and present roots, tagged (mf-model spec; multi-repo awareness:
   * docs/specs/archive/2026-06-25-multi-repo-awareness.md). Runtime-only, host-derived
   * (packages/workspace/source-control/repo-scan.ts); rides the `state` broadcast like `repoGit`. NEVER persisted.
   */
  repos?: RepoInfo[];
  /** Effective active repo root (packages/workspace/workbench/active-repo.ts). Runtime-only. */
  activeRepoRoot?: string;
  /** True when activeRepoRoot is held by a manual pick. Runtime-only. */
  repoPinned?: boolean;
  /** Manual pin target; cleared by unpin. Internal/runtime-only (renderer reads repoPinned). */
  pinnedRepoRoot?: string;
  /** The engine remembers the local window's choice across restarts. */
  localRepoPin?: string;
  /** Last auto-follow target (cd / file focus / explorer click). Internal/runtime-only. */
  autoRepoRoot?: string;
  /** Runtime-only postState decoration (mf-live-edits spec §2.1); absent when nothing drifted. */
  agentScope?: AgentScopeView;
  /** Runtime-only postState decoration: bumped by `session:restart` on a live child so the
   *  terminal pane remounts (mf-live-edits spec §2.4 R2). */
  restartSeq?: number;
  /** Runtime-only postState decoration: the last `term:start` was refused, and why (mf-live-edits
   *  spec §2.6). Cleared by a successful spawn, dispose, or a launcher change. */
  startRefusal?: StartRefusal;
  /** Runtime-only, from the server (C2 SessionView): the launch generation and spawn state. */
  runtime?: SessionRuntime;
}

/** A missing home is `homeMissing`; this is the other reason a start is refused. */
export type StartRefusal =
  | ConversationResumeRefusal
  | { reason: 'unresolvable'; command: string }
  | { reason: 'native_permissions'; problem: NativeLaunchFailure };

/** `typeable` ⊆ `unseen`, in unseen order (mf-live-edits spec §2.1). */
export interface AgentScopeView {
  unseen: string[];
  stillSeen: string[];
  typeable: string[];
  /** Pasted into claude's input, not yet answered by claude; ∈ unseen (spec §2.3). */
  pasted?: string;
}

export interface SpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}
