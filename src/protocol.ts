import type { AgentScopeReason } from './add-dir-delivery';
import type { ArchDoc } from './architecture';
import type { BoardData, Stage } from './board';
import type { ActivityLookup } from './conduit-mcp/activity-log';
import type { ActivityPage, ActivityQuery } from './conduit-mcp/activity-query';
import type { AgentCli } from './conduit-mcp/install-types';
import type {
  Assignment,
  AssignmentPoint,
  GrantLifecycleResult,
  LocalPolicyEdit,
  LocalPolicyReviewResult,
  PermissionAnswer,
  PolicyEditResult,
  PreviewDraft,
  PreviewIntent,
  PreviewResult,
  Profile,
  ProfileId,
  ReplayResult,
} from './conduit-mcp/policy-types';
import type {
  AnswerInput,
  OwnerPermissionCursor,
  OwnerPermissionPage,
  RequestAnswerResult,
} from './conduit-mcp/request-types';
import type { PolicySource, ToolName } from './conduit-mcp/tool-policy';
import type { Handle, MessageKind, Priority, ToolErrorCode } from './conduit-mcp/types';
import type {
  AskAnswer,
  AskClosedOutcome,
  AskSummary,
  McpAttachmentPayload,
  McpSendResult,
  McpThreadView,
  McpUiAction,
  McpUiState,
  RemotePolicyEdit,
} from './conduit-mcp/ui-types';
import type { SearchFileResult, SearchQuery, TruncatedBy } from './content-search';
import type { ResolveConversationResume } from './contracts/agent-identity';
import type { DisplayFacts } from './contracts/frames';
import type { LibraryUiState } from './contracts/library';
import type { AgentOp, GitOp, GitReqArgs, GitResult, LinkFrame } from './contracts/link-protocol';
import type { MenuCommand, MenuState } from './contracts/mac-shell';
import type { AgentSetupStep, MachineActionResult, MachineMode } from './contracts/machines';
import type { CodexPostureView } from './contracts/native-launch';
import type { NetworkState } from './contracts/network-state';
import type { Job, LimitEpisode } from './contracts/scheduler';
import type {
  RemoteAgentReply,
  RuntimeHealth,
  ServerMethods,
  ServerSettings,
} from './contracts/server-protocol';
import type { SizeOwnerState } from './contracts/terminal-size';
import type { DroppedRoot, SessionOpReason as FolderSessionOpReason } from './folder-validation';
import type { GitFailure } from './git-exec';
import type { RefEndpoint } from './git-range';
import type { LauncherDTO } from './launchers';
import type { LogLevel } from './logging';
import type { LspServerStatus, LspTrustState } from './lsp-protocol';
import type { OsOpenPicker, OsOpenWindow } from './os-open';
import type { DragOutRefusal } from './outgoing-paths';
import type { ResolveRoot } from './path-link-roots';
import type { TokenResolution } from './path-resolve';
import type { PipelineConfig } from './pipeline';
import type { PlacementConfirm, SpaceRuleChange } from './placement';
import type { PlanCommentPatch, PlanCommentsData } from './plan-comments';
import type { PreviewReason } from './preview-url';
import type { QueueSummary } from './queue-summary';
import type { RangePreset } from './range-preset';
import type { RepoTag } from './repo-scan';
import type { ReviewHunk } from './review-hunks';
import type { ReviewMark, ReviewMarksRepo } from './review-marks';
import type { ReviewNote, ReviewNotePatch } from './review-notes';
import type { AppSettings } from './settings';
import type { SidebarUiState } from './sidebar-state';
import type { FireFailure, TimedMessage, TimedMessageInput } from './timed-messages';
import type { TsconfigDTO } from './tsconfig-map';
import type { AgentDefinition, BriefError, BriefRequest, Project, Session } from './types';

export type { DragOutRefusal } from './outgoing-paths';
export type { RepoInfo } from './repo-scan';

export const MAX_CLIPBOARD_PNG_BYTES = 64 * 1024 * 1024;
export const MAX_CLIPBOARD_PNG_PIXELS = 32 * 1024 * 1024;

export type OsClipboardFailure = DragOutRefusal | 'unsupported' | 'failed';

export interface TermGeometry {
  cols: number;
  rows: number;
}

/**
 * How a pane's `term:start` starts its session. `run` spawns one that isn't live; `view` never
 * spawns: an exited session's pane is remounted with its stored output and exit line, so it need
 * not stay mounted to keep them. A live session attaches either way.
 */
export type TermStartMode = 'run' | 'view';

/** The next `length` chars of a replay's data, and the size to write them at (absent: the pane's). */
export interface ReplayRun {
  length: number;
  geometry?: TermGeometry;
}

/** The Windows pseudoconsole this host spawns its PTYs on; absent off Windows. */
export interface WindowsPtyInfo {
  backend: 'conpty';
  buildNumber: number;
}

/**
 * A persisted editor tab, round-tripped renderer → host → docs.json → renderer to restore the
 * open tabs across a restart (gated by the `restoreSessions` setting). Every deterministically-
 * reopenable kind restores: `file`/`diff` (by path), `commit-diff` (a real `<sha> <file>`; a
 * transient `@preview` slot with no pinned target is NOT persisted), `review`/`git-history`
 * (singletons, sentinel path), and `web` (by URL). Caveats: a restored `review` reopens in
 * working-tree mode (`reviewSource` is transient — refs may be gone next launch); a `commit-diff`
 * whose sha no longer exists degrades to the diff view's empty/notice state; a `web` tab reopens
 * its URL without prior page state; no scroll/cursor/view-state is restored (deferred — see
 * docs/plans/2026-06-30-tab-scroll-state-memory.plan.md). `active` marks the owning session's
 * remembered active doc; `preview` restores the VS Code-style preview tab as a preview.
 * See docs/specs/archive/2026-06-27-editor-tab-behavior.md §3.2.
 */
export interface PersistedDoc {
  kind: 'file' | 'diff' | 'commit-diff' | 'review' | 'git-history' | 'web';
  path: string;
  sessionId: string;
  preview?: boolean;
  active?: boolean;
  /** diff docs only; absent = unscoped (HEAD→worktree). */
  diffScope?: DiffTabScope;
  /** The editor group the tab sits in; absent = group 1. */
  group?: 2;
  /** Group 2 was its session's active group; set on that group's active tab only
   *  (split-editor spec §3.3). */
  focus?: true;
}

/** Which side of a file a diff TAB shows. See spec 2026-09-22-scoped-diff-tabs §2. */
export type DiffTabScope = 'staged' | 'unstaged';

export type ChangeKind = 'M' | 'A' | 'D' | 'R' | 'U';

export interface ChangeDTO {
  path: string;
  added: number;
  removed: number;
  kind: ChangeKind;
  /**
   * True when this entry represents the STAGED (index) side of the change, false
   * for the unstaged worktree side (or an untracked file). A file modified in both
   * the index and the worktree (porcelain `MM`) produces two entries — one of each.
   */
  staged: boolean;
  /**
   * The path is UNMERGED — a conflict. Porcelain spells these `UU`/`AA`/`DD`/`AU`/`UA`/
   * `DU`/`UD`, all of which otherwise map to a plain modification. Hunk-level ops have no
   * apply target on a conflicted path (no stage-0 index blob), so the surfaces disable them.
   */
  conflicted?: boolean;
  /** Staged renames and copies only: the source path. Unstaging only `path` would leave the
   *  source's deletion staged, and discarding needs both sides. */
  origPath?: string;
}

/** One detected repo's changes, pinned for downstream readers: docs/specs/archive/2026-09-23-mf-changes.md §3. */
export interface RepoChanges {
  root: string;
  name: string;
  tag: RepoTag;
  sub?: string;
  changes: ChangeDTO[];
  /** added/removed are populated; false = line counts not read yet. */
  lines: boolean;
  /** 0 = never read successfully (docs/plans/2026-10-16-multi-repo-tracking.plan.md, Contracts). */
  refreshedAt: number;
  stale?: true;
  error?: GitFailure;
}

/** Which file index a non-git root is searched through: its repos' git listings plus loose
 *  files ('tracked', the default), or the capped walk that ignores .gitignore ('everything').
 *  A git root has one index either way. See docs/specs/2026-10-16-multi-repo-tracking.md §2. */
export type IndexScope = 'tracked' | 'everything';

/** One repo's entry in a `repoDelta`, as the host-wide repo tracker caches it
 *  (docs/plans/2026-10-16-multi-repo-tracking.plan.md, Contracts). */
export interface RepoSnapshot {
  /** Status-derived, always present once read. */
  changes: ChangeDTO[];
  /** added/removed populated. */
  lines: boolean;
  /** Host Date.now() when the run's status completed. */
  refreshedAt: number;
  /** Last run failed; `changes` are the last good ones. */
  error?: GitFailure;
  /** Set only on snapshots sent from cache while the repo has pending (parked or queued) dirt:
   *  the renderer shows "Updating…" instead of presenting it as current (spec §3). */
  stale?: true;
}

/** Which blob each side of a diff is read from. `base:'head'` + `side:'worktree'` (the
 *  defaults) is the whole-working-tree diff Review has always shown; the other two pairs are
 *  Review's Staged / Unstaged scopes. See spec 2026-08-27-review-supercharge §2 Lane D. */
export type DiffBase = 'head' | 'index';
export type DiffSide = 'index' | 'worktree';

export interface DiffScope {
  base?: DiffBase;
  side?: DiffSide;
}

/** New session dialog folder probe (mf-new-session spec §3.2): one `folder:probe` carries at most this many. */
export const MAX_PROBE_PATHS = 16;
export interface FolderProbeResult {
  path: string;
  exists: boolean;
  branch?: string;
  detached?: boolean;
  branchUnreadable?: true;
  folderUnreadable?: true;
}
export type LaunchPreviewError =
  | 'home-missing'
  | 'unknown-launcher'
  | 'unresolvable'
  | 'invalid-request';
/** Shared here so the renderer never type-imports the host-only preview module. */
export interface LaunchPreviewResult {
  cwd?: string;
  command?: string;
  args?: string[];
  display?: string;
  error?: LaunchPreviewError;
  skippedAddDirRoots: string[];
  /** The cmd metachar, when the launcher is batch-guarded and userData has one (role brief spec §3.2). */
  briefBlocked?: string;
}

