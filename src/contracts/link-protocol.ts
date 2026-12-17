import { STATUS_TEXT_LIMIT } from '../agent-status-text';
import { parseActivityEntry, parseActivityQuery } from '../conduit-mcp/activity-query';
import { isAskDetail } from '../conduit-mcp/ask-detail';
import {
  GRANT_CHOICE_ON,
  GRANT_FORS,
  GRANT_WHO_KINDS,
  type GrantChoice,
} from '../conduit-mcp/grant-store';
import { AGENT_CLIS } from '../conduit-mcp/install-types';
import { validatePolicyAssignment } from '../conduit-mcp/policy-file';
import type { RequestPriority } from '../conduit-mcp/request-types';
import { CLI_KINDS, isToolName } from '../conduit-mcp/tool-policy';
import type { MessageKind, Presence, Priority } from '../conduit-mcp/types';
import { MAX_ROOTS } from '../folder-validation';
import { MAX_NAME_CHARS } from '../network/addresses';
import type { PlacementConfirm, SpaceRuleChange } from '../placement';
import type {
  CommitNode,
  DirEntryDTO,
  FileContentDTO,
  FileDiffDTO,
  GraphLayout,
  HistoryState,
  RepoSnapshot,
} from '../protocol';
import { BRIEF_MAX_BYTES } from '../role-brief';
import { normalizeSessionLabel } from '../session-agent-identity';
import { isSpaceSyncBody, type SpaceRecord } from '../space-sync';
import type { TerminalImageWire } from '../terminal-attachments';
import type { AgentStatusText, SessionAttentionFacts, SessionIconKind } from '../types';
import {
  LIBRARY_LIMITS,
  LIBRARY_WIRE_OPS,
  type LibraryErrorCode,
  type LibraryWireOp,
} from './library';
import {
  CONFIG_AREAS,
  CONFIG_ERRORS,
  CONFIG_FILE_MAX_BYTES,
  type ConfigArea,
  type ConfigError,
  type ConfigOp,
  type ConfigResult,
  type Consequence,
  REMOTE_SETTINGS_KEYS,
} from './machine-config';
import type { GuestSessionDirectoryRow } from './network-state';
import type { RemotePolicyDoc, RemotePolicySnapshot } from './remote-policy';
import type { Capabilities, Capability } from './remote-principal';

export type { Capabilities, Capability } from './remote-principal';

// see docs/specs/2026-11-14-conduit-network.md — wire version; a major mismatch is `incompatible`
// minor 1 added the hello's platform and version (spec 5.3): a peer at minor 0 omits them.
// minor 2 added the routed `call` / `call.result` frames (spec 5.3, CON-40).
// minor 3 added `request.mirror` / `request.answer` / `request.answered` (spec 5.3, CON-42).
// minor 4 added `fs.req` / `fs.res` / `fs.watch` / `fs.unwatch` / `fs.changed` (spec 5.3, CON-43).
// minor 5 added `policy.changed` / `policy.push` / `policy.pushed` / `policy.revoke` (plan
// 2026-11-16-remote-ssh-rules, Technical decisions 3).
// minor 6 added `git.req` / `git.res` (spec 5.3, CON-45).
// minor 7 added `fs.write`, the `write` fs result, the `conflict` fs error and a read's `hash` (CON-44).
// minor 8 added the routed attach_folder tool (CON-44).
// minor 9 added the hello's `nonce` and the `hello.proof` frame (plan 2026-11-16-remote-ssh-followups, F1).
// minor 10 acknowledges image staging separately from terminal input.
// minor 11 added `library.call` / `library.result`, sent by an ssh remote to its controller (CON-129).
// minor 12 added size ownership; minor 13 added the session detail fields
// (docs/plans/2026-12-16-linked-machines-as-one.plan.md, C1 and C2).
// Minor 14 adds shared-space sync and agent management (shared-spaces plan D3 and D4).
// Minor 15 adds owner answers and configuration (remote-settings plan, E2–E3).
export const LINK_PROTOCOL = { major: 1, minor: 15 } as const;
export const SPACE_SYNC_MIN_MINOR = 14;
export const AGENT_MANAGE_MIN_MINOR = 14;
export const AGENT_OP_MS = 15_000;
export const AGENT_START_MS = 30_000;
export const FOLDER_NAMES_MAX = 1000;
export const CONFIG_MIN_MINOR = 15;
export const OWNER_ANSWER_MIN_MINOR = 15;
/** The lowest peer minor that is sent the session detail fields: an older strict parser drops the snapshot. */
export const SESSION_DETAIL_MIN_MINOR = 13;
export const MUTUAL_LINK_MIN_MINOR = 13;
export const SIZE_OWNER_MIN_MINOR = 12;
/** The lowest peer minor that serves library calls; below it the caller gets `not_supported`. */
export const LIBRARY_MIN_MINOR = 11;
export const DRIVE_ATTACHMENTS_MIN_MINOR = 10;
export const TERMINAL_IMAGE_BYTES = 8 * 1024 * 1024;
export const TERMINAL_IMAGE_COUNT = 8;
/**
 * The lowest peer minor an ssh link accepts: such a peer proves its server key with `hello.proof`.
 * Every ssh-capable build ships this, so no released peer is refused by it.
 */
export const HELLO_PROOF_MIN_MINOR = 9;
/** Bytes of the hello's nonce, which an ssh peer signs into its proof. */
export const HELLO_NONCE_BYTES = 32;
/** The lowest peer minor that serves `call` frames: a routed call to an older peer is refused, not sent. */
export const ROUTED_CALLS_MIN_MINOR = 2;
/** The lowest peer minor that serves a routed attach_folder: an older peer is refused, not sent it. */
export const ROUTED_ATTACH_MIN_MINOR = 8;
/** The lowest peer minor that serves request frames: an older peer gets no mirror and no answers. */
export const REQUEST_MIRROR_MIN_MINOR = 3;
/** The lowest peer minor that serves fs frames: a file request to an older peer is refused, not sent. */
export const FS_MIN_MINOR = 4;
export const FS_OPS = ['list', 'read', 'stat'] as const;
/** The lowest peer minor that writes files: an older peer's files stay read-only (plan CON-44). */
export const FS_WRITE_MIN_MINOR = 7;
/** An `fs.write`'s data, in UTF-8 bytes (spec 5.3: 8 MiB per frame's payload). */
export const FS_WRITE_DATA_MAX = 8 * 1024 * 1024;
/** The lowest peer minor that serves git reads (plan CON-45). */
export const GIT_MIN_MINOR = 6;
export const GIT_OPS = ['status', 'diff', 'log', 'show'] as const;
export type GitOp = (typeof GIT_OPS)[number];
/** One `git.req`'s arguments; which ones apply depends on `op` (plan CON-45 decision 1). */
export interface GitReqArgs {
  /** diff: the file inside `root`. */
  path?: string;
  /** show: the commit. */
  sha?: string;
  /** log: page size and cursor. */
  limit?: number;
  before?: string;
}
/**
 * One `git.res` result. Its payloads are the existing renderer DTOs, which B's own git code built;
 * like `call.result`, the parser checks the shape and the frame limit bounds the size.
 */
export type GitResult =
  /** `snapshot: null` means the folder is in no git repo: an answer, not a failure (CON-45 G4 review). */
  | { op: 'status'; root: string; snapshot: RepoSnapshot | null }
  | { op: 'diff'; file: FileDiffDTO }
  | { op: 'log'; commits: CommitNode[]; layout: GraphLayout; hasMore: boolean; state: HistoryState }
  | { op: 'show'; files: FileDiffDTO[]; truncated: boolean };
export type FsOp = (typeof FS_OPS)[number];
export const FS_ERROR_CODES = [
  'refused',
  'not_found',
  'too_large',
  'unavailable',
  'failed',
  /** fs.write only: the file no longer has the content the editor loaded (RS-D17 a). */
  'conflict',
] as const;
export type FsErrorCode = (typeof FS_ERROR_CODES)[number];
/**
 * An `fs.res` error. `currentHash` comes with `conflict` and only with it: the SHA-256 of the file
 * B has now, or null when it no longer exists, so a Re-apply can name exactly what it overwrites.
 */
export type FsError = { code: FsErrorCode; message: string; currentHash?: string | null };
/** One `fs.res` result; list entries never include a deny-listed name (plan CON-43 decision 3). */
export type FsResult =
  | { op: 'list'; path: string; entries: DirEntryDTO[] }
  | { op: 'read'; file: FileContentDTO }
  | { op: 'stat'; kind: 'file' | 'dir'; size: number; mtimeMs: number }
  /** The SHA-256 of the bytes B wrote: the `expect` of the next save. */
  | { op: 'write'; hash: string };
/** The lowest peer minor that serves policy frames: an older peer gets no snapshot and refuses pushes. */
export const POLICY_MIN_MINOR = 5;
export const LINK_FEATURES = [
  'messaging',
  'monitor',
  'drive',
  'view',
  'native-profile-v1',
] as const;
export type LinkFeature = (typeof LINK_FEATURES)[number];
// The session tools a lead may route to a peer; anything else in a `call` is a malformed frame.
export const ROUTED_TOOLS = [
  'list_agents',
  'open_session',
  'open_terminal',
  'send_input',
  'read_screen',
  'close_session',
  'attach_folder',
] as const;
export type RoutedTool = (typeof ROUTED_TOOLS)[number];
// The argument blob is re-serialized into a tool call on the far side; the cap keeps one frame
// from crowding the link. Result size is bounded by the frame limit instead.
export const CALL_ARGS_MAX_BYTES = 64 * 1024;
const CALL_ID_MAX = 64;
const HANDLE_MAX = 64;
// The mirror is bounded per frame, so a busy peer cannot push an unbounded queue into A's UI.
export const REQUEST_MIRROR_MAX = 200;
// Bodies, drafts and text answers are multi-line, so they are capped in bytes: that is what the
// frame limit and the wire actually count.
export const REQUEST_BODY_MAX_BYTES = 16 * 1024;
export const REQUEST_TITLE_MAX = 256;
export const REQUESTER_MAX = 64;
const REQUEST_ID_MAX = 64;
export const REQUEST_OPTION_LABEL_MAX = 256;
export const REQUEST_OPTION_DESCRIPTION_MAX = 1024;
const REQUEST_TIMESTAMP_MAX = 64;
const ANSWER_OUTCOME_MAX = 64;
const ANSWER_MACHINE_ID_MAX = 64;
export const ANSWER_VALUES_MAX = 8;
export const ANSWER_VALUE_MAX = 256;
export const ANSWER_REASON_MAX = 200;
const PERMISSION_TOOL_MAX = 64;
export const PERMISSION_WHY_MAX = 1024;
const ERROR_CODE_MAX = 64;
const ERROR_MESSAGE_MAX = 1024;
const ERROR_HINT_MAX = 512;
export const LINK_FRAME_MAX_BYTES = 16 * 1024 * 1024;
export const GUEST_HANDSHAKE_MAX_BYTES = 64 * 1024;
export const GUEST_FRAME_BUDGET_BYTES = 64 * 1024 * 1024;
export const GUEST_FRAME_WINDOW_MS = 60_000;
export const LINK_PING_MS = 5_000;
export const LINK_DEGRADED_MS = 10_000;
export const LINK_DOWN_MS = 20_000;
export const PAIRING_WINDOW_MS = 10 * 60_000;
export const PAIRING_WARN_MS = 60_000;
// see docs/plans/2026-11-14-conduit-network-machinery.plan.md §Contracts
export const OUTBOX_TTL_MS = 24 * 60 * 60_000;
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60_000;
export const DEFAULT_NETWORK_PORT = 47391;

