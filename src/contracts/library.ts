// see docs/specs/2026-12-11-library.md §3 and docs/plans/2026-12-12-library.plan.md (Contracts)

export const LIBRARY_TOOL_NAMES = ['browse_library', 'search_library', 'read_library'] as const;
export type LibraryToolName = (typeof LIBRARY_TOOL_NAMES)[number];
export type LibraryOp = 'browse' | 'search' | 'read';
export const OP_OF_TOOL: Record<LibraryToolName, LibraryOp> = {
  browse_library: 'browse',
  search_library: 'search',
  read_library: 'read',
};
/** Wire ops: the three reads plus the two calls a linked machine makes for its own sessions. */
export const LIBRARY_WIRE_OPS = ['browse', 'search', 'read', 'assign', 'index'] as const;
export type LibraryWireOp = (typeof LIBRARY_WIRE_OPS)[number];

export const LIBRARY_LIMITS = {
  nameMax: 40,
  browsePage: 200,
  searchHits: 50,
  snippetChars: 240,
  queryChars: 200,
  readBytes: 256 * 1024,
  readLines: 2000,
  indexPerSource: 20_000,
  searchMs: 5_000,
  callMs: 10_000,
  reindexLagMs: 5_000,
  indexSkills: 40,
  indexBytes: 4_096,
  indexFetchMs: 2_000,
  perSessionPerMinute: 60,
  argsMaxBytes: 4_096,
  binarySniffBytes: 8_192,
} as const;

export type CollectionId = string; // `c-` + 8 lowercase hex
export type SourceId = string; // `s-` + 8 lowercase hex
/** Machine defaults are keyed by machine id, or `local` for this machine's own sessions. */
export type MachineKey = 'local' | string;
/** An MCP role (`Profile.id`): a built-in like `worker`, or a custom `p-…`. */
export type RoleId = string;

export interface LibrarySource {
  id: SourceId;
  /** 1–40 chars; no `/`, `\`, control chars or leading `.`; unique case-insensitively in its collection. */
  name: string;
  kind: 'folder' | 'file';
  /** Absolute realpath taken when the source was added. Never leaves the library machine. */
  path: string;
  /** Owner-added globs, relative to the source root. They can only narrow what is served. */
  exclude: string[];
}
export interface LibraryCollection {
  id: CollectionId;
  name: string;
  sources: LibrarySource[];
}
export interface LibraryConfig {
  rev: number;
  collections: LibraryCollection[];
  machineDefaults: Record<MachineKey, CollectionId[]>;
  /**
   * What each MCP role may read on this machine; a role not listed reads nothing. Kept here, not on
   * `Profile`, so built-in roles need no copy and collection ids never travel in RemotePolicyDoc.
   * The serving machine resolves the caller's role (session → peer → cli → default). See spec §3.
   */
  roleCollections: Record<RoleId, CollectionId[]>;
}

export type EntryKind = 'skill' | 'instructions' | 'doc' | 'folder';
/** `path` is always a library path: `<collection>/<source>/<relative>`. */
export interface LibraryEntry {
  path: string;
  kind: EntryKind;
  name: string;
  description?: string;
  bytes: number;
  /** ISO-8601 UTC. */
  modified: string;
}

export interface BrowseArgs {
  collection?: string;
  path?: string;
  cursor?: string;
}
export interface BrowseResult {
  entries: LibraryEntry[];
  nextCursor?: string;
  message?: string;
}
export interface SearchArgs {
  query: string;
  collection?: string;
  kind?: EntryKind;
}
export interface SearchHit {
  path: string;
  kind: EntryKind;
  name: string;
  line?: number;
  snippet: string;
}
export interface SearchResult {
  hits: SearchHit[];
  partial: boolean;
  message?: string;
}
export interface ReadArgs {
  path: string;
  /** 0-based line. */
  offset?: number;
  limit?: number;
}
export interface ReadResult {
  path: string;
  text: string;
  totalLines: number;
  nextOffset?: number;
}
export interface AssignArgs {
  /** Collection names, as the owner sees them. */
  collections: string[];
}
export interface AssignResult {
  collections: string[];
}