/** A previously-opened repository/folder, with the terminal last used in it. */
export interface RepoDTO {
  path: string;
  name: string;
  lastAgentId?: string;
  lastOpened: number;
}

export interface DirEntryDTO {
  name: string;
  kind: 'dir' | 'file';
  /** True when git ignores this entry (.gitignore / excludes). The Explorer dims it. */
  ignored?: boolean;
}

export interface FileContentDTO {
  path: string;
  content: string;
  language: string;
  truncated: boolean;
  binary: boolean;
  error?: string;
  /** Present when the file is an image within the size cap. The data URL is
   *  ready to use as an `<img src>` without any further processing. */
  image?: { mime: string; dataUrl: string; bytes: number };
  /** Present when the file is a PDF within the size cap. The renderer decodes the
   *  base64 data URL to a `Uint8Array` for pdf.js (`getDocument({ data })`). Over-cap
   *  returns the `error` notice instead, mirroring the image branch. */
  pdf?: { dataUrl: string; bytes: number };
  /** With `truncated`: the content is the file's LAST `cap` bytes from its first whole line, not
   *  its first `cap` bytes (logs only). Line numbers count from the window. */
  window?: 'tail';
  /** The content is the whole file, but saving it could change bytes the user never touched
   *  (spec 2026-10-08-language-support §2.4), so the doc opens read-only. */
  readOnlyReason?: 'invalid-utf8' | 'mixed-eol' | 'remote';
  /** Remote reads only: the SHA-256 of the file's bytes on B, the `expect` of its next save
   *  (plan CON-44 decision 3). Absent when the file can't be edited there. */
  hash?: string;
}

/** A save on B (plan CON-44): it landed, or B's file changed since the editor loaded it. */
export type RemoteWriteResult =
  | { kind: 'written'; hash: string }
  /** B left the file as it was; `currentHash` is what it has now, null when the file is gone. */
  | { kind: 'conflict'; currentHash: string | null };
/** A remote save as the renderer hears of it: B's answer, or why it never got one. */
export type RemoteWriteOutcome = RemoteWriteResult | { kind: 'error'; error: string };

export interface FileDiffDTO {
  path: string;
  head: string;
  work: string;
  binary: boolean;
  /** Present when the changed file is an image (per `mediaKindForPath`) and at least
   *  one side fits the cap. `head`/`work` stay empty here (they carry utf8 text); image
   *  bytes ride in this branch as base64 data URLs. `status` is derived HOST-side from
   *  which sides exist — the renderer never re-derives it. */
  image?: {
    head?: { dataUrl: string; bytes: number }; // absent ⇒ added
    work?: { dataUrl: string; bytes: number }; // absent ⇒ deleted
    status: 'modified' | 'added' | 'deleted';
    overCap?: boolean; // either side > cap ⇒ fall back to the no-preview notice
  };
  /** Present when a text side exceeds the 2 MB diff cap: the content is NOT read/shipped
   *  (`head`/`work` stay empty). The renderer shows a placeholder + "Open file", never a
   *  partial/misleading diff. See docs/specs/archive/2026-07-07-git-host-robustness.md. */
  oversize?: { bytes: number };
  /** Host-computed per-file line counts (`diff-tree --numstat`); absent for binary/
   *  image records. Lets the renderer badge files without diffing them — see
   *  docs/specs/archive/2026-08-20-commit-review-memory-bounds.md. */
  counts?: { added: number; removed: number };
  /** The path is UNMERGED (a conflict): it has no stage-0 index blob, so neither narrowed
   *  scope has a side to diff against. `head`/`work` stay empty and the renderer shows a
   *  notice — without this, "no index blob" is indistinguishable from an empty blob and the
   *  file renders as a whole-file deletion. Only ever set for a narrowed scope; All (HEAD→
   *  worktree) reads a conflicted file fine. */
  unmerged?: boolean;
  /** The host could not produce this diff at all; `head`/`work` are ''. Only a THROWN read
   *  sets it — a missing blob reads as '' by design (spec 2026-09-22-scoped-diff-tabs §13 D7). */
  error?: string;
  /** Pre-computed hunks with real line numbers, supplied by patch sources so original
   *  @@ start lines are preserved instead of re-diffing from concatenated sides. */
  hunks?: ReviewHunk[];
}

/** A multi-file diff (commit/range) truncated to a file-count cap: `shown` of `total` files were
 *  produced. The renderer shows a "Showing N of M files" banner. */
export interface DiffTruncation {
  shown: number;
  total: number;
}

/**
 * A single commit in the history graph. Produced by `parseCommits` (src/git-history.ts)
 * and serialized to the renderer via `git:historyResult`. Lives here (not in
 * git-history.ts) so the renderer can import it as a TYPE without pulling
 * node:child_process. `date` is unix seconds (NOT ms) — the `%at` author timestamp.
 */
export interface CommitNode {
  sha: string;
  parents: string[];
  /**
   * Human ref labels for this commit's tips, parsed from `%D` (`--decorate=full`).
   * Branch/remote/tag prefixes are stripped (`refs/heads/`, `refs/remotes/`,
   * `refs/tags/`); each label keeps a `kind` so the renderer can badge it. `HEAD` is
   * the symbolic HEAD pointer (kind `head`); the branch HEAD points at is a separate
   * `branch` label. A detached HEAD yields a lone `head` label with name `HEAD`.
   */
  refs: GitRef[];
  author: string;
  email?: string;
  /** Author timestamp in unix SECONDS (`%at`). */
  date: number;
  subject: string;
  body?: string;
}

/**
 * One line's blame attribution, produced by `parseBlamePorcelain` (src/git-blame.ts) and
 * sent to the renderer via `git:blameResult`. `authorTime` is unix SECONDS (matching
 * `CommitNode.date`). `uncommitted` marks a line with no commit yet (the all-zero sha /
 * "Not Committed Yet" author) — never linkable to a Review. Lives here so the renderer
 * imports it type-only without pulling node.
 */
export interface BlameLine {
  /** 1-based final-file line number. */
  line: number;
  /** Full 40-char commit oid (all-zero for an uncommitted line). */
  sha: string;
  author: string;
  /** Author timestamp in unix SECONDS. */
  authorTime: number;
  summary: string;
  uncommitted?: boolean;
}

// The reviewed-mark, range-preset and plan-comment shapes live with their models because the disk
// shape and the wire shape are the same object; re-exported here so renderer code that only talks
// protocol doesn't have to reach past it. See spec 2026-08-27-review-supercharge §2 Lane B.
export type { PlanComment, PlanCommentPatch, PlanCommentsData } from './plan-comments';
export type { RangePreset } from './range-preset';
export type { ReviewMark, ReviewMarksRepo } from './review-marks';
export type { ReviewNote, ReviewNotePatch, ReviewNotesData } from './review-notes';

// The timed-message shapes live with their model because the disk shape and the wire shape are
// the same object; re-exported here so renderer code that only talks protocol doesn't have to
// reach past it. See spec 2026-08-28-timed-messages §3.
export type {
  FireFailure,
  LastFire,
  TimedMessage,
  TimedMessageInput,
  TimedMessageOrigin,
  TimedMessageState,
  TriggerInput,
} from './timed-messages';

/**
 * A pending "resume when the limit resets?" question, under `autoResume: 'ask'`.
 * Resolved ONCE in the host, so two windows produce one schedule; the offer LEAVING
 * `timer:state` is what dismisses the sibling window's toast (§2 "Limit-aware", §4).
 */
export interface LimitOffer {
  sessionId: string;
  resetAt: number;
  /** The line the notice was read from. Displayed verbatim; never composed into a message. */
  line: string;
}

/**
 * Why `git:headBlobResult` carries no text. `untracked` (incl. an unborn HEAD) is the only
 * non-error one — the renderer renders the whole file as added for it. Every other value
 * means "no markers, no UI error, one host log line" (spec 2026-08-27-review-supercharge §2).
 */
export type HeadBlobReason = 'untracked' | 'binary' | 'oversize' | 'notRepo' | 'error';

/**
 * Outcome of a history read, carried on `git:historyResult`: `ok` (valid repo, ≥1 commit),
 * `empty` (valid repo, zero commits — a fresh `git init`), or `error` (git missing /
 * not-a-repo / timeout / non-zero exit). Lets the renderer show a retry on a transient
 * failure instead of a misleading empty state. Classified by `classifyHistory` (git-history.ts).
 */
export type HistoryState = 'ok' | 'empty' | 'error';

export type GitRefKind = 'head' | 'branch' | 'remote' | 'tag';

export interface GitRef {
  kind: GitRefKind;
  /** The stripped, human-readable label (e.g. `main`, `origin/main`, `v1.0`, `HEAD`). */
  name: string;
}

/** A commit's position in the rendered graph: which lane its node sits in. */
export interface GraphRow {
  sha: string;
  lane: number;
}

/**
 * An edge from a commit to one of its parents, carrying both lane indices so the
 * renderer can draw straight/diagonal links and merges (a merge commit emits ≥2 edges
 * with distinct `toLane`s).
 */
export interface GraphEdge {
  fromSha: string;
  toSha: string;
  fromLane: number;
  toLane: number;
}

/** The pure lane-layout for a commit list, produced by `assignLanes`. Serializable. */
export interface GraphLayout {
  rows: GraphRow[];
  edges: GraphEdge[];
  /** Total number of lanes used (max lane index + 1); the renderer sizes the gutter. */
  laneCount: number;
}

export interface SearchHit {
  rel: string; // path relative to the searched root, forward slashes
  abs: string; // absolute path
}

/** Static app metadata sent once on startup, populated from package.json + process.versions. */
export interface AboutInfo {
  /** App version from package.json (e.g. "0.1.0"). */
  version: string;
  /** Author field from package.json. */
  author: string;
  /** Repository URL, derived from the same `build.publish` config electron-updater uses. */
  repoUrl: string;
  /** Electron runtime version string (e.g. "42.4.0"). */
  electronVersion: string;
  /** Node.js version string (e.g. "22.0.0"). */
  nodeVersion: string;
  /** Chromium version string. */
  chromeVersion: string;
  /** True for an unpacked dev build (!app.isPackaged) — drives the visible DEV badge. */
  isDev: boolean;
  /** CONDUIT_E2E=1: gates renderer test seams that can widen writeRoots (mf-files spec §3.3). */
  e2e: boolean;
}