export const OWN_DEFAULT_CAPABILITIES: Capabilities = {
  messaging: true,
  monitor: true,
  drive: false,
};
/** Guest links expose only the messaging capability even if the peer advertises more. */
export const GUEST_LABEL_MAX = 256;
export const GUEST_DIRECTORY_MAX = 64;
export const MAX_RECIPIENTS = 10;
export const MAX_ATTACHMENTS = 5;
export const GUEST_CAPABILITIES: Readonly<Capabilities> = {
  messaging: true,
  monitor: false,
  drive: false,
};
export type LinkState =
  | 'connecting'
  | 'up'
  | 'degraded'
  | 'down'
  | 'incompatible'
  | 'identity-changed'
  | 'revoked';

export type HelloOs = 'linux' | 'windows' | 'macos' | 'other';
export type HelloArch = 'x64' | 'arm64' | 'other';
export interface HelloPlatform {
  os: HelloOs;
  arch: HelloArch;
}

export interface HelloFrame {
  t: 'hello';
  protocol: { major: number; minor: number };
  machineId: string;
  /** base64 raw */
  serverKey: string;
  ownerKey: string | null;
  selfName: string;
  features: LinkFeature[];
  /** what the sender enables on this link */
  capabilities: Capabilities;
  /** Absent from a minor-0 peer. An ssh controller reads its os and version from these. */
  platform?: HelloPlatform;
  version?: string;
  /** base64 of HELLO_NONCE_BYTES random bytes, fresh per connection. Absent before minor 7. */
  nonce?: string;
}

/** Node's platform and arch names as the hello spells them; anything else is `other`. */
export function helloPlatform(platform: string, arch: string): HelloPlatform {
  const os: HelloOs =
    platform === 'linux'
      ? 'linux'
      : platform === 'win32'
        ? 'windows'
        : platform === 'darwin'
          ? 'macos'
          : 'other';
  const cpu: HelloArch = arch === 'x64' || arch === 'arm64' ? arch : 'other';
  return { os, arch: cpu };
}

export type AgentOp =
  | { op: 'rename'; sessionId: string; name: string }
  | { op: 'move'; sessionId: string; space: string | null; confirm: PlacementConfirm }
  | { op: 'relaunch' | 'remove'; sessionId: string }
  | {
      op: 'start';
      agentId: string;
      folder: string;
      roots: string[];
      name: string | null;
      space: string | null;
      brief: { kind: 'agent' } | { kind: 'none' } | { kind: 'text'; text: string };
      confirm: PlacementConfirm;
    }
  | { op: 'folders'; path: string | null };

export type AgentOpResult =
  | { op: 'rename' | 'move' | 'relaunch' | 'remove' }
  | { op: 'start'; sessionId: string; droppedRoots: string[] }
  | { op: 'folders'; path: string; parent: string | null; names: string[]; truncated: boolean };

const AGENT_OP_ERRORS = [
  'not_found',
  'invalid_value',
  'space_missing',
  'folder_missing',
  'unknown_agent',
  'launch_failed',
  'launch_unconfirmed',
  'still_running',
  'needs_confirmation',
  'links_unavailable',
  'capability_off',
  'unavailable',
] as const;
export type AgentOpError = (typeof AGENT_OP_ERRORS)[number];

type AgentOpReply =
  | { ok: true; result: AgentOpResult }
  | {
      ok: false;
      error: AgentOpError;
      message: string;
      confirm?: { guests: string[]; rules: SpaceRuleChange[]; guestIds: string[] };
    };

export type LinkFrame =
  | { t: 'space.sync'; first: boolean; records: SpaceRecord[] }
  | { t: 'agent.req'; id: string; op: AgentOp }
  | ({ t: 'agent.res'; id: string } & AgentOpReply)
  | HelloFrame
  /** An ssh peer's signature over our nonce, bound to both machine ids; see server/network/identity.ts. */
  | { t: 'hello.proof'; sig: string }
  | { t: 'ping' }
  | { t: 'pong' }
  | { t: 'bye'; reason: (typeof BYE_REASONS)[number] }
  | { t: 'revoked' }
  /** The owner private key, once, over the first authenticated link (plan decision 10). */
  | { t: 'owner'; publicKey: string; privateKey: string }
  | { t: 'owner.ack' }
  | { t: 'caps'; capabilities: Capabilities }
  | { t: 'msg'; message: WireMessage }
  | { t: 'ack'; messageId: string; recipients: WireRecipientOutcome[] }
  | { t: 'receipt'; messageId: string; handle: string; status: 'noticed' | 'read' | 'undelivered' }
  | { t: 'snapshot'; snapshot: MonitorSnapshot }
  | { t: 'guest.directory'; sessions: GuestSessionDirectoryRow[] }
  | { t: 'view.open'; viewId: string; sessionId: string }
  | {
      t: 'view.opened';
      viewId: string;
      /** base64 */
      firstPaint: string;
      size: { cols: number; rows: number };
      windowsPty: { backend: 'conpty'; buildNumber: number } | null;
    }
  /** base64 */
  | { t: 'view.data'; viewId: string; data: string }
  | { t: 'view.owner'; viewId: string; owner: 'you' | 'other' | 'none'; name: string | null }
  | { t: 'view.size'; viewId: string; size: { cols: number; rows: number } }
  | {
      t: 'view.end';
      viewId: string;
      reason: 'exited' | 'closed' | 'refused' | 'resync';
      exitCode: number | null;
    }
  | { t: 'view.close'; viewId: string }
  | { t: 'drive.input'; sessionId: string; data: string }
  | {
      t: 'drive.size';
      viewId: string;
      sessionId: string;
      cols: number;
      rows: number;
      claim: boolean;
    }
  | { t: 'drive.resize'; sessionId: string; cols: number; rows: number }
  | { t: 'drive.open'; requestId: string; agentId: string; folder: string }
  | { t: 'drive.close'; requestId: string; sessionId: string }
  | {
      t: 'drive.result';
      requestId: string;
      ok: boolean;
      sessionId: string | null;
      error: string | null;
    }
  | { t: 'drive.discard'; sessionId: string; batchId: string }
  | { t: 'drive.stage'; requestId: string; sessionId: string; images: TerminalImageWire[] }
  | {
      t: 'drive.staged';
      requestId: string;
      result: { batchId: string; paths: string[]; windows: boolean } | null;
    }
  /** Forwarded by the lead's machine; `principal.handle` is the only identity on the wire. */
  | {
      t: 'call';
      id: string;
      tool: RoutedTool;
      args: Record<string, unknown>;
      principal: { handle: string };
    }
  | { t: 'call.result'; id: string; ok: true; result: Record<string, unknown> }
  | {
      t: 'call.result';
      id: string;
      ok: false;
      error: { code: string; message: string; retryable: boolean; hint?: string };
    }
  /**
   * A remote's library call for one of its own sessions, sent to its ssh controller, which answers
   * from its library (CON-129). The machine is the link's own; only the session id and handle travel.
   */
  | {
      t: 'library.call';
      id: string;
      op: LibraryWireOp;
      sessionId: string;
      handle: string;
      args: Record<string, unknown>;
    }
  | { t: 'library.result'; id: string; ok: true; result: Record<string, unknown> }
  | {
      t: 'library.result';
      id: string;
      ok: false;
      error: { code: LibraryErrorCode; message: string; hint?: string };
    }
  /** A file request from A's owner, served only on an inbound ssh controller link (plan CON-43). */
  | { t: 'fs.req'; id: string; op: FsOp; sessionId: string; path: string }
  | { t: 'fs.res'; id: string; ok: true; result: FsResult }
  | { t: 'fs.res'; id: string; ok: false; error: FsError }
  /**
   * A save from A's owner, served like fs.req. `expect` is the SHA-256 of the content the editor
   * loaded, or null for "create; it must not exist yet". Never replayed (plan CON-44 decision 1).
   */
  | {
      t: 'fs.write';
      id: string;
      sessionId: string;
      path: string;
      data: string;
      expect: string | null;
    }
  /** Re-sent by A after a reconnect, never replayed; B drops a link's watches when it goes down. */
  | { t: 'fs.watch'; watchId: string; sessionId: string; path: string }
  | { t: 'fs.unwatch'; watchId: string }
  /** Changed paths under a watch; an empty list means "re-read everything under it". */
  | { t: 'fs.changed'; watchId: string; paths: string[] }
  /** A read of B's git state for a session's repo, served like fs.req (plan CON-45). */
  | { t: 'git.req'; id: string; op: GitOp; sessionId: string; root: string; args: GitReqArgs }
  | { t: 'git.res'; id: string; ok: true; result: GitResult }
  | { t: 'git.res'; id: string; ok: false; error: { code: FsErrorCode; message: string } }
  | { t: 'config.req'; id: string; op: ConfigOp }
  | { t: 'config.res'; id: string; ok: true; result: ConfigResult }
  | {
      t: 'config.res';
      id: string;
      ok: false;
      error: ConfigError;
      message: string;
      key?: string;
      consequences?: Consequence[];
      current?: ConfigResult;
    }
  | { t: 'config.changed'; revs: Partial<Record<ConfigArea, string>> }
  /** B's open requests plus those that ended in the last 10 min; a newer seq replaces the old set. */
  | { t: 'request.mirror'; seq: number; requests: RequestMirror[] }
  /** A's owner answering a mirrored request on B. Never replayed: a drop is `peer_unreachable`. */
  | { t: 'request.answer'; answerId: string; requestId: string; answer: RequestAnswerBody }
  | { t: 'request.answered'; answerId: string; ok: true }
  | {
      t: 'request.answered';
      answerId: string;
      ok: false;
      error: { code: string; message: string; retryable: boolean; hint?: string };
    }
  /** Sent by the machine that owns the policy to the controllers that dialed it in. */
  | ({ t: 'policy.changed' } & RemotePolicySnapshot)
  /** `baseRev` is the revision the edit started from; a different current rev is a conflict. */
  | { t: 'policy.push'; id: string; baseRev: number; doc: RemotePolicyDoc }
  | { t: 'policy.pushed'; id: string; ok: true; rev: number }
  | {
      t: 'policy.pushed';
      id: string;
      ok: false;
      error: { code: string; message: string; retryable: boolean; hint?: string };
      current?: { rev: number; doc: RemotePolicyDoc };
    }
  | { t: 'policy.revoke'; id: string; grantId: string };