/**
 * `not_found` covers absent, outside your collections, never-served, a symlink out of its source and
 * traversal alike, so a refusal never confirms a hidden path; the real reason goes only to Activity.
 */
export type LibraryErrorCode =
  | 'not_found'
  | 'binary'
  | 'too_large'
  | 'invalid_args'
  | 'not_permitted'
  | 'rate_limited'
  | 'unreachable'
  | 'timed_out'
  | 'not_supported';
export interface LibraryError {
  code: LibraryErrorCode;
  message: string;
  hint?: string;
}
export type LibraryOutcome<T> = { ok: true; value: T } | { ok: false; error: LibraryError };

/** Why a path was refused; recorded in Activity on the library machine, never sent to the caller. */
export type RefusalReason =
  | 'absent'
  | 'not_in_collections'
  | 'never_served'
  | 'excluded'
  | 'symlink_out'
  | 'traversal'
  | 'guest';

/** Who is calling, as the library machine decided it: `machine` comes from the link, never a frame. */
export interface LibraryCaller {
  machine: MachineKey;
  sessionId: string;
  handle: string;
}
export interface SessionRef {
  machine: MachineKey;
  sessionId: string;
}

export type SourceState = 'indexing' | 'ok' | 'missing';
export interface SourceStatus {
  state: SourceState;
  files: number;
  capped: boolean;
}
export interface LibraryUiState {
  config: LibraryConfig;
  sources: Record<SourceId, SourceStatus>;
  /** Per collection: machines whose default includes it, and live sessions assigned to it. */
  usage: Record<CollectionId, { machines: MachineKey[]; sessions: number }>;
  /** Per machine: how many files its sessions can reach at most (default ∪ live assignments). */
  ceilings: Record<MachineKey, number>;
}
export type SaveResult =
  | { ok: true; rev: number }
  | { ok: false; reason: 'stale_rev' | 'invalid'; message: string };
/** What adding `path` as a source would do; `warning` needs the owner's confirmation. */
export type SourceCheck =
  | { verdict: 'ok'; kind: 'folder' | 'file'; files: number }
  | { verdict: 'warning'; kind: 'folder'; files: number; message: string }
  | { verdict: 'refused'; message: string };
export interface PreviewEntry {
  rel: string;
  kind: EntryKind;
  /** Set when the entry is never served or excluded, with the reason shown in Settings. */
  excluded?: 'never_served' | 'excluded' | 'gitignored' | 'binary';
}

/** The library machine's service (server/library/service.ts). */
export interface LibraryServer {
  browse(caller: LibraryCaller, args: BrowseArgs): Promise<LibraryOutcome<BrowseResult>>;
  search(caller: LibraryCaller, args: SearchArgs): Promise<LibraryOutcome<SearchResult>>;
  read(caller: LibraryCaller, args: ReadArgs): Promise<LibraryOutcome<ReadResult>>;
  /** `lead` null means the owner (New session, Settings): no holding check. */
  assign(
    lead: LibraryCaller | null,
    child: SessionRef,
    names: string[],
  ): LibraryOutcome<AssignResult>;
  /** The library index line(s) for `initialize`, ≤ LIBRARY_LIMITS.indexBytes. */
  indexText(caller: LibraryCaller): string;
  sessionGone(ref: SessionRef): void;
  ui(): LibraryUiState;
  save(next: LibraryConfig): SaveResult;
  checkSource(absPath: string): Promise<SourceCheck>;
  preview(
    collectionId: CollectionId,
    sourceId: SourceId,
    rel: string,
  ): Promise<LibraryOutcome<PreviewEntry[]>>;
  onChange(listener: () => void): () => void;
  stop(): void;
}