export type SessionOpReason =
  | FolderSessionOpReason
  | 'server-unavailable'
  | 'invalid-name'
  | 'invalid_selection'
  | 'missing_session'
  | 'cycle'
  | 'needs_confirmation'
  | 'links-unavailable'
  | 'delete-failed';
export interface MoveAccessGain {
  linkId: string;
  name: string;
}

export type ProjectMoveRefusal =
  | { reason: 'needs_confirmation'; gains: MoveAccessGain[]; rules: SpaceRuleChange[] }
  | { reason: 'links-unavailable'; message: string };
export type LocateReason = SessionOpReason | 'cancelled';

// ServerLifecycleState minus `hello`, kept here because the renderer can't import electron/
// (W7 plan, Slice 4); main.ts assigns one to the other, so a drift fails typecheck.
export type ServerUiState = (
  | { state: 'connecting' }
  | { state: 'connected' }
  | { state: 'reconnecting' }
  | {
      state: 'unavailable';
      reason:
        | 'exhausted'
        | 'hello-timeout'
        | 'restart-wait-timeout'
        | 'start-failed'
        | 'hc-unresponsive'
        | 'auth-refused';
      logPath: string;
      detail?: string;
    }
  | { state: 'downgrade'; serverVersion: string }
  | { state: 'stopped'; reason: string; logPath: string }
) & { runtime?: RuntimeHealth };

/** A remote pane's attach answer; `error` is the C2 fault code, or 'failed'. */
export type RemoteAttachResult =
  | {
      ok: true;
      viewId: string;
      firstPaint: string;
      size: TermGeometry;
      windowsPty: WindowsPtyInfo | null;
      drive: boolean;
    }
  | { ok: false; error: string };