export const REQUEST_MIRROR_KINDS = [
  'confirm',
  'choose',
  'text',
  'review',
  'attend',
  'permission',
] as const;
export type RequestMirrorKind = (typeof REQUEST_MIRROR_KINDS)[number];
export const REQUEST_MIRROR_STATES = [
  'open',
  'answered',
  'expired',
  'withdrawn',
  'superseded',
  'resolved',
  'orphaned',
] as const;
export type RequestMirrorState = (typeof REQUEST_MIRROR_STATES)[number];

/** See the remote-settings plan, E2, for the owner-only fields. */
export interface RequestMirror {
  id: string;
  kind: RequestMirrorKind;
  title: string;
  body: string;
  options: { label: string; description?: string }[];
  multi: boolean;
  draft: string | null;
  priority: 'normal' | 'urgent';
  createdAt: string;
  expiresAt: string | null;
  /** A display string, e.g. `handle@machine`; never parsed back into an identity. */
  requester: string;
  state: RequestMirrorState;
  sessionId?: string;
  answer: {
    outcome: string;
    text?: string;
    values?: string[];
    reason?: string;
    at: string;
    by?: 'you' | 'machine' | 'default';
    byName?: string;
    byMachineId?: string;
  } | null;
  permission: {
    tool: string;
    why: string;
    grantable: boolean;
    detail?: string;
    choices?: GrantChoice[];
    canDenySession?: boolean;
  } | null;
}

export interface RequestAnswerBody {
  outcome: string;
  text?: string;
  values?: string[];
  reason?: string;
  grant?: boolean;
  grantChoice?: GrantChoice;
  scope?: 'session';
}

export interface WireMessage {
  messageId: string;
  threadId: string;
  /** handle on origin */
  from: string;
  /** local handles on the receiver */
  to: string[];
  subject: string;
  kind: MessageKind;
  priority: Priority;
  sentAt: string;
  body: string;
  attachments: { name: string; mime: string; data: string /* base64 */ }[];
}

export interface WireRecipientOutcome {
  handle: string;
  status: 'delivered' | 'refused';
  reason:
    | 'unknown_session'
    | 'not_messageable'
    | 'messaging_off'
    | 'capability_off'
    | 'thread_limit'
    | 'rate_limited'
    | null;
}

export interface MonitorSession {
  sessionId: string;
  handle: string | null;
  label: string;
  agent: string;
  presence: Presence;
  messaging: 'connected' | 'unavailable';
  messageable: boolean;
  notices: 'typed' | 'pull';
  home: string;
  roots: string[];
  attention: SessionAttentionFacts;
  completions: number;
  limit: { state: string; resumeAt: string | null } | null;
  status: 'running' | 'exited' | 'stale';
  /**
   * Who opened it, for the peer's "opened by" view: a local opener's handle (machineId null) or a
   * remote lead's. Absent from a peer below minor 2, which never sent it.
   */
  openedBy?: MonitorOpener | null;
  /** The fields below are absent below SESSION_DETAIL_MIN_MINOR. Times are epoch milliseconds. */
  createdAt?: number;
  lastActiveAt?: number;
  /** The text for the session's current state, at most STATUS_TEXT_LIMIT characters. */
  statusText?: AgentStatusText;
  /** `override` is a kebab-case Lucide name. */
  icon?: { kind: SessionIconKind | null; override: string | null };
  /** Shared-space identity, available to peers supporting D3. */
  space?: { sharedId: string; name: string } | null;
}

export interface MonitorOpener {
  handle: string;
  machineId: string | null;
}

export interface MonitorSnapshot {
  seq: number;
  sessions: MonitorSession[];
  requests: {
    requestId: string;
    type: string;
    summary: string;
    sessionHandle: string | null;
    createdAt: string;
    priority?: RequestPriority;
  }[];
  youUnread: number;
  ownerPresence: 'here' | 'away';
  /** for drive.open */
  agents: { id: string; label: string }[];
}

export function isTerminalAttachmentPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    Array.from(value).every((char) => char >= ' ' && (char < '\x7f' || char >= '\xa0'))
  );
}

/**
 * Strict validator for an incoming frame. Anything that is not exactly one of the shapes above
 * (unknown `t`, missing or ill-typed field, extra key at any level) is null, so a peer cannot
 * smuggle fields past a typed handler.
 */