/** What the MCP host calls; local LibraryServer or a forward to the SSH controller (plan decision 2). */
export interface LibraryPort {
  call(
    caller: { sessionId: string; handle: string },
    op: LibraryOp,
    args: unknown,
    signal: AbortSignal,
  ): Promise<LibraryOutcome<BrowseResult | SearchResult | ReadResult>>;
  assign(
    lead: { sessionId: string; handle: string },
    childSessionId: string,
    names: string[],
  ): Promise<LibraryOutcome<AssignResult>>;
  indexText(caller: { sessionId: string; handle: string }, signal: AbortSignal): Promise<string>;
  sessionGone(sessionId: string): void;
}

export const INDEX_FALLBACK = 'Call browse_library to see shared skills and notes.';

// --- argument validation, used by the host (local calls) and by the serving side (forwarded calls) ---

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const onlyKeys = (r: Rec, keys: readonly string[]): boolean =>
  Object.keys(r).every((k) => keys.includes(k));
const optStr = (v: unknown, max: number): boolean =>
  v === undefined || (typeof v === 'string' && v.length >= 1 && v.length <= max);
const optInt = (v: unknown, min: number, max: number): boolean =>
  v === undefined || (Number.isInteger(v) && (v as number) >= min && (v as number) <= max);
const PATH_MAX = 1024;
const CURSOR_MAX = 256;
const ENTRY_KINDS: readonly EntryKind[] = ['skill', 'instructions', 'doc', 'folder'];

function invalid(message: string): LibraryOutcome<never> {
  return { ok: false, error: { code: 'invalid_args', message } };
}

export function parseBrowseArgs(raw: unknown): LibraryOutcome<BrowseArgs> {
  const r = raw ?? {};
  if (!isRec(r) || !onlyKeys(r, ['collection', 'path', 'cursor']))
    return invalid('unknown argument');
  if (!optStr(r.collection, LIBRARY_LIMITS.nameMax) || !optStr(r.path, PATH_MAX))
    return invalid('collection or path is not a valid string');
  if (!optStr(r.cursor, CURSOR_MAX)) return invalid('cursor is not valid');
  return { ok: true, value: r as BrowseArgs };
}

export function parseSearchArgs(raw: unknown): LibraryOutcome<SearchArgs> {
  if (!isRec(raw) || !onlyKeys(raw, ['query', 'collection', 'kind']))
    return invalid('unknown argument');
  if (typeof raw.query !== 'string' || raw.query.trim().length === 0)
    return invalid('query is required');
  if (raw.query.length > LIBRARY_LIMITS.queryChars)
    return invalid(`query is longer than ${LIBRARY_LIMITS.queryChars} characters`);
  if (!optStr(raw.collection, LIBRARY_LIMITS.nameMax)) return invalid('collection is not valid');
  if (raw.kind !== undefined && !ENTRY_KINDS.includes(raw.kind as EntryKind))
    return invalid('kind must be skill, instructions, doc or folder');
  return { ok: true, value: raw as unknown as SearchArgs };
}

export function parseReadArgs(raw: unknown): LibraryOutcome<ReadArgs> {
  if (!isRec(raw) || !onlyKeys(raw, ['path', 'offset', 'limit']))
    return invalid('unknown argument');
  if (typeof raw.path !== 'string' || raw.path.length === 0 || raw.path.length > PATH_MAX)
    return invalid('path is required');
  if (!optInt(raw.offset, 0, Number.MAX_SAFE_INTEGER))
    return invalid('offset must be a line number ≥ 0');
  if (!optInt(raw.limit, 1, LIBRARY_LIMITS.readLines))
    return invalid(`limit must be between 1 and ${LIBRARY_LIMITS.readLines}`);
  return { ok: true, value: raw as unknown as ReadArgs };
}

export function parseAssignArgs(raw: unknown): LibraryOutcome<AssignArgs> {
  if (!isRec(raw) || !onlyKeys(raw, ['collections'])) return invalid('unknown argument');
  const c = raw.collections;
  if (
    !Array.isArray(c) ||
    c.length > 64 ||
    !c.every((n) => typeof n === 'string' && n.length >= 1 && n.length <= LIBRARY_LIMITS.nameMax)
  )
    return invalid('collections must be a list of collection names');
  return { ok: true, value: { collections: c as string[] } };
}