export type HostToWebview =
  | { type: 'releaseNotes'; version: string; notes: string | null; showToast: boolean }
  | { type: 'server:state'; state: ServerUiState }
  | { type: 'confirmStopAgentsFailed'; requestId: number; reason: string }
  | { type: 'serverSettings:result'; requestId: number; ok: boolean; settings: ServerSettings }
  | {
      type: 'state';
      agents: AgentDefinition[];
      sessions: Session[];
      externalTreeParentIds?: string[];
      /** False until the server's first snapshot: an empty `sessions` then means none known yet. */
      sessionsLoaded: boolean;
      projects: Project[];
      repos: RepoDTO[];
      /** Registry members joined with launchers.json usage, in `agents` order (mf-new-session §3.2). */
      launchers: LauncherDTO[];
      settings: AppSettings;
      missingServerKeys?: (keyof ServerSettings)[];
      about: AboutInfo;
      // The id of the window receiving this state (multi-window Slice B). The renderer
      // uses it to exclude itself from the "Move to window…" picker (win:list).
      windowId: number;
    }
  | {
      type: 'repoDelta';
      sessionId: string;
      /** true replaces the session's whole map. */
      full: boolean;
      /** Keyed by RepoInfo.root. */
      repos: Record<string, RepoSnapshot | { removed: true }>;
    }
  | { type: 'error'; message: string }
  // Terminal output streamed from the PTY in the extension host. `replay` is set only on a cold
  // replay of persisted history: ConPTY addresses the screen absolutely, so each run of `data` is
  // written at the size it was recorded at, then the terminal is fit back to its pane.
  | { type: 'term:size'; sessionId: string; size: TermGeometry; owner: SizeOwnerState }
  | { type: 'term:data'; sessionId: string; data: string; replay?: ReplayRun[] }
  | { type: 'term:exit'; sessionId: string; code: number }
  | { type: 'dirEntries'; path: string; entries: DirEntryDTO[] }
  | { type: 'fileContent'; doc: FileContentDTO }
  // `base`/`side` echo the request so the renderer can key its cache per scope — a Staged
  // read and the diff tab's HEAD→worktree read are two different diffs of one path.
  | ({ type: 'fileDiff'; doc: FileDiffDTO } & DiffScope)
  // A whole commit's per-file diffs in one reply (sha-tagged), so several open
  // commit/commit-diff tabs can't cross-attribute streamed files and no settle-timer
  // guess is needed. `files` is the complete set for `sha` (empty = no file changes).
  // `error` set ⇒ a read failure (missing session, git failure/timeout), distinct from a
  // legitimately empty commit; `requestId` echoes the request for latest-wins.
  | {
      type: 'git:commitDiffResult';
      sessionId: string;
      sha: string;
      files: FileDiffDTO[];
      truncated?: DiffTruncation;
      root?: string;
      error?: string;
      requestId: number;
    }
  // A comparison of two refs (commit/branch/working tree). `key` echoes the request's
  // `rangeKey(base,head)` so the loader matches the reply; `requestId` (required) drives
  // latest-wins. `error` set ⇒ a resolution failure (unknown ref); an empty `files` with no
  // `error` is the legitimate "no differences" state. See spec item 4.
  | {
      type: 'git:rangeDiffResult';
      sessionId: string;
      key: string;
      files: FileDiffDTO[];
      truncated?: DiffTruncation;
      error?: string;
      requestId: number;
      repoRoot?: string;
    }
  // The active repo's commit history + computed lane layout (git-history Slice A).
  | {
      type: 'git:historyResult';
      sessionId: string;
      commits: CommitNode[];
      layout: GraphLayout;
      hasMore: boolean;
      // 3-state read outcome so the renderer can distinguish a valid-but-empty repo from a
      // transient failure (git missing / not-a-repo / timeout) and offer a retry on the latter.
      state: HistoryState;
      // Echoes the originating `git:history` requestId (when set) so the renderer can drop a
      // stale response — newest interrogation wins (Slice B concurrent-refresh guard).
      requestId?: number;
      // Echoes a non-empty search `query` so the renderer routes this as a full-history search
      // result (a separate slice, latest-wins) rather than the base paged read.
      query?: string;
      repoRoot?: string;
    }
  // Per-line blame for one open file (git-blame). `path` echoes the request so the viewer
  // matches the reply to its doc; `error` set ⇒ a resolution failure (not a repo / read
  // failed) the viewer toasts; empty `lines` with no error = untracked/new/binary (no-op).
  // `root` is the file's OWN repo top-level (not the session's pinned repo) so a lens click
  // opens Review scoped to that repo in a split/multi-repo workspace.
  | {
      type: 'git:blameResult';
      sessionId: string;
      path: string;
      lines: BlameLine[];
      root?: string;
      error?: string;
    }
  // Reviewed marks from userData/review-marks.json. A LIST of per-repo slices: every repo on the
  // first push after load — including none at all, which is what opens the renderer's mark
  // controls — and just the changed repo on every push after that (§2 Lane B).
  | { type: 'review:marks'; repos: ReviewMarksRepo[] }
  // One repo's review notes from `<root>/.conduit/review-notes.json`. Sent in reply to
  // `review:loadNotes`, on every change the host applies, and when the `.conduit/` watcher sees an
  // EXTERNAL (agent) edit. An empty list is a real answer: it is what opens the renderer note
  // controls (§2 Lane F, §4).
  | { type: 'review:notes'; root: string; notes: ReviewNote[] }
  // One plan document under `<root>/.conduit/plans/`, pushed on load, on every write the host
  // applies, and when the plans watcher sees an EXTERNAL (agent) edit. Markdown and comments
  // travel separately, and are acked separately, so a comment save can never clear a pending
  // plan write. `markdown: null` means no such file — not an error; see
  // docs/plans/2026-09-19-interactive-plan.plan.md.
  | {
      type: 'plan:doc';
      root: string;
      slug: string;
      markdown: string | null;
      origin: 'load' | 'external' | 'write-ack';
    }
  | {
      type: 'plan:comments';
      root: string;
      slug: string;
      comments: PlanCommentsData;
      origin: 'load' | 'external' | 'ack';
    }
  | {
      type: 'plan:error';
      root: string;
      slug: string;
      op: 'load' | 'write' | 'comments';
      message: string;
    }
  // Every schedule the host holds plus the pending limit offer, BROADCAST to every window —
  // the renderer keeps no other copy (§3). An empty list is a real answer: it is what opens the
  // renderer's load gate.
  | {
      type: 'timer:state';
      schedules: TimedMessage[];
      offer: LimitOffer | null;
      /** The Scheduler's own jobs and episodes (spec 2026-11-13 §3 "Server protocol"); the UI pass reads them. */
      jobs?: Job[];
      episodes?: LimitEpisode[];
    }
  // One fire. `delivered` is DERIVED from pty.input's return, never assumed, and timer:state
  // alone cannot tell a fire from an edit — hence a second message rather than a flag.
  | {
      type: 'timer:fired';
      id: string;
      sessionId: string;
      at: number;
      late: boolean;
      delivered: boolean;
      reason?: FireFailure;
    }
  // A rejected timer:set / timer:sendOnce, back to the SENDER only: the other window did not
  // ask for anything and must not toast. Never a silent drop (§3).
  | { type: 'timer:error'; message: string }
  // Conduit MCP server (docs/specs/archive/2026-10-25-conduit-mcp-server.md §8): one coalesced state
  // broadcast, plus replies to the sender's mcp:* requests.
  // Linked machines (CON-27 machinery; the Machines UI is CON-28).
  | { type: 'network:guestResult'; requestId: number; result: GuestNetworkResult }
  | { type: 'mcp:attachmentsPicked'; requestId: number; result: ComposePickerResult }
  | {
      type: 'mcp:attachmentSaved';
      requestId: number;
      outcome: 'saved' | 'cancelled' | 'failed' | 'mark-failed';
    }
  | { type: 'library:state'; state: LibraryUiState }
  | { type: 'network:state'; state: NetworkState }
  | { type: 'network:alertsMutedResult'; requestId: number; ok: boolean }
  | { type: 'network:capabilityResult'; requestId: number; result: 'ok' | 'conflict' | 'failed' }
  // Remote panes and the Machines UI (docs/plans/2026-11-16-remote-ssh-machines-ui.plan.md).
  | {
      type: 'remote:configResult';
      requestId: number;
      result: ServerMethods['remote.config']['result'];
    }
  | {
      type: 'remote:configChanged';
      requestId?: number;
      machineId: string;
      revs: Extract<LinkFrame, { t: 'config.changed' }>['revs'];
    }
  | { type: 'remote:updateResult'; requestId: number; error: string | null }
  | { type: 'remote:managed'; requestId: number; reply: RemoteAgentReply }
  | { type: 'remote:attached'; requestId: number; result: RemoteAttachResult }
  | { type: 'remote:owner'; viewId: string; owner: SizeOwnerState }
  | { type: 'remote:data'; viewId: string; data: string }
  | {
      type: 'remote:state';
      viewId: string;
      state: 'live' | 'frozen' | 'exited' | 'resyncing';
      since: string | null;
      size: TermGeometry | null;
    }
  | { type: 'remote:closed'; requestId: number; error: string | null }
  | { type: 'machines:result'; requestId: number; result: MachineActionResult }
  | {
      type: 'machines:needsPersonOpened';
      requestId: number;
      sessionId: string | null;
      error: string | null;
    }
  | { type: 'machines:sshHosts'; requestId: number; hosts: string[] }
  | {
      type: 'machines:paneOpened';
      requestId: number;
      sessionId: string | null;
      error: string | null;
    }
  | { type: 'machines:agents'; requestId: number; agents: string[] | null; error: string | null }
  | {
      type: 'remoteFs:listed';
      requestId: number;
      result: { ok: true; path: string; entries: DirEntryDTO[] } | { ok: false; error: string };
    }
  | {
      type: 'remoteFs:content';
      requestId: number;
      result: { ok: true; file: FileContentDTO } | { ok: false; error: string };
    }
  | { type: 'remoteFs:changed'; key: string; paths: string[] }
  | { type: 'remoteFs:written'; requestId: number; result: RemoteWriteOutcome }
  | {
      type: 'remoteGit:result';
      requestId: number;
      result: { ok: true; value: GitResult } | { ok: false; error: string };
    }
  | { type: 'mcp:state'; state: McpUiState }
  | { type: 'mcp:requestResult'; requestId: string; result: RequestAnswerResult }
  | {
      type: 'mcp:permissionResult';
      requestId: string;
      ok: boolean;
      reason?: string;
      message?: string;
    }
  | { type: 'mcp:thread'; requestId: number; thread: McpThreadView | null }
  | { type: 'mcp:sent'; requestId: number; result: McpSendResult }
  // Ask details go to the caller's owner window only (spec 2026-10-30-conduit-mcp-tool-policy §2.4).
  | {
      type: 'mcp:ask';
      askId: string;
      callerSessionId: string;
      callerHandle: Handle;
      tool: ToolName;
      summary: AskSummary;
      args: unknown;
      source: PolicySource;
      /** False for a forced ask (RS-D6): the card offers no Always, and no grant is made. */
      grantable: boolean;
    }
  | {
      type: 'mcp:asksSnapshot';
      asks: Array<{
        askId: string;
        callerSessionId: string;
        callerHandle: Handle;
        tool: ToolName;
        summary: AskSummary;
        args: unknown;
        source: PolicySource;
        grantable: boolean;
      }>;
    }
  | { type: 'mcp:askClosed'; askId: string; outcome: AskClosedOutcome }
  // An app-control tool's UI step (spec 2026-10-30-conduit-mcp-app-control §2.3). sessionId is
  // always the caller; closeSession names its target in the action.
  | { type: 'mcp:ui'; requestId: string; sessionId: string; action: McpUiAction }
  | {
      type: 'mcp:activityRecorded';
      sessionId: string;
      generation: number;
      id: string;
      at: string;
      tool: ToolName;
      outcome: 'ok' | 'error' | 'denied' | 'refused' | 'expired' | 'withdrawn';
      decidedBy?: string;
    }
  | { type: 'mcp:activity'; requestId: number; page: ActivityPage }
  | { type: 'mcp:activity:row'; requestId: number; result: ActivityLookup }
  | { type: 'mcp:previewResult'; requestId: number; result: PreviewResult }
  | { type: 'mcp:replayResult'; requestId: number; result: ReplayResult }
  | { type: 'mcp:ownerPermissions'; requestId: number; page: OwnerPermissionPage }
  | {
      type: 'mcp:codexPostureResult';
      requestId: number;
      sessionId: string;
      generation: number;
      view: CodexPostureView;
    }
  | {
      type: 'mcp:codexPostureChanged';
      sessionId: string;
      generation: number;
      view: CodexPostureView;
    }
  | { type: 'mcp:reviewLocalPolicyResult'; requestId: number; result: LocalPolicyReviewResult }
  | { type: 'mcp:policyEditResult'; requestId: number; result: PolicyEditResult }
  | { type: 'mcp:dismissNativeImpactResult'; requestId: number; dismissed: boolean }
  | { type: 'mcp:grantLifecycleResult'; requestId: number; result: GrantLifecycleResult }
  | { type: 'mcp:policyResult'; requestId: number; ok: true }
  | { type: 'mcp:policyResult'; requestId: number; ok: false; error: string }
  | {
      type: 'mcp:attachment';
      requestId: number;
      result: { ok: true; value: McpAttachmentPayload } | { ok: false; error: ToolErrorCode };
    }
  // Endpoints for a Review source quick-pick, as shas. `error` set => the picker hides the row.
  | {
      type: 'git:resolveRangeResult';
      sessionId: string;
      preset: RangePreset;
      requestId: number;
      base?: RefEndpoint;
      head?: RefEndpoint;
      error?: string;
      repoRoot?: string;
    }
  // A file's HEAD blob, for the editor's change decorations. `headSha` pins the cache key
  // (path + sha) so split panes and re-mounts don't refetch; `requestId` is latest-wins.
  | {
      type: 'git:headBlobResult';
      requestId: number;
      path: string;
      headSha: string | null;
      text: string | null;
      reason?: HeadBlobReason;
    }
  | { type: 'searchResults'; root: string; results: SearchHit[] }
  // Project-wide content (find-in-files) results (L5). `requestId` lets the renderer
  // drop a stale response when a newer query has superseded it (isStaleResponse).
  | {
      type: 'contentSearchResults';
      requestId: number;
      root: string;
      results: SearchFileResult[];
      truncated: boolean;
      truncatedBy?: TruncatedBy;
      error?: string;
    }
  // Some folder's file list may have changed (a repo's tree, or files outside every repo);
  // coalesced, and carries no roots: quick-open marks its whole corpus stale and re-requests
  // only while the palette is open.
  | { type: 'fileIndexChanged' }
  | { type: 'board'; path: string; board: BoardData }
  // A card's spec markdown (G3). `exists` distinguishes a real saved spec from an absent
  // one (content empty), so the renderer can seed a heading + label it as new.
  | { type: 'spec'; path: string; cardId: string; content: string; exists: boolean }
  // The set of card ids that have a spec, sent alongside `board` so cards render the
  // has-spec indicator without one round-trip per card.
  | { type: 'specsList'; path: string; cardIds: string[] }
  | { type: 'architecture'; path: string; doc: ArchDoc | null }
  // An agent's pending proposal for a canonical artifact (N1), or `null` when none
  // (absent / just accepted / just rejected). The renderer diffs `proposed` against the
  // canonical doc it already holds and shows an accept/reject banner. `kind` selects the
  // surface (board vs. architecture canvas).
  | {
      type: 'proposal';
      path: string;
      kind: 'board';
      proposed: BoardData | null;
    }
  | {
      type: 'proposal';
      path: string;
      kind: 'architecture';
      proposed: ArchDoc | null;
    }
  // The per-project pipeline config (G4): which skill runs on each column transition.
  | { type: 'pipeline'; path: string; config: PipelineConfig }
  // The pipeline queue summary (N3): depth + recent entries so the board header shows a
  // queue-depth badge and a popover listing pending transitions without per-card IPC.
  | { type: 'pipelineQueue'; path: string; summary: QueueSummary }
  // One chunk of the project's source index, streamed so the renderer never blocks a frame
  // building it (navigation-parity spec §3b). Chunk 0 carries the project's compilerOptions
  // and leads with the import closure of the file being opened, so the first go-to-definition
  // of a session doesn't wait for the whole tree.
  | {
      type: 'projectFiles';
      root: string;
      files: { path: string; content: string; language: string }[];
      /** 0-based chunk ordinal. */
      seq: number;
      /** Total source files selected for this root (across all chunks). On a `supplemental`
       *  chunk this is the size of THAT batch, which the renderer adds to the root's running
       *  total rather than replacing it. */
      total: number;
      /** True on the final chunk — the index is complete for this root. */
      done: boolean;
      /** Source files the index refused to read because they exceed
       *  `INDEX_MAX_FILE_BYTES` — counted, not truncated (contract 5, row 17). */
      skipped: number;
      /** Source files the `INDEX_FILE_CAP` left out of this root's selection (row 34). */
      capped: number;
      /** A follow-up batch of files that appeared after the root's full index finished
       *  (the `fsChanged` path). Never `seq === 0`: chunk 0 owns the compiler options, and
       *  re-applying them restarts the worker and drops everything already pushed. */
      supplemental?: true;
      /** On a `supplemental` chunk: files this root's index sent before that have left its
       *  selection (the repo set under a non-git root changed, so a repo's gitignored files are
       *  out). The renderer takes them out of the TS project. */
      removed?: string[];
      /** Present on `seq === 0` only; absent when the project has no readable tsconfig. */
      tsconfig?: TsconfigDTO;
    }
  // Reply to `resolveModule`: the module's entry file plus its bounded relative closure, in
  // the same `{ path, content, language }` shape `projectFiles` uses so the renderer feeds it
  // through one extraLib path. See docs/specs/archive/2026-08-21-goto-definition-flows.md §1.
  | {
      type: 'resolveModuleResult';
      requestId: number;
      ok: boolean;
      /** The resolved entry file, when ok. */
      entry?: string;
      files?: { path: string; content: string; language: string }[];
      /** Why it failed — surfaced in the log, never as the user-facing copy. */
      reason?: string;
    }
  // Host requests the renderer to activate (focus) a specific session — sent when the
  // user clicks an OS notification for a backgrounded session (T1A).
  | { type: 'activateSession'; sessionId: string }
  | { type: 'activateRemote'; machineId: string; sessionId: string }
  // Tab restore (editor-tabs-persist): the persisted open file docs, in every answer to `ready`,
  // so the renderer can re-seed `docState` attached to its (stale) sessions. Empty when
  // `restoreSessions` is off or there is nothing saved. The renderer uses only its load's first
  // answer (orphan docs whose session is unknown are dropped). See
  // docs/specs/archive/2026-06-27-editor-tab-behavior.md §3.3 (D5).
  | { type: 'restoreDocs'; docs: PersistedDoc[] }
  | { type: 'osOpen:picker'; picker: OsOpenPicker }
  | { type: 'osOpen:existingResult'; requestId: number; ok: boolean }
  // Host routes an OS "Open with Conduit" file launch: open `path` as a doc in `sessionId`
  // (the host already created/reused the owning session). The renderer opens it via the
  // existing open-file flow; if the session isn't in state yet (just created), it defers
  // until that session's `state` arrives. An MCP open_file
  // carries its own position and focus (spec 2026-10-27-conduit-mcp-control-tools §3.1).
  | { type: 'openFileInEditor'; path: string; sessionId: string; source: 'os' }
  | {
      type: 'openFileInEditor';
      path: string;
      sessionId: string;
      source: 'mcp';
      line?: number;
      column?: number;
      focus: boolean;
    }
  // An MCP open_session/open_terminal with focus:false: the next state post introduces this
  // session, and the renderer's autoSwitch must not activate it (spec §3.1, focus).
  | { type: 'suppressAutoSwitch'; sessionId: string }
  // A file currently open in an editor/markdown tab changed on disk (external editor,
  // agent, or terminal command). The renderer re-reads it (dirty-buffer protection in
  // app.tsx still withholds clobbering an unsaved buffer). See electron/open-file-watcher.ts.
  | { type: 'fileChanged'; path: string }
  // Live working-tree change for an open project root (debounced, noise-filtered). The
  // renderer re-reads git changes + the file tree without waiting for a window focus.
  // See electron/project-watcher.ts.
  | { type: 'fsChanged'; root: string; folders: string[] }
  | { type: 'session:relaunchBatchResult'; requestId: number; relaunched: string[] }
  | {
      type: 'session:opResult';
      requestId: number;
      ok: boolean;
      reason?: SessionOpReason;
      gains?: MoveAccessGain[];
      rules?: SpaceRuleChange[];
      message?: string;
    }
  | {
      type: 'session:locateResult';
      requestId: number;
      ok: boolean;
      path?: string;
      reason?: LocateReason;
    }
  // Replies to session:addDirsToAgent / session:restart, to the sender only (mf-live-edits §3.1).
  | {
      type: 'agentScope:result';
      requestId: number;
      sessionId: string;
      ok: boolean;
      reason?: AgentScopeReason;
    }
  | {
      type: 'project:deletePreviewResult';
      requestId: number;
      rules: SpaceRuleChange[];
      unavailable?: true;
    }
  | { type: 'project:created'; requestId: number; id: string }
  // Posted after the `state` that carries the new launcher, so its id is already in `agents`.
  | { type: 'launcher:added'; requestId: number; id?: string; error?: string }
  | { type: 'folder:picked'; requestId: number; path: string | null }
  | {
      type: 'folder:probeResult';
      requestId: number;
      results: FolderProbeResult[];
      error?: 'server-unavailable' | 'probe-failed';
    }
  | { type: 'fs:copyImageResult'; requestId: number; outcome: 'copied' | 'invalid' | 'failed' }
  | { type: 'fs:nativeDragState'; dragId: string; phase: 'started'; paths: string[] }
  | { type: 'fs:nativeDragState'; dragId: string; phase: 'returned' }
  | {
      type: 'fs:nativeDragState';
      dragId: string;
      phase: 'refused';
      reason: DragOutRefusal | 'failed' | 'busy';
    }
  | { type: 'fs:osClipboardResult'; requestId: number; ok: true }
  | {
      type: 'fs:osClipboardResult';
      requestId: number;
      ok: false;
      reason: OsClipboardFailure;
      path?: string;
      detail?: string;
    }
  | ({ type: 'launch:previewResult'; requestId: number } & LaunchPreviewResult)
  | {
      type: 'project:opResult';
      requestId: number;
      ok: false;
      reason: 'invalid-name' | 'store-unavailable';
    }
  | {
      type: 'openRepo:result';
      refusal?: ProjectMoveRefusal;
      requestId: number;
      sessionId?: string;
      droppedRoots: DroppedRoot[];
      error?: 'home-missing' | 'invalid-path' | 'unknown-agent' | 'server-unavailable' | BriefError;
    }
  | {
      type: 'brief:probed';
      requestId: number;
      ok: boolean;
      bytes?: number;
      text?: string | null;
      error?: BriefError;
    }
  | {
      type: 'brief:agentPreviewed';
      requestId: number;
      supported: boolean;
      has: boolean;
      firstLine?: string;
      path?: string;
      error?: BriefError;
    }
  | { type: 'file:picked'; requestId: number; path: string | null }
  | {
      type: 'updateStatus';
      status:
        | 'checking'
        | 'available'
        | 'downloading'
        | 'ready'
        | 'up-to-date'
        | 'error'
        /** This build can never update itself; `message` says why and what to do. */
        | 'unsupported'
        /** macOS rejected the downloaded update's signature; the installed version is untouched. */
        | 'refused';
      version?: string;
      releaseNotes?: string;
      percent?: number;
      message?: string;
      /** On 'error': the user had asked to install, so the failure needs a card, not just About. */
      installing?: boolean;
      /** A copyable command the user runs by hand when the app can't install an update itself. */
      command?: string;
    }
  // The close guard's ask to one window (dirty-quit-guard spec §2). A re-sent ask with the same
  // requestId re-probes a dialog already shown; it is not a new attempt.
  | {
      type: 'confirmQuit';
      requestId: number;
      reason: 'quit' | 'windowClose' | 'update' | 'quitAndStop';
      running: number;
      busy: number;
    }
  | { type: 'quitAborted'; requestId: number }
  // D11: reply to `pathExists` — tells the renderer whether a terminal-printed path token
  // points at a real entry, and whether it is a directory (affects the click action).
  | { type: 'pathExistsResult'; path: string; exists: boolean; isDir: boolean }
  // Reply to `resolvePathToken`, always exactly one per request (plan 2026-10-16-terminal-path-links
  // Contracts): `requestId` echoes the batch so the pane settles every pending token of it, `cwd`
  // and `rootsSig` are what the host resolved against (the pane's store scope). A requestId the
  // host could not read is -1. A thrown error replies with `results: []`.
  | {
      type: 'resolvePathTokenResult';
      sessionId: string;
      requestId: number;
      cwd: string;
      rootsSig: string;
      roots: ResolveRoot[];
      results: TokenResolution[];
    }
  // terminal-commit-link: reply to `validateCommits` — per candidate token its resolved full
  // 40-char sha when it names a real commit in the repo the terminal's cwd sits in, else null.
  // Renderer links only the resolved ones. `root` is that cwd repo (absent on an unknown/failed
  // session), so a click can scope the opened Review to it. Unknown session → empty `results`.
  // See spec §3.2.
  | {
      type: 'validateCommitsResult';
      sessionId: string;
      results: { token: string; commit: string | null }[];
      root?: string;
    }
  // Multi-window (Slice B): the set of open windows for the "Move to window…" picker.
  // Broadcast on window open/close/focus change and after a session move. Each window
  // excludes its own id (from `state.windowId`) when listing move targets.
  | { type: 'win:list'; windows: { id: number; title: string; sessionCount: number }[] }
  // This window's sidebar UI, once per document after `ready` (create, restore, reload); never
  // a recurring state field, so a later edit is never overwritten by a broadcast.
  | { type: 'window:sidebarInit'; sidebarUi: SidebarUiState }
  // The branch switcher's dropdown source (git-indicator Slice B): local branches for the
  // session's activeCwd, with the checked-out branch marked. Replied to the requesting
  // window only (request/response), not broadcast. `remotes`/`tags` are ADDITIVE for the
  // Compare dialog (spec 2026-06-30-review-compare-dialog §3) — existing consumers read only
  // branches/current. These lists are display-capped; the host validates picked refs exactly.
  | {
      type: 'git:refsResult';
      sessionId: string;
      branches: string[];
      current: string | null;
      remotes: string[];
      tags: string[];
      error?: string;
      repoRoot?: string;
      requestId?: number;
    }
  // Outcome of a `git:switch`. `ok:true` → the host scheduled a git refresh; the new branch
  // arrives on the next `state`. A refusal/failure carries a reason + pre-localized message
  // (the `failed` path is the one case where `message` is git's raw stderr summary).
  | {
      type: 'git:switchResult';
      sessionId: string;
      ok: boolean;
      reason?: 'busy' | 'dirty' | 'failed';
      message?: string;
      repoRoot?: string;
    }
  // Windows delivers the mouse thumb buttons as the per-window `app-command` OS event
  // (browser-backward/forward), not as DOM button 3/4. The host forwards them here so the
  // renderer drives the existing goBack/goForward. On Windows this is the authoritative
  // source (the DOM thumb-button path is gated off) → one press, one navigation. See
  // docs/specs/archive/2026-06-30-mouse-nav-buttons.md §3.2-3.3.
  | { type: 'appCommand'; command: 'back' | 'forward' }
  // macOS only: a native menu item ran, and the window's full-screen state (mac-app spec §2, §4).
  | ({ type: 'menu:command' } & MenuCommand)
  | { type: 'window:fullScreen'; fullScreen: boolean }
  // Reply to `md:image` — the local image's bytes as a ready-to-use `<img src>` data URL,
  // or `error` (missing / not an image / over the size cap). `requestId` lets the requesting
  // MarkdownImage drop a stale reply (doc switch / re-src). Runs host-side `readFile`, so it
  // rides the same size caps + read boundary as any other served file.
  | {
      type: 'md:imageResult';
      requestId: number;
      dataUrl?: string;
      error?: string;
    }
  // Reply to `html:canPreview`. Success carries the `conduit-preview:` URL itself: the
  // token→root table lives in the host, so the renderer can never build one.
  | {
      type: 'html:canPreviewResult';
      requestId: string;
      result: { ok: true; url: string } | { ok: false; reason: PreviewReason; detail?: string };
    }
  // A resource load from a preview guest was cancelled, or that guest tried to open an
  // external URL. Routed to the one window hosting the guest, never broadcast.
  | { type: 'html:networkBlocked'; guestId: number; host: string }
  // Keys the host renderer can never see for itself: once focus is inside the guest page,
  // `<webview>` exposes no DOM keydown, so these ride `before-input-event` instead.
  | { type: 'html:guestKey'; guestId: number; key: 'Escape' | 'Find' }
  // Every language-server state transition (docs/specs/archive/2026-09-22-language-server-go.md §3.2).
  | { type: 'lsp:status'; status: LspServerStatus }
  // Every Workspace Trust change: the trusted folders and the prompt to show, if any
  // (docs/specs/archive/2026-09-23-workspace-trust.md).
  | ({ type: 'lsp:trust' } & LspTrustState)
  // A web-view guest's link open that a real gesture earned an in-app web tab: middle-click →
  // background, left-click/Enter → foreground. The host decides what qualifies; routed to the
  // guest's own host window only.
  | { type: 'web:openTab'; guestId: number; url: string; background: boolean };