export function parseLinkFrame(raw: unknown, guestHello = false): LinkFrame | null {
  if (!isRec(raw) || typeof raw.t !== 'string') return null;
  switch (raw.t) {
    case 'config.req':
      return frame(raw, 'config.req', ['id', 'op'], (r) => isCallId(r.id) && isConfigOp(r.op))
        ? raw
        : null;
    case 'config.res':
      if (raw.ok === true) {
        return frame(
          raw,
          'config.res',
          ['id', 'ok', 'result'],
          (r) => isCallId(r.id) && isConfigResult(r.result),
        )
          ? raw
          : null;
      }
      return isCallId(raw.id) &&
        raw.ok === false &&
        hasKeys(raw, ['t', 'id', 'ok', 'error', 'message'], ['key', 'consequences', 'current']) &&
        oneOf(raw.error, CONFIG_ERRORS) &&
        str(raw.message) &&
        optional(raw, 'key', str) &&
        optional(raw, 'consequences', isConsequences) &&
        optional(raw, 'current', isConfigResult)
        ? (raw as FrameOf<'config.res'>)
        : null;
    case 'config.changed':
      return frame(
        raw,
        'config.changed',
        ['revs'],
        (r) => hasKeys(r.revs, [], CONFIG_AREAS) && Object.values(r.revs).every(isConfigRev),
      )
        ? raw
        : null;
    case 'agent.req':
      return frame(raw, 'agent.req', ['id', 'op'], (r) => isCallId(r.id) && isAgentOp(r.op))
        ? raw
        : null;
    case 'agent.res':
      return parseAgentReply(raw);
    case 'space.sync':
      return frame(raw, 'space.sync', ['first', 'records'], ({ first, records }) =>
        isSpaceSyncBody({ first, records }),
      )
        ? raw
        : null;
    case 'hello':
      return parseHello(raw, guestHello);
    case 'hello.proof':
      return frame(raw, 'hello.proof', ['sig'], (r) => isBase64Bytes(r.sig, PROOF_SIG_BYTES))
        ? raw
        : null;
    case 'ping':
    case 'pong':
    case 'revoked':
    case 'owner.ack':
      return frame(raw, raw.t, [], () => true) ? raw : null;
    case 'bye':
      return frame(raw, 'bye', ['reason'], (r) => oneOf(r.reason, BYE_REASONS)) ? raw : null;
    case 'owner':
      return frame(
        raw,
        'owner',
        ['publicKey', 'privateKey'],
        (r) => str(r.publicKey) && str(r.privateKey),
      )
        ? raw
        : null;
    case 'caps':
      return frame(raw, 'caps', ['capabilities'], (r) => isCapabilities(r.capabilities))
        ? raw
        : null;
    case 'msg':
      return frame(raw, 'msg', ['message'], (r) => isWireMessage(r.message)) ? raw : null;
    case 'ack':
      return frame(
        raw,
        'ack',
        ['messageId', 'recipients'],
        (r) => str(r.messageId) && arrayOf(r.recipients, isRecipientOutcome),
      )
        ? raw
        : null;
    case 'receipt':
      return frame(
        raw,
        'receipt',
        ['messageId', 'handle', 'status'],
        (r) => str(r.messageId) && str(r.handle) && oneOf(r.status, RECEIPT_STATUSES),
      )
        ? raw
        : null;
    case 'guest.directory': {
      if (
        !frame(
          raw,
          'guest.directory',
          ['sessions'],
          (r) =>
            Array.isArray(r.sessions) &&
            r.sessions.length <= GUEST_DIRECTORY_MAX &&
            arrayOf(
              r.sessions,
              (v) =>
                hasKeys(v, ['handle', 'label', 'tasks']) &&
                typeof v.handle === 'string' &&
                isPrintableCapped(v.handle, HANDLE_MAX) &&
                v.handle !== 'you' &&
                BARE_HANDLE.test(v.handle) &&
                isPrintableCapped(v.label, GUEST_LABEL_MAX) &&
                bool(v.tasks),
            ),
        )
      )
        return null;
      const rows = new Map<string, GuestSessionDirectoryRow>();
      for (const row of raw.sessions) if (!rows.has(row.handle)) rows.set(row.handle, row);
      return { t: 'guest.directory', sessions: [...rows.values()] };
    }
    case 'snapshot':
      return frame(raw, 'snapshot', ['snapshot'], (r) => isSnapshot(r.snapshot)) ? raw : null;
    case 'view.open':
      return frame(
        raw,
        'view.open',
        ['viewId', 'sessionId'],
        (r) => str(r.viewId) && str(r.sessionId),
      )
        ? raw
        : null;
    case 'view.opened':
      return frame(
        raw,
        'view.opened',
        ['viewId', 'firstPaint', 'size', 'windowsPty'],
        (r) => str(r.viewId) && str(r.firstPaint) && isSize(r.size) && isWindowsPty(r.windowsPty),
      )
        ? raw
        : null;
    case 'view.data':
      return frame(raw, 'view.data', ['viewId', 'data'], (r) => str(r.viewId) && str(r.data))
        ? raw
        : null;
    case 'view.owner':
      return frame(
        raw,
        'view.owner',
        ['viewId', 'owner', 'name'],
        (r) =>
          str(r.viewId) &&
          oneOf(r.owner, ['you', 'other', 'none']) &&
          nullable(
            r.name,
            (name) => str(name) && name.length <= MAX_NAME_CHARS && !/\p{Cc}/u.test(name),
          ),
      )
        ? raw
        : null;
    case 'view.size':
      return frame(raw, 'view.size', ['viewId', 'size'], (r) => str(r.viewId) && isSize(r.size))
        ? raw
        : null;
    case 'view.end':
      return frame(
        raw,
        'view.end',
        ['viewId', 'reason', 'exitCode'],
        (r) => str(r.viewId) && oneOf(r.reason, VIEW_END_REASONS) && nullable(r.exitCode, num),
      )
        ? raw
        : null;
    case 'view.close':
      return frame(raw, 'view.close', ['viewId'], (r) => str(r.viewId)) ? raw : null;
    case 'drive.input':
      return frame(
        raw,
        'drive.input',
        ['sessionId', 'data'],
        (r) => str(r.sessionId) && str(r.data),
      )
        ? raw
        : null;
    case 'drive.size':
      return frame(
        raw,
        'drive.size',
        ['viewId', 'sessionId', 'cols', 'rows', 'claim'],
        (r) =>
          str(r.viewId) &&
          str(r.sessionId) &&
          dim(r.cols) &&
          dim(r.rows) &&
          typeof r.claim === 'boolean',
      )
        ? raw
        : null;
    case 'drive.resize':
      return frame(
        raw,
        'drive.resize',
        ['sessionId', 'cols', 'rows'],
        (r) => str(r.sessionId) && dim(r.cols) && dim(r.rows),
      )
        ? raw
        : null;
    case 'drive.open':
      return frame(
        raw,
        'drive.open',
        ['requestId', 'agentId', 'folder'],
        (r) => str(r.requestId) && str(r.agentId) && str(r.folder),
      )
        ? raw
        : null;
    case 'drive.close':
      return frame(
        raw,
        'drive.close',
        ['requestId', 'sessionId'],
        (r) => str(r.requestId) && str(r.sessionId),
      )
        ? raw
        : null;
    case 'drive.stage':
      return frame(
        raw,
        'drive.stage',
        ['requestId', 'sessionId', 'images'],
        (r) =>
          str(r.requestId) &&
          str(r.sessionId) &&
          Array.isArray(r.images) &&
          r.images.length > 0 &&
          r.images.length <= TERMINAL_IMAGE_COUNT &&
          r.images.every(
            (image: unknown) =>
              hasKeys(image, ['extension', 'base64']) && str(image.extension) && str(image.base64),
          ),
      )
        ? raw
        : null;
    case 'drive.discard':
      return frame(
        raw,
        'drive.discard',
        ['sessionId', 'batchId'],
        (r) => str(r.sessionId) && str(r.batchId) && r.batchId.length <= 64,
      )
        ? raw
        : null;
    case 'drive.staged':
      return frame(
        raw,
        'drive.staged',
        ['requestId', 'result'],
        (r) =>
          str(r.requestId) &&
          (r.result === null ||
            (hasKeys(r.result, ['batchId', 'paths', 'windows']) &&
              str(r.result.batchId) &&
              r.result.batchId.length <= 64 &&
              bool(r.result.windows) &&
              Array.isArray(r.result.paths) &&
              r.result.paths.length > 0 &&
              r.result.paths.length <= TERMINAL_IMAGE_COUNT &&
              r.result.paths.every(isTerminalAttachmentPath))),
      )
        ? raw
        : null;
    case 'drive.result':
      return frame(
        raw,
        'drive.result',
        ['requestId', 'ok', 'sessionId', 'error'],
        (r) =>
          str(r.requestId) && bool(r.ok) && nullable(r.sessionId, str) && nullable(r.error, str),
      )
        ? raw
        : null;
    case 'call':
      return frame(
        raw,
        'call',
        ['id', 'tool', 'args', 'principal'],
        (r) =>
          isCallId(r.id) &&
          oneOf(r.tool, ROUTED_TOOLS) &&
          isCallArgs(r.args) &&
          isCallPrincipal(r.principal),
      )
        ? raw
        : null;
    case 'call.result':
      return parseCallResult(raw);
    case 'library.call':
      return frame(
        raw,
        'library.call',
        ['id', 'op', 'sessionId', 'handle', 'args'],
        (r) =>
          isCallId(r.id) &&
          oneOf(r.op, LIBRARY_WIRE_OPS) &&
          isPrintableCapped(r.sessionId, FS_SESSION_ID_MAX) &&
          isPrintableCapped(r.handle, HANDLE_MAX) &&
          isLibraryArgs(r.args),
      )
        ? raw
        : null;
    case 'library.result':
      return parseLibraryResult(raw);
    case 'request.mirror':
      return frame(
        raw,
        'request.mirror',
        ['seq', 'requests'],
        (r) => int(r.seq) && isRequestList(r.requests),
      )
        ? raw
        : null;
    case 'request.answer':
      return frame(
        raw,
        'request.answer',
        ['answerId', 'requestId', 'answer'],
        (r) =>
          isCallId(r.answerId) &&
          isPrintableCapped(r.requestId, REQUEST_ID_MAX) &&
          isRequestAnswerBody(r.answer),
      )
        ? raw
        : null;
    case 'request.answered':
      return parseRequestAnswered(raw);
    case 'fs.req':
      return frame(
        raw,
        'fs.req',
        ['id', 'op', 'sessionId', 'path'],
        (r) =>
          isCallId(r.id) &&
          oneOf(r.op, FS_OPS) &&
          isPrintableCapped(r.sessionId, FS_SESSION_ID_MAX) &&
          isFsPath(r.path),
      )
        ? raw
        : null;
    case 'fs.res':
      return parseFsRes(raw);
    case 'fs.watch':
      return frame(
        raw,
        'fs.watch',
        ['watchId', 'sessionId', 'path'],
        (r) =>
          isCallId(r.watchId) &&
          isPrintableCapped(r.sessionId, FS_SESSION_ID_MAX) &&
          isFsPath(r.path),
      )
        ? raw
        : null;
    case 'fs.unwatch':
      return frame(raw, 'fs.unwatch', ['watchId'], (r) => isCallId(r.watchId)) ? raw : null;
    case 'fs.write':
      return frame(
        raw,
        'fs.write',
        ['id', 'sessionId', 'path', 'data', 'expect'],
        (r) =>
          isCallId(r.id) &&
          isPrintableCapped(r.sessionId, FS_SESSION_ID_MAX) &&
          isFsPath(r.path) &&
          isWriteData(r.data) &&
          (r.expect === null || isSha256(r.expect)),
      )
        ? raw
        : null;
    case 'fs.changed':
      return frame(
        raw,
        'fs.changed',
        ['watchId', 'paths'],
        (r) =>
          isCallId(r.watchId) &&
          Array.isArray(r.paths) &&
          r.paths.length <= FS_CHANGED_MAX &&
          r.paths.every(isFsPath),
      )
        ? raw
        : null;
    case 'git.req':
      return frame(
        raw,
        'git.req',
        ['id', 'op', 'sessionId', 'root', 'args'],
        (r) =>
          isCallId(r.id) &&
          oneOf(r.op, GIT_OPS) &&
          isPrintableCapped(r.sessionId, FS_SESSION_ID_MAX) &&
          isFsPath(r.root) &&
          isGitArgs(r.op, r.args),
      )
        ? raw
        : null;
    case 'git.res':
      return parseGitRes(raw);
    case 'policy.changed':
      return frame(
        raw,
        'policy.changed',
        ['rev', 'doc', 'grants'],
        (r) => int(r.rev) && isPolicyDoc(r.doc) && arrayOf(r.grants, isGrantView),
      )
        ? raw
        : null;
    case 'policy.push':
      return frame(
        raw,
        'policy.push',
        ['id', 'baseRev', 'doc'],
        (r) => isCallId(r.id) && int(r.baseRev) && isPolicyDoc(r.doc),
      )
        ? raw
        : null;
    case 'policy.pushed':
      return parsePolicyPushed(raw);
    case 'policy.revoke':
      return frame(
        raw,
        'policy.revoke',
        ['id', 'grantId'],
        (r) => isCallId(r.id) && isPrintableCapped(r.grantId, POLICY_ID_MAX),
      )
        ? raw
        : null;
    default:
      return null;
  }
}

const GIT_SHA = /^[0-9a-f]{7,40}$/;
const GIT_LOG_MAX = 500;

/** Each op takes exactly its own arguments, so a request can't carry one the server would ignore. */
function isGitArgs(op: unknown, v: unknown): boolean {
  switch (op) {
    case 'status':
      return hasKeys(v, []);
    case 'diff':
      return hasKeys(v, ['path']) && isFsPath(v.path);
    case 'show':
      return hasKeys(v, ['sha']) && str(v.sha) && GIT_SHA.test(v.sha);
    case 'log':
      return (
        hasKeys(v, [], ['limit', 'before']) &&
        (v.limit === undefined || (int(v.limit) && v.limit >= 1 && v.limit <= GIT_LOG_MAX)) &&
        (v.before === undefined || (str(v.before) && GIT_SHA.test(v.before)))
      );
    default:
      return false;
  }
}

/** `ok` picks the variant; the result's op picks its fields (payloads are B's own DTOs, see GitResult). */
function parseGitRes(r: Rec): LinkFrame | null {
  if (!isCallId(r.id) || !bool(r.ok)) return null;
  if (!r.ok)
    return frame(r, 'git.res', ['id', 'ok', 'error'], (x) => isFsError(x.error)) ? r : null;
  return frame(r, 'git.res', ['id', 'ok', 'result'], (x) => isGitResult(x.result)) ? r : null;
}

function isGitResult(v: unknown): boolean {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'status':
      return (
        hasKeys(v, ['op', 'root', 'snapshot']) &&
        isFsPath(v.root) &&
        (v.snapshot === null || isRec(v.snapshot))
      );
    case 'diff':
      return hasKeys(v, ['op', 'file']) && isRec(v.file);
    case 'log':
      return (
        hasKeys(v, ['op', 'commits', 'layout', 'hasMore', 'state']) &&
        Array.isArray(v.commits) &&
        isRec(v.layout) &&
        bool(v.hasMore) &&
        oneOf(v.state, ['ok', 'empty', 'error'] as const)
      );
    case 'show':
      return (
        hasKeys(v, ['op', 'files', 'truncated']) && arrayOf(v.files, isRec) && bool(v.truncated)
      );
    default:
      return false;
  }
}

// ---- validator helpers (private) ----

type Rec = Record<string, unknown>;
type FrameOf<T extends LinkFrame['t']> = Extract<LinkFrame, { t: T }>;

const isAgentId = (v: unknown): boolean => isPrintableCapped(v, 128);
const isAgentName = (v: unknown): boolean => str(v) && normalizeSessionLabel(v) !== undefined;
const isAgentPath = (v: unknown): boolean =>
  str(v) && isFsPath(v) && /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/u.test(v);
const isAgentSpaceId = (v: unknown): boolean => isPrintableCapped(v, 64);
const isPlacementList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 256 && v.every((id) => isPrintableCapped(id, 512));

function isAgentBrief(v: unknown): boolean {
  if (!isRec(v)) return false;
  if (v.kind === 'agent' || v.kind === 'none') return hasKeys(v, ['kind']);
  return (
    v.kind === 'text' &&
    hasKeys(v, ['kind', 'text']) &&
    str(v.text) &&
    v.text.length <= BRIEF_MAX_BYTES &&
    new TextEncoder().encode(v.text).length <= BRIEF_MAX_BYTES
  );
}

function isAgentOp(v: unknown): v is AgentOp {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'rename':
      return (
        hasKeys(v, ['op', 'sessionId', 'name']) &&
        isWireSessionId(v.sessionId) &&
        isAgentName(v.name)
      );
    case 'move':
      return (
        hasKeys(v, ['op', 'sessionId', 'space', 'confirm']) &&
        isWireSessionId(v.sessionId) &&
        nullable(v.space, isAgentSpaceId) &&
        isPlacementConfirm(v.confirm)
      );
    case 'relaunch':
    case 'remove':
      return hasKeys(v, ['op', 'sessionId']) && isWireSessionId(v.sessionId);
    case 'start':
      return (
        hasKeys(v, ['op', 'agentId', 'folder', 'roots', 'name', 'space', 'brief', 'confirm']) &&
        isAgentId(v.agentId) &&
        isAgentPath(v.folder) &&
        Array.isArray(v.roots) &&
        v.roots.length <= MAX_ROOTS &&
        v.roots.every(isAgentPath) &&
        nullable(v.name, isAgentName) &&
        nullable(v.space, isAgentSpaceId) &&
        isAgentBrief(v.brief) &&
        isPlacementConfirm(v.confirm)
      );
    case 'folders':
      return hasKeys(v, ['op', 'path']) && nullable(v.path, isAgentPath);
    default:
      return false;
  }
}

function isPlacementConfirm(v: unknown): boolean {
  return hasKeys(v, ['guests', 'rules']) && isPlacementList(v.guests) && isPlacementList(v.rules);
}

function isAgentOpResult(v: unknown): boolean {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'rename':
    case 'move':
    case 'relaunch':
    case 'remove':
      return hasKeys(v, ['op']);
    case 'start':
      return (
        hasKeys(v, ['op', 'sessionId', 'droppedRoots']) &&
        isWireSessionId(v.sessionId) &&
        Array.isArray(v.droppedRoots) &&
        v.droppedRoots.length <= MAX_ROOTS &&
        v.droppedRoots.every(isAgentPath)
      );
    case 'folders':
      return (
        hasKeys(v, ['op', 'path', 'parent', 'names', 'truncated']) &&
        isAgentPath(v.path) &&
        nullable(v.parent, isAgentPath) &&
        bool(v.truncated) &&
        Array.isArray(v.names) &&
        v.names.length <= FOLDER_NAMES_MAX &&
        v.names.every(
          (name) =>
            isPrintableCapped(name, FS_NAME_MAX) &&
            !/[\\/]/u.test(name) &&
            name !== '.' &&
            name !== '..',
        )
      );
    default:
      return false;
  }
}

function isAgentOpConfirmation(v: unknown): boolean {
  return (
    hasKeys(v, ['guests', 'guestIds', 'rules']) &&
    isPlacementList(v.guests) &&
    isPlacementList(v.guestIds) &&
    v.guests.length === v.guestIds.length &&
    Array.isArray(v.rules) &&
    v.rules.length <= 256 &&
    v.rules.every(
      (rule) =>
        hasKeys(rule, ['key', 'tool', 'effect']) &&
        isPrintableCapped(rule.key, 512) &&
        isToolName(rule.tool) &&
        oneOf(rule.effect, ['allow_starts', 'limit_stops']),
    )
  );
}

function parseAgentReply(r: Rec): LinkFrame | null {
  if (!isCallId(r.id) || !bool(r.ok)) return null;
  if (r.ok)
    return frame(r, 'agent.res', ['id', 'ok', 'result'], (v) => isAgentOpResult(v.result))
      ? r
      : null;
  if (!oneOf(r.error, AGENT_OP_ERRORS) || !str(r.message) || r.message.length > ERROR_MESSAGE_MAX)
    return null;
  if (r.error === 'needs_confirmation')
    return frame(r, 'agent.res', ['id', 'ok', 'error', 'message', 'confirm'], (v) =>
      isAgentOpConfirmation(v.confirm),
    )
      ? r
      : null;
  return frame(r, 'agent.res', ['id', 'ok', 'error', 'message'], () => true) ? r : null;
}

const BYE_REASONS = [
  'duplicate',
  'revoked',
  'incompatible',
  'shutdown',
  'identity-changed',
  'rate_limited',
] as const;
const RECEIPT_STATUSES = ['noticed', 'read', 'undelivered'] as const;
const VIEW_END_REASONS = ['exited', 'closed', 'refused', 'resync'] as const;
const RECIPIENT_STATUSES = ['delivered', 'refused'] as const;
const RECIPIENT_REASONS = [
  'unknown_session',
  'not_messageable',
  'messaging_off',
  'capability_off',
  'thread_limit',
  'rate_limited',
] as const;
const MESSAGE_KINDS: readonly MessageKind[] = ['inform', 'request', 'question', 'done'];
const PRIORITIES: readonly Priority[] = ['fyi', 'normal', 'urgent'];
const PRESENCES: readonly Presence[] = ['busy', 'idle', 'exited'];
const ATTENTION_REASONS = ['blocked', 'bell', 'stuck'] as const;
const CAPABILITY_KEYS: readonly Capability[] = ['messaging', 'monitor', 'drive'];

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bool = (v: unknown): v is boolean => typeof v === 'boolean';
/** Sizes and counts from a peer reach the PTY and allocations, so only positive integers pass. */
const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const dim = (v: unknown): v is number => int(v) && v >= 1 && v <= 10_000;
const oneOf = <T extends string>(v: unknown, values: readonly T[]): v is T =>
  typeof v === 'string' && (values as readonly string[]).includes(v);
const nullable = (v: unknown, check: (x: unknown) => boolean): boolean => v === null || check(v);
const arrayOf = (v: unknown, check: (x: unknown) => boolean): boolean =>
  Array.isArray(v) && v.every(check);

/** Exactly the required keys, plus any of the optional ones, and nothing else. */
function hasKeys(
  v: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): v is Rec {
  if (!isRec(v)) return false;
  const keys = Object.keys(v);
  return (
    required.every((k) => keys.includes(k)) &&
    keys.every((k) => required.includes(k) || optional.includes(k))
  );
}

/** A top-level frame: its `t` plus exactly its fields, then the field checks. */
function frame<T extends LinkFrame['t']>(
  v: Rec,
  t: T,
  fields: readonly string[],
  check: (r: Rec) => boolean,
): v is Rec & FrameOf<T> {
  return v.t === t && hasKeys(v, ['t', ...fields]) && check(v);
}

/**
 * hello is the one lenient frame: a newer minor version may add fields and features, and the
 * receiver must still read the version to show `incompatible` or "doesn't support" instead of
 * dropping the connection. Unknown keys and features are ignored; every other frame stays strict.
 */
function parseHello(r: Rec, guest: boolean): HelloFrame | null {
  const p = r.protocol;
  const caps = r.capabilities;
  const listed: unknown[] | null = Array.isArray(r.features) ? r.features : null;
  const features = listed?.filter(str) ?? null;
  const ownerKey = r.ownerKey === null ? null : str(r.ownerKey) ? r.ownerKey : undefined;
  // A nonce that is present must be well formed: a malformed one is a malformed hello.
  if (r.nonce !== undefined && !isBase64Bytes(r.nonce, HELLO_NONCE_BYTES)) return null;
  if (
    !isRec(p) ||
    !int(p.major) ||
    !int(p.minor) ||
    !str(r.machineId) ||
    !str(r.serverKey) ||
    ownerKey === undefined ||
    !str(r.selfName) ||
    features === null ||
    features.length !== listed?.length ||
    !isRec(caps) ||
    !bool(caps.messaging) ||
    !bool(caps.monitor) ||
    !bool(caps.drive)
  )
    return null;
  // A malformed platform or version is dropped, not fatal: the hello still shows the version.
  const platform = parseHelloPlatform(r.platform);
  const version = typeof r.version === 'string' && VERSION_SHAPE.test(r.version) ? r.version : null;
  if (
    guest &&
    (r.machineId.length > 64 ||
      r.serverKey.length > 128 ||
      (ownerKey !== null && ownerKey.length > 128) ||
      r.selfName.length > MAX_NAME_CHARS ||
      features.length > 32 ||
      features.some((feature) => feature.length > 64))
  )
    return null;
  return {
    t: 'hello',
    protocol: { major: p.major, minor: p.minor },
    machineId: r.machineId,
    serverKey: r.serverKey,
    ownerKey,
    selfName: r.selfName,
    features: LINK_FEATURES.filter((f) => features.includes(f)),
    capabilities: { messaging: caps.messaging, monitor: caps.monitor, drive: caps.drive },
    ...(platform === null ? {} : { platform }),
    ...(version === null ? {} : { version }),
    ...(typeof r.nonce === 'string' ? { nonce: r.nonce } : {}),
  };
}

const VERSION_SHAPE = /^[A-Za-z0-9._+-]{1,64}$/;
const PROOF_SIG_BYTES = 64;
/**
 * Padded base64 of exactly `bytes` bytes. No Buffer here: this module is also bundled for the
 * renderer, so the length is checked on the text.
 */
function isBase64Bytes(v: unknown, bytes: number): v is string {
  if (!str(v) || v.length !== Math.ceil(bytes / 3) * 4) return false;
  const pad = (3 - (bytes % 3)) % 3;
  return /^[A-Za-z0-9+/]*$/.test(v.slice(0, v.length - pad)) && v.endsWith('='.repeat(pad));
}
const HELLO_OSES = ['linux', 'windows', 'macos', 'other'] as const;
const HELLO_ARCHES = ['x64', 'arm64', 'other'] as const;
const isHelloOs = (v: unknown): v is HelloOs => HELLO_OSES.some((o) => o === v);
const isHelloArch = (v: unknown): v is HelloArch => HELLO_ARCHES.some((a) => a === v);

function parseHelloPlatform(v: unknown): HelloPlatform | null {
  if (!isRec(v) || !isHelloOs(v.os) || !isHelloArch(v.arch)) return null;
  return { os: v.os, arch: v.arch };
}

function isCapabilities(v: unknown): boolean {
  return hasKeys(v, CAPABILITY_KEYS) && CAPABILITY_KEYS.every((k) => bool(v[k]));
}

function isSize(v: unknown): boolean {
  return hasKeys(v, ['cols', 'rows']) && dim(v.cols) && dim(v.rows);
}

function isWindowsPty(v: unknown): boolean {
  return (
    v === null ||
    (hasKeys(v, ['backend', 'buildNumber']) && v.backend === 'conpty' && num(v.buildNumber))
  );
}

function isWireMessage(v: unknown): boolean {
  return (
    hasKeys(v, [
      'messageId',
      'threadId',
      'from',
      'to',
      'subject',
      'kind',
      'priority',
      'sentAt',
      'body',
      'attachments',
    ]) &&
    str(v.messageId) &&
    str(v.threadId) &&
    isBareHandle(v.from) &&
    Array.isArray(v.to) &&
    v.to.length <= MAX_RECIPIENTS &&
    v.to.every(isBareHandle) &&
    str(v.subject) &&
    oneOf(v.kind, MESSAGE_KINDS) &&
    oneOf(v.priority, PRIORITIES) &&
    str(v.sentAt) &&
    str(v.body) &&
    Array.isArray(v.attachments) &&
    v.attachments.length <= MAX_ATTACHMENTS &&
    v.attachments.every(isAttachment)
  );
}

function isAttachment(v: unknown): boolean {
  return hasKeys(v, ['name', 'mime', 'data']) && str(v.name) && str(v.mime) && str(v.data);
}

function isRecipientOutcome(v: unknown): boolean {
  return (
    hasKeys(v, ['handle', 'status', 'reason']) &&
    str(v.handle) &&
    oneOf(v.status, RECIPIENT_STATUSES) &&
    nullable(v.reason, (x) => oneOf(x, RECIPIENT_REASONS))
  );
}