export type WebviewToHost =
  | { type: 'releaseNotesShown'; version: string }
  | { type: 'getReleaseNotes' }
  | { type: 'ready' }
  // Renderer→host log line, routed through the host's leveled file logger. Back-compatible:
  // a bare `{ type: 'log', message }` defaults to level `info`, scope `'renderer'`.
  | {
      type: 'log';
      message: string;
      level?: LogLevel;
      scope?: string;
      data?: Record<string, unknown>;
    }
  // Open the host logs folder in the OS file manager (shell.openPath).
  | { type: 'revealLogs' }
  // Open a known folder in the chosen terminal. Optional `cardId` (N2) stamps the
  // created session with the feature-board card it was started for, linking the two.
  // With a `requestId` the host answers `openRepo:result` (mf-model spec §3.2).
  | {
      type: 'openRepo';
      confirm?: PlacementConfirm;
      path: string;
      agentId: string;
      cardId?: string;
      roots?: string[];
      projectId?: string | null;
      requestId?: number;
      osOpen?: { id: number; window: OsOpenWindow };
      /** Absent ⇒ { kind: 'agent' }. */
      brief?: BriefRequest;
    }
  | {
      type: 'osOpen:existing';
      id: number;
      sessionId: string;
      window: OsOpenWindow;
      requestId: number;
    }
  | { type: 'osOpen:dismiss'; id: number }
  // New session launchers (mf-new-session spec §3.2). A rescan posts `state` only on a change.
  | { type: 'launchers:rescan' }
  | { type: 'launcher:addCustom'; requestId: number; commandLine: string; label?: string }
  | { type: 'launcher:removeCustom'; id: string }
  // The one folder-pick seam (locked L11); e2e answers it through `__pickDirHook`.
  | { type: 'folder:pick'; requestId: number }
  | { type: 'folder:probe'; requestId: number; paths: string[] }
  | { type: 'fs:copyImage'; requestId: number; png: Uint8Array }
  | { type: 'fs:copyToOsClipboard'; requestId: number; sessionId: string; paths: string[] }
  // Sent at a DownloadURL dragstart; the host's will-download admits only an armed file.
  | { type: 'fs:startNativeDrag'; dragId: string; sessionId: string; paths: string[] }
  | { type: 'fs:armDragDownload'; path: string }
  | {
      type: 'launch:preview';
      requestId: number;
      agentId: string;
      home: string;
      roots: string[];
      /** true ⇒ append the elided brief args. */
      brief?: boolean;
    }
  | { type: 'brief:probe'; requestId: number; path: string; includeText?: true }
  | { type: 'brief:agentPreview'; requestId: number; agentId: string }
  | { type: 'file:pick'; requestId: number; title: string }
  // The session's view moved to `path`: the host arms its watch, rescans repos and checks folder
  // health. No reply; change lists arrive as `repoDelta`.
  | {
      type: 'requestProject';
      path: string;
      auto?: boolean;
      sessionId?: string;
    }
  // Folder and project ops (mf-model spec §3.2). A `requestId` asks for a reply; the next
  // `state` is authoritative either way.
  | { type: 'session:addRoot'; sessionId: string; path: string; requestId?: number }
  | { type: 'session:removeRoot'; sessionId: string; path: string; requestId?: number }
  | { type: 'session:relaunchBatch'; sessionIds: string[]; requestId: number }
  | { type: 'session:reparent'; sessionIds: string[]; parentId: string | null; requestId: number }
  | { type: 'session:setHome'; sessionId: string; path: string; requestId?: number }
  // The host picks a replacement and swaps it in place, home or attached (locked L11).
  | { type: 'session:locateFolder'; sessionId: string; path: string; requestId: number }
  // A running claude and its folders (mf-live-edits spec §3.1). The host types only its own
  // typeable list; the renderer never names a path.
  | { type: 'session:addDirsToAgent'; sessionId: string; requestId: number }
  | {
      type: 'session:restart';
      sessionId: string;
      requestId: number;
      expectedGeneration?: number | null;
    }
  | { type: 'session:dismissAgentScope'; sessionId: string }
  | {
      type: 'session:setProject';
      sessionId: string;
      projectId: string | null;
      confirmedGains: string[];
      confirmedRules?: string[];
      requestId?: number;
    }
  | { type: 'project:create'; name: string; requestId: number }
  | { type: 'project:rename'; id: string; name: string }
  | { type: 'project:deletePreview'; id: string; requestId: number }
  | { type: 'project:delete'; id: string; requestId: number }
  | { type: 'project:reorder'; ids: string[] }
  | { type: 'readDir'; path: string }
  | { type: 'readFile'; path: string }
  // The full set of files currently open in editor/markdown tabs. The host watches them
  // and emits `fileChanged` when one changes on disk. Sent (and re-sent) whenever the set
  // changes; an empty array clears all watches. See electron/open-file-watcher.ts.
  | { type: 'watchFiles'; paths: string[] }
  // The current set of persisted-relevant editor tabs (editor-tabs-persist). Sent DEBOUNCED
  // whenever the persisted slice of docState changes; the host stores the payload and atomic-
  // writes docs.json (and re-writes it in the before-quit sync flush). See spec §3.3.
  | { type: 'persistDocs'; docs: PersistedDoc[] }
  // `base`/`side` scope the diff (Review's Staged / Unstaged); omitted ⇒ HEAD→worktree.
  | ({ type: 'readDiff'; path: string } & DiffScope)
  // Load the active session's repo commit history (all refs), paged. `before` is a sha
  // to page from (older than it); host replies with `git:historyResult`. `requestId`
  // monotonically increases per interrogation so the renderer can drop a stale response
  // when a newer refresh has superseded it (Slice B concurrent-refresh guard).
  // A non-empty `query` switches the host from the paged tip read to a FULL-history search
  // (message/author/diff-content, `searchHistory`), so a match from beyond the loaded window
  // surfaces directly. `before` is ignored when searching. The reply echoes the query.
  | {
      type: 'git:history';
      sessionId: string;
      limit?: number;
      before?: string;
      requestId?: number;
      query?: string;
      repoRoot?: string;
    }
  // Inspect one commit's diff; host replies with a single sha-tagged `git:commitDiffResult`
  // carrying every changed file. `path` is reserved for a future single-file request. `root`
  // scopes the diff to a specific repo (a terminal-originated review passes its cwd repo); when
  // omitted the host uses the session's pinned repo.
  // `requestId` (monotonic, latest-wins) lets a Retry re-issue without a stale earlier reply
  // clobbering it — see docs/specs/archive/2026-08-20-commit-review-memory-bounds.md §4.
  | {
      type: 'git:commitDiff';
      sessionId: string;
      sha: string;
      path?: string;
      root?: string;
      requestId: number;
    }
  // Blame one open file (absolute `path`). The host resolves the session's git root, asserts
  // the path is inside it + tracked, then replies with a single `git:blameResult`.
  | { type: 'git:blame'; sessionId: string; path: string }
  // The HEAD version of one open file (absolute `path`). The host resolves the repo from the
  // FILE's own directory (like git:blame), asserts containment, caps at 2 MB and LF-normalises.
  | { type: 'git:headBlob'; path: string; requestId: number }
  // Compare two refs (commit/branch/working tree); host replies with a single key-tagged
  // `git:rangeDiffResult`. The host validates both endpoints against its own ref set. See spec item 4.
  | {
      type: 'git:rangeDiff';
      sessionId: string;
      base: RefEndpoint;
      head: RefEndpoint;
      requestId: number;
      repoRoot?: string;
    }
  // Set or clear ONE reviewed mark. The host owns the file and echoes the repo's new list to
  // every window, so two windows on one repo converge on the last writer (§4).
  | { type: 'review:setMark'; root: string; mark: ReviewMark; on: boolean }
  // Ask the host to read a repo `.conduit/review-notes.json`, push it, and start watching that
  // `.conduit/` for external edits. Idempotent; the renderer sends it once per root.
  | { type: 'review:loadNotes'; root: string }
  // Merge ONE change into a repo notes. The host applies the patch to its in-memory list,
  // writes the artifact, and echoes the whole repo to every window (§3). A patch rather than a
  // list so two windows converge on a merge instead of clobbering each other.
  | { type: 'review:setNotes'; root: string; patch: ReviewNotePatch }
  // Read one plan, write its markdown back, or merge ONE comment change into its sidecar. The
  // host owns every byte under `.conduit/plans/` — the renderer never touches disk — and echoes
  // the result to every window. A patch rather than a list so two windows converge on a merge.
  | { type: 'plan:load'; root: string; slug: string }
  // `base` is the version the edit was made on (null: no file). The host writes only over that
  // version and answers anything else with an `external` plan:doc, so an agent's edit survives.
  | { type: 'plan:write'; root: string; slug: string; markdown: string; base: string | null }
  | { type: 'plan:setComments'; root: string; slug: string; patch: PlanCommentPatch }
  // Create or replace one schedule by id. The host sanitizes, validates, caps, RECOMPUTES
  // `nextAt` from the trigger, re-arms, persists and broadcasts (§3).
  | { type: 'timer:set'; schedule: TimedMessageInput }
  | { type: 'timer:cancel'; id: string }
  | { type: 'timer:renew'; id: string }
  // Deliver now. Consumes no repeat and does not move nextAt (§2 "The dialog").
  | { type: 'timer:sendNow'; id: string }
  | { type: 'timer:setSessionAutoResume'; sessionId: string; mode: 'on' | 'off' }
  // The composer's Send now with nothing armed — no schedule is created.
  | { type: 'timer:sendOnce'; sessionId: string; message: string }
  // Resolve a limit offer. A NO-OP when the session's episode is already resolved, which is
  // what makes two windows clicking "Resume then" produce one schedule (§3, §4).
  | { type: 'timer:offer'; sessionId: string; action: 'arm' | 'dismiss' }
  // Conduit MCP server: the human composes as `you`; reads skip the participation filter because
  // the human sees every thread (plan Decisions).
  | {
      type: 'mcp:compose';
      requestId: number;
      /** Native picker tokens for files snapshotted in this window. */
      attachmentTokens?: string[];
      to: Handle[];
      subject?: string;
      body: string;
      priority: Priority;
      kind: MessageKind;
      threadId?: string;
    }
  | { type: 'mcp:thread:get'; requestId: number; threadId: string }
  | { type: 'mcp:markRead'; messageIds: string[] }
  | { type: 'mcp:allowMore'; threadId: string }
  | { type: 'mcp:pause'; sessionId: string; paused: boolean }
  | { type: 'mcp:attachment:get'; requestId: number; messageId: string; attachmentId: string }
  | { type: 'mcp:retry' }
  | { type: 'mcp:requestAnswer'; requestId: string; answer: AnswerInput }
  | { type: 'mcp:permissionAnswer'; requestId: string; answer: PermissionAnswer }
  | { type: 'mcp:activity:get'; requestId: number; query: ActivityQuery }
  | { type: 'mcp:activity:lookup'; requestId: number; id: string; at: string }
  | {
      type: 'mcp:preview';
      requestId: number;
      sessionId: string;
      intent: PreviewIntent;
      draft: PreviewDraft | null;
      expectedToken: string;
    }
  | { type: 'mcp:replay'; requestId: number; draft: PreviewDraft; expectedToken: string }
  | {
      type: 'mcp:ownerPermissions:get';
      requestId: number;
      state: 'open' | 'closed';
      cursor?: OwnerPermissionCursor;
    }
  | {
      type: 'mcp:linkCodexThread';
      requestId: number;
      sessionId: string;
      generation: number;
      threadId: string;
    }
  | { type: 'mcp:codexPostureQuery'; requestId: number; sessionId: string; generation: number }
  | {
      type: 'mcp:saveAssignment';
      requestId: number;
      point: AssignmentPoint;
      assignment: Assignment | null;
      expectedToken: string;
      nativeReview?: string;
    }
  | {
      type: 'mcp:saveProfile';
      requestId: number;
      profile: Profile;
      expectedToken: string;
      nativeReview?: string;
    }
  | {
      type: 'mcp:deleteProfile';
      requestId: number;
      profileId: ProfileId;
      replacement: ProfileId;
      expectedToken: string;
      nativeReview?: string;
    }
  | {
      type: 'mcp:reviewLocalPolicy';
      requestId: number;
      expectedToken: string;
      edit: LocalPolicyEdit;
    }
  | { type: 'mcp:policyRetry'; requestId: number }
  | { type: 'mcp:acknowledgeMigration'; requestId: number; expectedToken: string }
  | { type: 'mcp:dismissNativeImpact'; requestId: number; id: string }
  | {
      type: 'mcp:grantLifecycle';
      requestId: number;
      operation:
        | {
            kind: 'extend' | 'renew' | 'revoke';
            id: string;
            revision: number;
            expectedToken: string;
          }
        | { kind: 'undo'; token: string };
    }
  | { type: 'mcp:revokeGrant'; requestId: number; grantId: string; machine?: string }
  // Discard a machine's draft, or re-apply it on top of that machine's current rules (CON-46).
  | {
      type: 'mcp:remoteEdit';
      requestId: number;
      machine: string;
      expectedToken: string;
      edit: RemotePolicyEdit;
      nativeConsent?: boolean;
    }
  | {
      type: 'mcp:remotePolicy';
      requestId: number;
      machine: string;
      expectedToken: string;
      action: 'discard' | 'reapply' | 'retry-save';
      nativeConsent?: boolean;
    }
  | { type: 'mcp:allowOnce'; requestId: number; activityId: string; at: string }
  | { type: 'mcp:setAway'; away: boolean; until: string | null }
  // Answer from the approval card; counts only from the window the ask was sent to
  // (spec 2026-10-30-conduit-mcp-tool-policy §2.4). The host re-validates every field.
  | { type: 'mcp:askAnswer'; askId: string; answer: AskAnswer }
  // The host re-parses result against the wait's action kind and its window.
  | { type: 'mcp:uiResult'; requestId: string; result: unknown }
  // CONDUIT_E2E=1 ONLY: shift the host's schedule clock and re-evaluate, so the smoke scenario
  // proves interval repeats and the expiry windows in milliseconds instead of hours (§7).
  | { type: 'timer:test'; op: 'advance'; ms: number }
  // Resolve `unpushed` / `branchPoint` to sha endpoints for the picker's pinned rows.
  // `requestId` is latest-wins: the picker fires both presets when it opens.
  | {
      type: 'git:resolveRange';
      sessionId: string;
      preset: RangePreset;
      requestId: number;
      repoRoot?: string;
    }
  | { type: 'rename'; id: string; name: string }
  // Set (or clear) a user-chosen Lucide icon override for a session (D3).
  // `icon` is a Lucide icon name in kebab-case (e.g. "rocket"); null clears the
  // override so the session falls back to its appIcon / agent-derived icon.
  | { type: 'setSessionIcon'; id: string; icon: string | null }
  | { type: 'relaunch'; id: string }
  | { type: 'kill'; id: string }
  | { type: 'duplicate'; id: string } // clone a session (same agent + folder)
  | { type: 'reorderSessions'; order: string[] } // new global session id order
  // Sessions this window currently has on screen (active + split). The host exempts them
  // from "needs you" and treats seeing one as acknowledgment; the sets are per sender
  // window. See docs/specs/archive/2026-08-21-attention-signal-quality.md §4.
  | { type: 'visible'; ids: string[] }
  // This window's line-count demand set; replaces the previous one. Ids are validated host-side.
  | { type: 'changes:subscribe'; sessionIds: string[] }
  // Explicit Retry of one repo's read; the host checks `root` against the session's repos.
  | { type: 'repo:refresh'; sessionId: string; root: string }
  | { type: 'updateSettings'; settings: AppSettings }
  // Key-scoped and sent at once, so a stale window can't revert another window's change (D7). The
  // host forwards only the server's keys (SERVER_SETTINGS_KEYS); C2 imports this file, not the reverse.
  | { type: 'updateServerSettings'; patch: Partial<ServerSettings>; requestId: number }
  // Quick-open corpus: every file under root. `root` must be one of the session's folders or
  // registered repos (host-checked). `fresh` skips the host's short-lived index cache: the
  // renderer sends it after a `fileIndexChanged`, when that cache may predate the change.
  | {
      type: 'searchFiles';
      sessionId: string;
      root: string;
      query: string;
      scope?: IndexScope;
      fresh?: true;
    }
  // Project-wide content search (find-in-files, L5). `requestId` monotonically increases
  // per renderer query so the host can echo it back and the renderer can drop stale replies.
  // `root` is checked as for `searchFiles`.
  | {
      type: 'contentSearch';
      sessionId: string;
      requestId: number;
      root: string;
      query: SearchQuery;
      scope?: IndexScope;
    }
  | { type: 'revealInExplorer'; path: string } // open the OS file manager at path
  | { type: 'openExternalPath'; path: string } // open a file with its OS-default app (shell.openPath)
  | { type: 'openWith'; path: string } // open the OS "Open with…" application chooser for a file
  | { type: 'requestBoard'; path: string } // load <path>/.conduit/board.json (per-project)
  | { type: 'updateBoard'; path: string; board: BoardData }
  | { type: 'requestSpec'; path: string; cardId: string } // load <path>/.conduit/specs/<id>.md
  | { type: 'saveSpec'; path: string; cardId: string; content: string } // persist a card's spec
  | { type: 'requestArchitecture'; path: string } // load <path>/architecture.json
  | { type: 'updateArchitecture'; path: string; doc: ArchDoc }
  // Ask the host whether a `<kind>.proposed.json` sibling exists (N1); the host replies
  // with a `proposal` message. Sent on board/canvas open alongside the canonical request.
  | { type: 'requestProposal'; path: string; kind: 'board' | 'architecture' }
  // Human accepts the proposal: apply the proposed whole document to the canonical file,
  // then delete the proposal. Rejects it: just delete the proposal (canonical untouched).
  | { type: 'acceptProposal'; path: string; kind: 'board' | 'architecture' }
  | { type: 'rejectProposal'; path: string; kind: 'board' | 'architecture' }
  | { type: 'requestPipeline'; path: string } // load <path>/.conduit/pipeline.json (G4)
  | { type: 'updatePipeline'; path: string; config: PipelineConfig } // persist the skill mapping
  // Record a surfaced transition to <path>/.conduit/pipeline-queue.json for an agent to
  // run. Conduit does NOT execute the skill — this is the consumable hook only (G4).
  | {
      type: 'queueTransition';
      path: string;
      cardId: string;
      cardTitle: string;
      from: Stage;
      to: Stage;
      skill: string;
    }
  // Read the project's source files for cross-file navigation. `seeds` (typically the file
  // being opened) orders the reply so their import closure streams first.
  | {
      type: 'indexProject';
      root: string;
      seeds?: string[];
      /** Index only the files the host has not already sent for this root — the `fsChanged`
       *  path. Falls back to a full index when the host holds no record of the root. */
      incremental?: boolean;
    }
  // Drag-and-drop move/copy (D5). Both paths are validated by the host path-guard before
  // any disk mutation runs; the response is a typed ok/error (same shape as fsMutate).
  | { type: 'fsMove'; from: string; to: string }
  | { type: 'fsCopy'; from: string; to: string }
  // Terminal lifecycle + input from the xterm.js instance in the webview.
  // agentId/cwd let the host launch the session's configured agent in its folder
  // (transitional: once sessions are host-owned, the host looks these up itself).
  | {
      type: 'term:start';
      sessionId: string;
      cols: number;
      rows: number;
      agentId?: string;
      cwd?: string;
      /** Absent = 'run', what an older renderer sends. */
      mode?: TermStartMode;
    }
  | { type: 'term:input'; sessionId: string; data: string }
  // The pane's colours and cell size, sent before term:start and on a theme or font change: the
  // server passes them to hc on every attach so it can answer a program's display queries.
  | { type: 'term:facts'; sessionId: string; facts: DisplayFacts }
  | { type: 'term:resize'; sessionId: string; cols: number; rows: number; claim?: boolean }
  | { type: 'term:dispose'; sessionId: string }
  | (GuestNetworkRequest & { type: 'network:guest'; requestId: number })
  | { type: 'mcp:attachments:pick'; requestId: number; keep: string[]; remote: boolean }
  | { type: 'mcp:attachment:save'; requestId: number; messageId: string; attachmentId: string }
  | { type: 'network:get' }
  | { type: 'network:setAlertsMuted'; requestId: number; machineId: string; muted: boolean }
  | {
      type: 'network:setCapability';
      requestId: number;
      machineId: string;
      capability: import('./contracts/remote-principal').Capability;
      on: boolean;
      expectedToken: string;
    }
  | ({ type: 'remote:config'; requestId: number } & ServerMethods['remote.config']['params'])
  | { type: 'remote:update'; requestId: number; machineId: string }
  | { type: 'remote:manage'; requestId: number; attempt: string; machineId: string; op: AgentOp }
  | { type: 'remote:attach'; requestId: number; machineId: string; sessionId: string }
  | { type: 'remote:detach'; viewId: string }
  | { type: 'remote:input'; machineId: string; sessionId: string; data: string }
  | {
      type: 'remote:resize';
      viewId: string;
      machineId: string;
      sessionId: string;
      cols: number;
      rows: number;
      claim: boolean;
    }
  | { type: 'remote:close'; requestId: number; machineId: string; sessionId: string }
  | { type: 'machines:connect'; requestId: number; machine: string }
  | { type: 'machines:disconnect'; requestId: number; machine: string }
  | { type: 'machines:rename'; requestId: number; machineId: string; name: string }
  | { type: 'machines:remove'; requestId: number; machineId: string }
  | { type: 'machines:openNeedsPerson'; requestId: number; target: string }
  | { type: 'machines:sshHosts'; requestId: number }
  | { type: 'machines:setMode'; requestId: number; machineId: string; mode: MachineMode }
  | {
      type: 'machines:openSetupPane';
      requestId: number;
      machineId: string;
      cli: AgentCli;
      step: AgentSetupStep;
    }
  | { type: 'machines:probeAgents'; requestId: number; machineId: string }
  // Remote files (plan CON-43): never readDir/readFile, so no path-keyed local code sees them.
  | { type: 'remoteFs:list'; requestId: number; machineId: string; sessionId: string; path: string }
  | { type: 'remoteFs:read'; requestId: number; machineId: string; sessionId: string; path: string }
  | {
      type: 'remoteFs:write';
      requestId: number;
      machineId: string;
      sessionId: string;
      path: string;
      data: string;
      /** The hash the editor loaded, or B's currentHash for a Re-apply; null creates. */
      expect: string | null;
    }
  | { type: 'remoteFs:watch'; key: string; machineId: string; sessionId: string; path: string }
  | { type: 'remoteFs:unwatch'; key: string }
  | {
      type: 'remoteGit:request';
      requestId: number;
      machineId: string;
      sessionId: string;
      root: string;
      op: GitOp;
      args: GitReqArgs;
    }
  | { type: 'updateCheck' }
  | { type: 'updateRelaunch' }
  // Replies to `confirmQuit`, each disarming one guard timeout (dirty-quit-guard spec §2).
  | { type: 'quitAck'; requestId: number }
  | { type: 'quitDialogShown'; requestId: number }
  | { type: 'quitDecision'; requestId: number; proceed: boolean; stopAgents?: boolean }
  | { type: 'server:retry' }
  | { type: 'server:restartService' }
  | { type: 'server:stopAllAndContinue' }
  | { type: 'server:restartAgentsToUpdate' }
  | { type: 'stopAgentsFailureDecision'; requestId: number; choice: 'retry' | 'leave' | 'cancel' }
  // The palette's "Quit and stop all agents": a quit through the close guard that ends in stopAll.
  | { type: 'app:quitAndStopAgents' }
  | { type: 'session:retryLaunch'; sessionId: string }
  | ({ type: 'session:resolveConversationResume' } & ResolveConversationResume)
  | { type: 'session:discardLaunch'; sessionId: string }
  // D11: cheap existence check for terminal path-link validation. The host replies with
  // `pathExistsResult`. This is a read-only check (no write surface); the host uses
  // fs.existsSync without workspace-containment validation because the renderer can
  // already open any path via readFile (which is unguarded by workspace roots).
  | { type: 'pathExists'; path: string }
  // Resolve terminal path tokens (batched per logical line) against every session root. Each
  // token is its ordered alternative raws. Host replies with `resolvePathTokenResult`.
  // Read-only, like `pathExists`.
  | {
      type: 'resolvePathToken';
      sessionId: string;
      requestId: number;
      /** target 'uri': an OSC 8 / file:// target (alts[0]), decoded and confined host-side to the
       *  session's user-chosen roots; sent at click time, never cached (plan T8.3). */
      tokens: Array<{ alts: string[]; target?: 'uri' }>;
    }
  // terminal-commit-link: validate terminal commit-hash candidates (batched per rendered line)
  // as real commit objects in the session's active repo. Host replies with
  // `validateCommitsResult`. Read-only (cat-file/rev-parse), like `resolvePathToken`. Spec §3.2.
  | { type: 'validateCommits'; sessionId: string; tokens: string[] }
  // Multi-window (Slice A): open a new, empty Conduit window. The host owns the window
  // registry; the new window owns no sessions until the user starts one in it.
  | { type: 'win:new' }
  | { type: 'menu:state'; state: MenuState }
  // The sender window's sidebar UI changed; the host validates it and persists it with that
  // window's layout entry.
  | { type: 'window:sidebar'; sidebarUi: SidebarUiState }
  // Multi-window (Slice B): move a live session to another window WITHOUT restarting its
  // PTY. The host reassigns ownership (the sessionId/React key never changes, so no remount
  // kills the ConPTY child); `kind:'new'` spawns a fresh window as the target.
  | {
      type: 'session:move';
      sessionId: string;
      target: { kind: 'new' } | { kind: 'window'; windowId: number };
    }
  // Multi-window (Slice C): a session tab's drag ended at global SCREEN coords. HTML5 DnD
  // doesn't cross BrowserWindow bounds, so the renderer reports the drop point and the host
  // hit-tests it: over another window → move there (reuses session:move's effects); over no
  // window (empty desktop) → tear out a new window at the point; over the SOURCE window →
  // no-op (an in-strip reorder already handled it). The host resolves the source window from
  // e.sender — no windowId in the payload.
  | { type: 'session:dragEnd'; sessionId: string; screenX: number; screenY: number }
  // Branch switcher (git-indicator Slice B). Fetch the dropdown's branch list for a
  // session's activeCwd; the host replies with `git:refsResult` to the requesting window.
  | { type: 'git:refs'; sessionId: string; repoRoot?: string; requestId?: number }
  // Request an in-place branch switch. `target` is a discriminated union so a future
  // `worktree` kind slots in without a breaking change (only `branch` is implemented). The
  // host validates `ref` against its own enumerated branch set, refuses if the session is
  // busy or the tree is dirty, else runs `git checkout` out-of-band. Replies `git:switchResult`.
  | {
      type: 'git:switch';
      sessionId: string;
      target: { kind: 'branch'; ref: string };
      repoRoot?: string;
    }
  // Multi-repo picker: pin the active repo to `repoRoot` (host validates against the detected
  // set), clear the pin, or report a context path so the host auto-follows the containing repo.
  | { type: 'repo:pin'; sessionId: string; repoRoot: string }
  | { type: 'repo:unpin'; sessionId: string }
  | { type: 'repo:context'; sessionId: string; path: string }
  // Fetch a local image referenced by an open markdown doc, resolved renderer-side to an
  // absolute `path` (see webview/md-links.ts resolveMdImage). The host reads it via the same
  // `readFile` path as any served file (image branch → data URL, size-capped) and replies with
  // a `md:imageResult` tagged by `requestId`. Read-only, like `pathExists`/`resolvePathToken`.
  | { type: 'md:image'; requestId: number; path: string }
  // Resolve one module specifier the way Node/TS would, from the file that imports it, and
  // index what it finds on demand. Sent only when a navigation MISSED — see
  // docs/specs/archive/2026-08-21-goto-definition-flows.md §1-2.
  | {
      type: 'resolveModule';
      requestId: number;
      sessionId: string;
      /** Absolute path of the importing file (forward slashes). */
      fromFile: string;
      specifier: string;
    }
  // Can this absolute path be previewed as HTML? Same root-confined verdict the protocol
  // handler applies, asked before a guest is created so a refusal has something to render.
  | { type: 'html:canPreview'; requestId: string; path: string }
  | { type: 'html:guestReady'; docId: string; guestId: number }
  // Keyed on the GUEST, not the doc: one process-global preview session serves every
  // window, so a per-doc flag could not be honoured (plan Revision 2 C3).
  | { type: 'html:setNetworkAllowed'; guestId: number; allowed: boolean };

type GuestNetworkMethod =
  | 'pairing.start'
  | 'pairing.join'
  | 'pairing.confirm'
  | 'pairing.decline'
  | 'pairing.cancel'
  | 'shares.setSessionLevel'
  | 'shares.setSpaceLevel'
  | 'shares.setLabel'
  | 'link.renameGuest'
  | 'link.remove';

export type GuestNetworkRequest = {
  [M in GuestNetworkMethod]: { method: M; params: ServerMethods[M]['params'] };
}[GuestNetworkMethod];

export type GuestNetworkResult =
  | { ok: false; message: string; reason?: 'needs_confirmation' }
  | { ok: true; pairingId?: string };

export type ComposePickerResult =
  | { ok: true; files: Array<{ token: string; name: string }> }
  | { ok: false; message: string };