function isAttentionFacts(v: unknown): boolean {
  return (
    hasKeys(v, ['attentionReason', 'completions'], ['stuckReason']) &&
    nullable(v.attentionReason, (x) => oneOf(x, ATTENTION_REASONS)) &&
    num(v.completions) &&
    (v.stuckReason === undefined || str(v.stuckReason))
  );
}

/**
 * A session handle as one machine names its own sessions ('you' included): a peer's handle is
 * shown as `handle@machine`, so one with an `@` or a space would pose as another address.
 */
export const BARE_HANDLE = /^[a-z0-9-]+$/;
export const isBareHandle = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 64 && BARE_HANDLE.test(v);

const isMachineIdShape = (v: unknown): boolean =>
  typeof v === 'string' && /^m-[0-9a-f]{8}$/.test(v);

function isMonitorOpener(v: unknown): boolean {
  return (
    hasKeys(v, ['handle', 'machineId']) &&
    isBareHandle(v.handle) &&
    nullable(v.machineId, isMachineIdShape)
  );
}

const isEpochMs = (v: unknown): v is number => num(v) && v >= 0;
function isStatusText(v: unknown): boolean {
  return (
    hasKeys(v, ['text'], ['more']) &&
    str(v.text) &&
    [...v.text].length <= STATUS_TEXT_LIMIT &&
    (v.more === undefined || int(v.more))
  );
}
// A record, so a new icon kind can't compile here without a decision about older peers.
const SESSION_ICON_KINDS: Record<SessionIconKind, true> = {
  claude: true,
  powershell: true,
  terminal: true,
  codex: true,
  opencode: true,
  cursor: true,
  gemini: true,
  agent: true,
};
const ICON_OVERRIDE_MAX = 64;
function isSessionIcon(v: unknown): boolean {
  return (
    hasKeys(v, ['kind', 'override']) &&
    nullable(v.kind, (x) => str(x) && Object.hasOwn(SESSION_ICON_KINDS, x)) &&
    nullable(
      v.override,
      (x) => str(x) && x.length <= ICON_OVERRIDE_MAX && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x),
    )
  );
}
function isSharedSpace(v: unknown): boolean {
  return (
    hasKeys(v, ['sharedId', 'name']) &&
    str(v.sharedId) &&
    v.sharedId !== '' &&
    str(v.name) &&
    v.name !== ''
  );
}
function isMonitorSession(v: unknown): boolean {
  return (
    hasKeys(
      v,
      [
        'sessionId',
        'handle',
        'label',
        'agent',
        'presence',
        'messaging',
        'messageable',
        'notices',
        'home',
        'roots',
        'attention',
        'completions',
        'limit',
        'status',
      ],
      ['openedBy', 'createdAt', 'lastActiveAt', 'statusText', 'icon', 'space'],
    ) &&
    str(v.sessionId) &&
    nullable(v.handle, isBareHandle) &&
    str(v.label) &&
    str(v.agent) &&
    oneOf(v.presence, PRESENCES) &&
    oneOf(v.messaging, ['connected', 'unavailable'] as const) &&
    bool(v.messageable) &&
    oneOf(v.notices, ['typed', 'pull'] as const) &&
    str(v.home) &&
    arrayOf(v.roots, str) &&
    isAttentionFacts(v.attention) &&
    num(v.completions) &&
    nullable(
      v.limit,
      (x) => hasKeys(x, ['state', 'resumeAt']) && str(x.state) && nullable(x.resumeAt, str),
    ) &&
    oneOf(v.status, ['running', 'exited', 'stale'] as const) &&
    (v.openedBy === undefined || nullable(v.openedBy, isMonitorOpener)) &&
    (v.createdAt === undefined || isEpochMs(v.createdAt)) &&
    (v.lastActiveAt === undefined || isEpochMs(v.lastActiveAt)) &&
    (v.statusText === undefined || isStatusText(v.statusText)) &&
    (v.icon === undefined || isSessionIcon(v.icon)) &&
    (v.space === undefined || nullable(v.space, isSharedSpace))
  );
}

function isSnapshot(v: unknown): boolean {
  return (
    hasKeys(v, ['seq', 'sessions', 'requests', 'youUnread', 'ownerPresence', 'agents']) &&
    num(v.seq) &&
    arrayOf(v.sessions, isMonitorSession) &&
    arrayOf(
      v.requests,
      (x) =>
        hasKeys(x, ['requestId', 'type', 'summary', 'sessionHandle', 'createdAt'], ['priority']) &&
        str(x.requestId) &&
        str(x.type) &&
        str(x.summary) &&
        nullable(x.sessionHandle, str) &&
        str(x.createdAt) &&
        (x.priority === undefined || oneOf(x.priority, ['normal', 'urgent'] as const)),
    ) &&
    num(v.youUnread) &&
    oneOf(v.ownerPresence, ['here', 'away'] as const) &&
    arrayOf(v.agents, (x) => hasKeys(x, ['id', 'label']) && str(x.id) && str(x.label))
  );
}

// Control characters are refused: these strings reach the other machine's UI and its logs.
const PRINTABLE = /^[^\p{Cc}]*$/u;
const isPrintableCapped = (v: unknown, max: number): boolean =>
  str(v) && v.length >= 1 && v.length <= max && PRINTABLE.test(v);

// One rule for every session id that crosses a link, so a lane-local check can't drift from it.
export const isWireSessionId = (v: unknown): v is string => isPrintableCapped(v, FS_SESSION_ID_MAX);

const isCallId = (v: unknown): boolean => isPrintableCapped(v, CALL_ID_MAX);
const POLICY_ID_MAX = 64;

function isCallArgs(v: unknown): boolean {
  return isRec(v) && new TextEncoder().encode(JSON.stringify(v)).byteLength <= CALL_ARGS_MAX_BYTES;
}

/** The principal on the wire is a handle only; the machine id is always the link's own. */
function isCallPrincipal(v: unknown): boolean {
  return hasKeys(v, ['handle']) && isPrintableCapped(v.handle, HANDLE_MAX);
}

const LIBRARY_ERROR_CODES: readonly LibraryErrorCode[] = [
  'not_found',
  'binary',
  'too_large',
  'invalid_args',
  'not_permitted',
  'rate_limited',
  'unreachable',
  'timed_out',
  'not_supported',
];
const LIBRARY_MESSAGE_MAX = 1024;
/** Library args are small by design (a path, a query); the serving side still validates them fully. */
function isLibraryArgs(v: unknown): boolean {
  return isRec(v) && utf8.encode(JSON.stringify(v)).length <= LIBRARY_LIMITS.argsMaxBytes;
}
function isLibraryError(v: unknown): boolean {
  if (!isRec(v) || !oneOf(v.code, LIBRARY_ERROR_CODES)) return false;
  if (!isPrintableCapped(v.message, LIBRARY_MESSAGE_MAX)) return false;
  const keys = Object.keys(v);
  if (!keys.every((k) => k === 'code' || k === 'message' || k === 'hint')) return false;
  return v.hint === undefined || isPrintableCapped(v.hint, LIBRARY_MESSAGE_MAX);
}
/** `ok` picks the variant; each variant has exactly its own field, so the other is an extra key. */
function parseLibraryResult(r: Rec): LinkFrame | null {
  if (!isCallId(r.id) || !bool(r.ok)) return null;
  if (r.ok)
    return frame(r, 'library.result', ['id', 'ok', 'result'], (x) => isRec(x.result)) ? r : null;
  return frame(r, 'library.result', ['id', 'ok', 'error'], (x) => isLibraryError(x.error))
    ? r
    : null;
}

/** `ok` picks the variant; each variant has exactly its own field, so the other is an extra key. */
function parseCallResult(r: Rec): LinkFrame | null {
  if (!isCallId(r.id) || !bool(r.ok)) return null;
  if (r.ok)
    return frame(r, 'call.result', ['id', 'ok', 'result'], (x) => isRec(x.result)) ? r : null;
  return frame(r, 'call.result', ['id', 'ok', 'error'], (x) => isRoutedError(x.error)) ? r : null;
}

// A path names a file on the peer and reaches its file system, so it is printable and bounded; the
// serving side still confines it (src/network/fs-confine.ts) — the parser only bounds the shape.
const FS_PATH_MAX = 4096;
const FS_SESSION_ID_MAX = 64;
const FS_CHANGED_MAX = 256;
const FS_NAME_MAX = 1024;
const isFsPath = (v: unknown): boolean => isPrintableCapped(v, FS_PATH_MAX);

/** `ok` picks the variant; each variant has exactly its own field, so the other is an extra key. */
function parseFsRes(r: Rec): LinkFrame | null {
  if (!isCallId(r.id) || !bool(r.ok)) return null;
  if (r.ok)
    return frame(r, 'fs.res', ['id', 'ok', 'result'], (x) => isFsResult(x.result)) ? r : null;
  return frame(r, 'fs.res', ['id', 'ok', 'error'], (x) => isFsResError(x.error)) ? r : null;
}

/** A content hash on the wire: lowercase SHA-256 hex, as B computes it (plan CON-44 decision 3). */
export const SHA256_HEX = /^[0-9a-f]{64}$/;
const isSha256 = (v: unknown): boolean => str(v) && SHA256_HEX.test(v);
const utf8 = new TextEncoder();
/** Bounded in UTF-8 bytes, as B will write them; the cheap length test skips encoding most saves. */
const isWriteData = (v: unknown): v is string =>
  str(v) && (v.length * 3 <= FS_WRITE_DATA_MAX || utf8.encode(v).length <= FS_WRITE_DATA_MAX);

/** An fs.res error: `currentHash` is present exactly when the code is `conflict`. */
function isFsResError(v: unknown): boolean {
  if (!isRec(v)) return false;
  if (v.code !== 'conflict') return isFsError(v);
  return (
    hasKeys(v, ['code', 'message', 'currentHash']) &&
    str(v.message) &&
    v.message.length <= ERROR_MESSAGE_MAX &&
    (v.currentHash === null || isSha256(v.currentHash))
  );
}

/** An error without a hash: `conflict` answers only an fs.write, through isFsResError. */
function isFsError(v: unknown): boolean {
  return (
    hasKeys(v, ['code', 'message']) &&
    oneOf(v.code, FS_ERROR_CODES) &&
    v.code !== 'conflict' &&
    str(v.message) &&
    v.message.length <= ERROR_MESSAGE_MAX
  );
}

function isFsResult(v: unknown): boolean {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'list':
      return (
        hasKeys(v, ['op', 'path', 'entries']) &&
        isFsPath(v.path) &&
        arrayOf(
          v.entries,
          (e) =>
            hasKeys(e, ['name', 'kind'], ['ignored']) &&
            isPrintableCapped(e.name, FS_NAME_MAX) &&
            oneOf(e.kind, ['dir', 'file'] as const) &&
            (e.ignored === undefined || bool(e.ignored)),
        )
      );
    case 'read':
      return hasKeys(v, ['op', 'file']) && isFileContent(v.file);
    case 'stat':
      return (
        hasKeys(v, ['op', 'kind', 'size', 'mtimeMs']) &&
        oneOf(v.kind, ['file', 'dir'] as const) &&
        int(v.size) &&
        num(v.mtimeMs)
      );
    case 'write':
      return hasKeys(v, ['op', 'hash']) && isSha256(v.hash);
    default:
      return false;
  }
}

/** FileContentDTO as B's file-service builds it (src/protocol.ts); data URLs are bounded by the frame. */
function isFileContent(v: unknown): boolean {
  return (
    hasKeys(
      v,
      ['path', 'content', 'language', 'truncated', 'binary'],
      ['error', 'image', 'pdf', 'window', 'readOnlyReason', 'hash'],
    ) &&
    isFsPath(v.path) &&
    str(v.content) &&
    isPrintableCapped(v.language, 64) &&
    bool(v.truncated) &&
    bool(v.binary) &&
    (v.error === undefined || (str(v.error) && v.error.length <= ERROR_MESSAGE_MAX)) &&
    (v.image === undefined ||
      (hasKeys(v.image, ['mime', 'dataUrl', 'bytes']) &&
        isPrintableCapped(v.image.mime, 128) &&
        str(v.image.dataUrl) &&
        int(v.image.bytes))) &&
    (v.pdf === undefined ||
      (hasKeys(v.pdf, ['dataUrl', 'bytes']) && str(v.pdf.dataUrl) && int(v.pdf.bytes))) &&
    (v.window === undefined || v.window === 'tail') &&
    (v.readOnlyReason === undefined ||
      oneOf(v.readOnlyReason, ['invalid-utf8', 'mixed-eol', 'remote'] as const)) &&
    (v.hash === undefined || isSha256(v.hash))
  );
}

/** `ok` picks the variant: a success carries the new rev, a failure says why and may carry the current doc. */
function parsePolicyPushed(r: Rec): LinkFrame | null {
  if (!isCallId(r.id) || !bool(r.ok)) return null;
  if (r.ok) return frame(r, 'policy.pushed', ['id', 'ok', 'rev'], (x) => int(x.rev)) ? r : null;
  return isPolicyPushedFailure(r) ? r : null;
}

function isPolicyPushedFailure(v: Rec): v is Rec & FrameOf<'policy.pushed'> {
  return (
    hasKeys(v, ['t', 'id', 'ok', 'error'], ['current']) &&
    isRoutedError(v.error) &&
    (v.current === undefined || isPolicyCurrent(v.current))
  );
}

/** Only the frame shape is checked here; the machine that owns the policy validates the doc deeply. */
const SETUP_ITEMS = ['mcp', 'skill', 'hook'] as const;
const SETUP_STATES = [
  'current',
  'outdated',
  'edited',
  'missing',
  'other-conduit',
  'foreign',
  'unreadable',
  'unsupported',
] as const;

const optional = (v: Rec, key: string, check: (value: unknown) => boolean): boolean =>
  !Object.hasOwn(v, key) || check(v[key]);
const isConfigRev = (v: unknown): boolean => isPrintableCapped(v, 128);
const isConfigFile = (v: unknown): boolean => v === 'agents' || v === 'limits';
const isConfigText = (v: unknown): boolean =>
  str(v) && v.length <= CONFIG_FILE_MAX_BYTES && utf8.encode(v).byteLength <= CONFIG_FILE_MAX_BYTES;
const isConsequences = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length <= 2 &&
  v.every((item) => item === 'agents_lose_access' || item === 'native_launch');

function isConfigSettings(v: unknown, partial: boolean): boolean {
  return (
    hasKeys(v, partial ? [] : REMOTE_SETTINGS_KEYS, partial ? REMOTE_SETTINGS_KEYS : []) &&
    Object.entries(v).every(([key, value]) => {
      if (key === 'autoResume') return oneOf(value, ['on', 'ask', 'off']);
      if (key === 'defaultAgentId' || key === 'networkSelfName') return str(value);
      return bool(value);
    })
  );
}

function isConfigAssignment(v: unknown, sessionId: string): boolean {
  if (v === null) return true;
  return (
    hasKeys(v, ['profileId', 'exceptions', 'onScreenOnly'], ['applyNative', 'pinned']) &&
    arrayOf(
      v.exceptions,
      (ex) =>
        hasKeys(ex, ['tool', 'scope', 'rule']) &&
        isRec(ex.scope) &&
        hasKeys(
          ex.scope,
          ['kind'],
          ex.scope.kind === 'anywhere'
            ? []
            : [
                ex.scope.kind === 'space'
                  ? 'projectId'
                  : ex.scope.kind === 'session'
                    ? 'sessionId'
                    : 'path',
              ],
        ) &&
        hasKeys(ex.rule, [], ['decision', 'when', 'reach', 'move']),
    ) &&
    validatePolicyAssignment({ kind: 'session', sessionId }, v) !== null
  );
}

export function isConfigOp(v: unknown): v is ConfigOp {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'settings.get':
    case 'launchers.get':
    case 'launchers.rescan':
    case 'setup.get':
    case 'sessionRules.get':
      return hasKeys(v, ['op']);
    case 'settings.set':
      return (
        hasKeys(v, ['op', 'baseRev', 'patch', 'confirmed']) &&
        isConfigRev(v.baseRev) &&
        isConfigSettings(v.patch, true) &&
        isConsequences(v.confirmed)
      );
    case 'file.get':
      return hasKeys(v, ['op', 'file']) && isConfigFile(v.file);
    case 'file.set':
      return (
        hasKeys(v, ['op', 'file', 'baseRev', 'text']) &&
        isConfigFile(v.file) &&
        isConfigRev(v.baseRev) &&
        isConfigText(v.text)
      );
    case 'launchers.remove':
      return hasKeys(v, ['op', 'id']) && isCallId(v.id);
    case 'launchers.add':
      return (
        hasKeys(v, ['op', 'commandLine', 'label']) && str(v.commandLine) && nullable(v.label, str)
      );
    case 'setup.plan':
      return (
        hasKeys(v, ['op', 'request']) &&
        hasKeys(v.request, ['action'], ['cli', 'item']) &&
        oneOf(v.request.action, ['setup', 'remove', 'replace', 'adopt']) &&
        optional(v.request, 'cli', (cli) => oneOf(cli, AGENT_CLIS)) &&
        optional(v.request, 'item', (item) => oneOf(item, SETUP_ITEMS))
      );
    case 'setup.apply':
      return hasKeys(v, ['op', 'planId']) && isCallId(v.planId);
    case 'sessionRules.set':
      return (
        hasKeys(v, ['op', 'baseRev', 'sessionId', 'assignment', 'confirmed']) &&
        isConfigRev(v.baseRev) &&
        str(v.sessionId) &&
        isWireSessionId(v.sessionId) &&
        isConfigAssignment(v.assignment, v.sessionId) &&
        isConsequences(v.confirmed)
      );
    case 'activity.get': {
      if (!hasKeys(v, ['op', 'query'])) return false;
      const query = parseActivityQuery(v.query);
      return query !== null && (query.limit === undefined || query.limit <= 100);
    }
    default:
      return false;
  }
}

const isSetupHome = (v: unknown): boolean =>
  hasKeys(v, ['path', 'prefix']) && str(v.path) && oneOf(v.prefix, ['~', '%USERPROFILE%']);
const isSetupState = (v: unknown): boolean => oneOf(v, SETUP_STATES);
const isSetupItemStatus = (v: unknown): boolean =>
  hasKeys(v, ['state', 'path'], ['owner', 'errorCode']) &&
  isSetupState(v.state) &&
  str(v.path) &&
  optional(v, 'owner', str) &&
  optional(v, 'errorCode', str);
const isSetupUser = (v: unknown): boolean =>
  hasKeys(v, ['state', 'path'], ['errorCode', 'shadowedBy', 'owner', 'outdated']) &&
  oneOf(v.state, [
    'not-found',
    'not-installed',
    'installed',
    'other-conduit',
    'conflict',
    'error',
  ]) &&
  str(v.path) &&
  optional(v, 'errorCode', str) &&
  optional(v, 'owner', str) &&
  optional(v, 'outdated', bool) &&
  optional(v, 'shadowedBy', (scope) => oneOf(scope, ['project', 'local']));
const isSetupProject = (v: unknown): boolean =>
  hasKeys(v, ['entries', 'installable', 'installPath']) &&
  bool(v.installable) &&
  nullable(v.installPath, str) &&
  arrayOf(
    v.entries,
    (entry) =>
      hasKeys(entry, ['scope', 'state', 'path'], ['errorCode']) &&
      oneOf(entry.scope, ['project', 'local']) &&
      oneOf(entry.state, ['ours', 'other-conduit', 'conflict', 'error']) &&
      str(entry.path) &&
      optional(entry, 'errorCode', str),
  );
const isSetupStatus = (v: unknown): boolean =>
  hasKeys(v, ['home', 'clis', 'attention']) &&
  isSetupHome(v.home) &&
  arrayOf(
    v.clis,
    (cli) =>
      hasKeys(cli, ['cli', 'found', 'user', 'project', 'items']) &&
      oneOf(cli.cli, AGENT_CLIS) &&
      bool(cli.found) &&
      isSetupUser(cli.user) &&
      nullable(cli.project, isSetupProject) &&
      hasKeys(cli.items, SETUP_ITEMS) &&
      Object.values(cli.items).every(isSetupItemStatus),
  ) &&
  arrayOf(
    v.attention,
    (item) =>
      hasKeys(item, ['cli', 'item', 'state']) &&
      oneOf(item.cli, AGENT_CLIS) &&
      oneOf(item.item, SETUP_ITEMS) &&
      isSetupState(item.state),
  );
const isSetupPlan = (v: unknown): boolean =>
  hasKeys(v, ['id', 'home', 'permissions', 'entries']) &&
  isCallId(v.id) &&
  isSetupHome(v.home) &&
  arrayOf(
    v.permissions,
    (permission) =>
      hasKeys(permission, ['cli', 'path'], ['backupPath']) &&
      oneOf(permission.cli, AGENT_CLIS) &&
      str(permission.path) &&
      optional(permission, 'backupPath', str),
  ) &&
  arrayOf(
    v.entries,
    (entry) =>
      hasKeys(entry, ['cli', 'item', 'action', 'path'], ['reason', 'owner', 'backupPath']) &&
      oneOf(entry.cli, AGENT_CLIS) &&
      oneOf(entry.item, SETUP_ITEMS) &&
      oneOf(entry.action, ['add', 'update', 'remove', 'skip']) &&
      str(entry.path) &&
      optional(entry, 'reason', isSetupState) &&
      optional(entry, 'owner', str) &&
      optional(entry, 'backupPath', str),
  );
const isSetupResult = (v: unknown): boolean =>
  isRec(v) &&
  bool(v.ok) &&
  hasKeys(v, v.ok ? ['cli', 'ok', 'notes'] : ['cli', 'ok', 'notes', 'code', 'path']) &&
  oneOf(v.cli, AGENT_CLIS) &&
  arrayOf(v.notes, str) &&
  (v.ok || (str(v.code) && str(v.path)));

function isConfigPoint(v: unknown): boolean {
  if (!isRec(v)) return false;
  switch (v.kind) {
    case 'default':
      return hasKeys(v, ['kind']);
    case 'session':
      return hasKeys(v, ['kind', 'sessionId']) && isWireSessionId(v.sessionId);
    case 'peer':
      return hasKeys(v, ['kind', 'machineId']) && str(v.machineId);
    case 'cli':
      return hasKeys(v, ['kind', 'cli']) && oneOf(v.cli, CLI_KINDS);
    default:
      return false;
  }
}

function isConfigResult(v: unknown): boolean {
  if (!isRec(v)) return false;
  switch (v.op) {
    case 'settings':
      return (
        hasKeys(v, ['op', 'rev', 'values']) &&
        isConfigRev(v.rev) &&
        isConfigSettings(v.values, false)
      );
    case 'file':
      return (
        hasKeys(v, ['op', 'file', 'rev', 'text']) &&
        isConfigFile(v.file) &&
        isConfigRev(v.rev) &&
        isConfigText(v.text)
      );
    case 'launchers':
      return (
        hasKeys(v, ['op', 'rev', 'launchers', 'agents']) &&
        isConfigRev(v.rev) &&
        arrayOf(
          v.launchers,
          (l) =>
            hasKeys(l, ['id', 'kind', 'uses'], ['lastUsed', 'aliases']) &&
            str(l.id) &&
            oneOf(l.kind, ['cli', 'shell', 'config', 'custom']) &&
            int(l.uses) &&
            optional(l, 'lastUsed', int) &&
            optional(l, 'aliases', (aliases) => arrayOf(aliases, str)),
        ) &&
        isNamedConfigRows(v.agents, 'id', 'label')
      );
    case 'setup':
      return hasKeys(v, ['op', 'rev', 'status']) && isConfigRev(v.rev) && isSetupStatus(v.status);
    case 'setupPlan':
      return hasKeys(v, ['op', 'plan']) && isSetupPlan(v.plan);
    case 'setupApplied':
      return hasKeys(v, ['op', 'results']) && arrayOf(v.results, isSetupResult);
    case 'sessionRules':
      return (
        hasKeys(v, ['op', 'rev', 'rows', 'spaces', 'controllers']) &&
        isConfigRev(v.rev) &&
        isNamedConfigRows(v.spaces, 'projectId', 'name') &&
        isNamedConfigRows(v.controllers, 'machineId', 'name') &&
        arrayOf(
          v.rows,
          (row) =>
            hasKeys(row, ['sessionId', 'assignment', 'inheritedPoint', 'inheritedProfileId']) &&
            str(row.sessionId) &&
            isWireSessionId(row.sessionId) &&
            isConfigAssignment(row.assignment, row.sessionId) &&
            isConfigPoint(row.inheritedPoint) &&
            str(row.inheritedProfileId) &&
            /^(?:observer|worker|lead|p-.*)$/.test(row.inheritedProfileId),
        )
      );
    case 'activity':
      return (
        hasKeys(v, ['op', 'page']) &&
        hasKeys(v.page, ['rows', 'next', 'writable', 'error']) &&
        nullable(v.page.next, str) &&
        bool(v.page.writable) &&
        nullable(v.page.error, str) &&
        Array.isArray(v.page.rows) &&
        v.page.rows.length <= 100 &&
        v.page.rows.every(isConfigActivityRow)
      );
    default:
      return false;
  }
}

function isConfigActivityRow(row: unknown): boolean {
  const parsed = parseActivityEntry(row);
  return parsed !== null && sameConfigKeys(row, parsed);
}

function sameConfigKeys(value: unknown, parsed: unknown): boolean {
  if (Array.isArray(parsed)) {
    return (
      Array.isArray(value) &&
      value.length === parsed.length &&
      parsed.every((item, index) => sameConfigKeys(value[index], item))
    );
  }
  if (!isRec(parsed)) return value === parsed;
  return (
    hasKeys(value, Object.keys(parsed)) &&
    Object.entries(parsed).every(([key, item]) => sameConfigKeys(value[key], item))
  );
}

function isNamedConfigRows(v: unknown, id: string, label: string): boolean {
  return arrayOf(v, (row) => hasKeys(row, [id, label]) && str(row[id]) && str(row[label]));
}

function isPolicyDoc(v: unknown): boolean {
  return isRec(v) && Array.isArray(v.profiles) && Array.isArray(v.assignments);
}

function isPolicyCurrent(v: unknown): boolean {
  return hasKeys(v, ['rev', 'doc']) && int(v.rev) && isPolicyDoc(v.doc);
}

function isGrantView(v: unknown): boolean {
  return isRec(v) && isPrintableCapped(v.id, POLICY_ID_MAX);
}

/** `ok` picks the variant: a success has no error, a failure must say why. */
function parseRequestAnswered(r: Rec): LinkFrame | null {
  if (!isCallId(r.answerId) || !bool(r.ok)) return null;
  if (r.ok) return frame(r, 'request.answered', ['answerId', 'ok'], () => true) ? r : null;
  return frame(r, 'request.answered', ['answerId', 'ok', 'error'], (x) => isRoutedError(x.error))
    ? r
    : null;
}

/** Multi-line text keeps newlines and tabs; every other control character is refused. */
const MULTILINE_TEXT = /^(?:[^\p{Cc}]|[\n\r\t])*$/u;
const isMultilineCapped = (v: unknown, maxBytes: number): boolean =>
  str(v) && MULTILINE_TEXT.test(v) && new TextEncoder().encode(v).byteLength <= maxBytes;

function isRequestList(v: unknown): boolean {
  return Array.isArray(v) && v.length <= REQUEST_MIRROR_MAX && v.every(isRequestMirror);
}

function isRequestMirror(v: unknown): boolean {
  return (
    hasKeys(
      v,
      [
        'id',
        'kind',
        'title',
        'body',
        'options',
        'multi',
        'draft',
        'priority',
        'createdAt',
        'expiresAt',
        'requester',
        'state',
        'answer',
        'permission',
      ],
      ['sessionId'],
    ) &&
    (v.sessionId === undefined || isWireSessionId(v.sessionId)) &&
    isPrintableCapped(v.id, REQUEST_ID_MAX) &&
    oneOf(v.kind, REQUEST_MIRROR_KINDS) &&
    isPrintableCapped(v.title, REQUEST_TITLE_MAX) &&
    isMultilineCapped(v.body, REQUEST_BODY_MAX_BYTES) &&
    arrayOf(v.options, isRequestOption) &&
    bool(v.multi) &&
    nullable(v.draft, (x) => isMultilineCapped(x, REQUEST_BODY_MAX_BYTES)) &&
    oneOf(v.priority, ['normal', 'urgent'] as const) &&
    isPrintableCapped(v.createdAt, REQUEST_TIMESTAMP_MAX) &&
    nullable(v.expiresAt, (x) => isPrintableCapped(x, REQUEST_TIMESTAMP_MAX)) &&
    isPrintableCapped(v.requester, REQUESTER_MAX) &&
    oneOf(v.state, REQUEST_MIRROR_STATES) &&
    nullable(v.answer, isRequestMirrorAnswer) &&
    nullable(v.permission, isRequestMirrorPermission)
  );
}

function isRequestOption(v: unknown): boolean {
  return (
    hasKeys(v, ['label'], ['description']) &&
    isPrintableCapped(v.label, REQUEST_OPTION_LABEL_MAX) &&
    (v.description === undefined ||
      isPrintableCapped(v.description, REQUEST_OPTION_DESCRIPTION_MAX))
  );
}

/** The outcome fields a request answer and a mirrored answer share. */
function isAnswerFields(v: Rec): boolean {
  return (
    isPrintableCapped(v.outcome, ANSWER_OUTCOME_MAX) &&
    (v.text === undefined || isMultilineCapped(v.text, REQUEST_BODY_MAX_BYTES)) &&
    (v.values === undefined ||
      (Array.isArray(v.values) &&
        v.values.length <= ANSWER_VALUES_MAX &&
        v.values.every((x) => isPrintableCapped(x, ANSWER_VALUE_MAX)))) &&
    (v.reason === undefined || isPrintableCapped(v.reason, ANSWER_REASON_MAX))
  );
}

function isWireGrantChoice(v: unknown): boolean {
  return (
    hasKeys(v, ['who', 'on', 'for']) &&
    oneOf(v.who, GRANT_WHO_KINDS) &&
    oneOf(v.on, GRANT_CHOICE_ON) &&
    oneOf(v.for, GRANT_FORS)
  );
}

function isRequestAnswerBody(v: unknown): boolean {
  return (
    hasKeys(v, ['outcome'], ['text', 'values', 'reason', 'grant', 'grantChoice', 'scope']) &&
    isAnswerFields(v) &&
    (v.grant === undefined || bool(v.grant)) &&
    (v.grantChoice === undefined || isWireGrantChoice(v.grantChoice)) &&
    (v.scope === undefined || v.scope === 'session')
  );
}

function isRequestMirrorAnswer(v: unknown): boolean {
  return (
    hasKeys(v, ['outcome', 'at'], ['text', 'values', 'reason', 'by', 'byName', 'byMachineId']) &&
    isAnswerFields(v) &&
    isPrintableCapped(v.at, REQUEST_TIMESTAMP_MAX) &&
    (v.by === undefined || oneOf(v.by, ['you', 'machine', 'default'])) &&
    (v.byName === undefined || isPrintableCapped(v.byName, MAX_NAME_CHARS)) &&
    (v.byMachineId === undefined || isPrintableCapped(v.byMachineId, ANSWER_MACHINE_ID_MAX))
  );
}

function isRequestMirrorPermission(v: unknown): boolean {
  return (
    hasKeys(v, ['tool', 'why', 'grantable'], ['detail', 'choices', 'canDenySession']) &&
    isPrintableCapped(v.tool, PERMISSION_TOOL_MAX) &&
    isPrintableCapped(v.why, PERMISSION_WHY_MAX) &&
    bool(v.grantable) &&
    (v.detail === undefined || isAskDetail(v.detail)) &&
    (v.choices === undefined ||
      (Array.isArray(v.choices) &&
        v.choices.length <= GRANT_WHO_KINDS.length * GRANT_CHOICE_ON.length * GRANT_FORS.length &&
        v.choices.every(isWireGrantChoice))) &&
    (v.canDenySession === undefined || bool(v.canDenySession))
  );
}

function isRoutedError(v: unknown): boolean {
  return (
    hasKeys(v, ['code', 'message', 'retryable'], ['hint']) &&
    isPrintableCapped(v.code, ERROR_CODE_MAX) &&
    isPrintableCapped(v.message, ERROR_MESSAGE_MAX) &&
    bool(v.retryable) &&
    (v.hint === undefined || isPrintableCapped(v.hint, ERROR_HINT_MAX))
  );
}
