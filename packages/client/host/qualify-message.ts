import type { FieldKind } from '@conduit/workspace/contracts/client-host';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';

// A field whose type says nothing, like an answer the engine parses, takes any shape.
type ShapeOf<T> = unknown extends T
  ? Shape
  : T extends readonly (infer Item)[]
    ? ShapeOf<Item>
    : T extends string
      ? true | 'literal' | 'handle' | 'list' | 'address'
      : T extends object
        ? string extends keyof T
          ? 'keys' | 'handles' | { '*': ShapeOf<T[string]> }
          : { [K in keyof T]?: ShapeOf<T[K]> }
        : never;
type FieldsOf<M> = M extends { type: infer T extends string }
  ? { [K in keyof M & string as `${T}.${K}`]?: ShapeOf<M[K]> }
  : never;
type MessageShapes = FieldsOf<HostToWebview | WebviewToHost>;

type Shape =
  | 'handle'
  | 'address'
  | 'literal'
  | 'list'
  | true
  | 'keys'
  | 'handles'
  | { readonly [field: string]: Shape };
type Mapper = (value: string) => string;
const timer = { id: true, sessionId: true } as const;
const point = { sessionId: true } as const;
const file = { path: true } as const;
const draft = { point } as const;
const request = {
  id: true,
  session: true,
  lead: true,
  requester: 'handle',
  thread: true,
  messageId: true,
  supersededBy: true,
} as const satisfies Record<
  'id' | 'session' | 'lead' | 'requester' | 'thread' | 'messageId' | 'supersededBy',
  Shape
>;
const row = { id: true, principal: { ...point, handle: 'handle' } } as const;
const personWord = (value: unknown) => value === 'you' || value === 'conduit';
// Empty shapes keep relative paths, raw terminal tokens and search scope literals intact.
export const nested: Readonly<Record<string, Shape>> = {
  'openRepo.brief': file,
  'attention:seen.episodes': { sessionId: true },
  'attention:quiet.target': { sessionId: true, threadId: true },
  'lsp:trust.prompt': { id: true, folder: true, real: true, parent: true },
  'review:setMark.mark': {},
  'review:setNotes.patch': {},
  'timer:set.schedule': timer,
  'mcp:activity:get.query': point,
  'mcp:preview.draft': draft,
  'mcp:replay.draft': draft,
  'mcp:saveAssignment.point': point,
  'mcp:reviewLocalPolicy.edit': draft,
  'mcp:grantLifecycle.operation': { id: true },
  'searchFiles.scope': 'literal',
  'contentSearch.scope': 'literal',
  'resolvePathToken.tokens': {},
  'state.sessions': {
    id: true,
    home: true,
    roots: true,
    missingRoots: true,
    treeParentId: 'address',
    pendingParent: { parentId: 'address' },
    openedBy: point,
    cwd: true,
    repoGit: 'keys',
    repos: { root: true, folder: true },
    agentScope: { unseen: true, stillSeen: true, typeable: true, pasted: true },
    activeRepoRoot: true,
    pinnedRepoRoot: true,
    autoRepoRoot: true,
  },
  'state.projects': {},
  'state.repos': file,
  'repoDelta.repos': 'keys',
  'dirEntries.entries': {},
  'fileContent.doc': file,
  'fileDiff.doc': file,
  'git:commitDiffResult.files': {},
  'git:rangeDiffResult.files': {},
  'review:marks.repos': { root: true },
  'timer:state.schedules': timer,
  'timer:state.offer': point,
  'timer:state.jobs': { ...timer, trigger: { episodeId: true } },
  'timer:state.episodes': timer,
  'mcp:state.state': {
    requests: { open: request, ended: request },
    native: 'keys',
    sessions: { '*': { handle: 'handle' } },
    threads: { unreadFor: 'handle', threadId: true, participants: 'handle' },
    attention: {
      id: true,
      handle: 'handle',
      sessionId: true,
      threadId: true,
      messageId: true,
      senders: true,
    },
    quiet: { sessions: 'keys', threads: 'keys' },
    youUnreadByThread: { participants: 'handle' },
    switchable: true,
    notConnected: 'keys',
    awaitingApproval: true,
  },
  'mcp:thread.thread': {
    threadId: true,
    messages: {
      threadId: true,
      messageId: true,
      from: 'handle',
      to: 'handle',
      requestId: true,
      attachments: { attachmentId: true },
      recipients: 'handles',
    },
  },
  'mcp:sent.result': {
    value: { thread_id: true, message_id: true, recipients: { handle: 'handle' } },
  },
  'mcp:asksSnapshot.asks': { askId: true, callerSessionId: true, callerHandle: 'handle' },
  'mcp:activity.page': { rows: row },
  'mcp:activity:row.result': { row },
  'mcp:ownerPermissions.page': {
    permissions: { id: true, sessionId: true, lead: true, requester: 'handle' },
  },
  // `closeFiles.paths` may be the word 'all', which is no path.
  'mcp:ui.action': {
    target: true,
    repoRoot: true,
    source: { repoRoot: true },
    paths: 'list',
  },
  'mcp:uiResult.result': { closed: true, skipped: { path: true }, unsaved: true },
  'searchResults.results': { abs: true },
  'contentSearchResults.results': { abs: true },
  'projectFiles.files': file,
  'projectFiles.tsconfig': { baseUrl: true },
  'resolveModuleResult.files': file,
  'restoreDocs.docs': { path: true, sessionId: true },
  'folder:probeResult.results': file,
  'openRepo:result.droppedRoots': file,
  'resolvePathTokenResult.roots': { abs: true },
  'resolvePathTokenResult.results': { candidates: { absPath: true, repoRoot: true } },
  'lsp:status.status': { root: true, serverKey: true },
} as const satisfies MessageShapes;

export function mapShape<T>(value: T, shape: Shape, map: Mapper): T {
  if (value == null || shape === 'literal') return value;
  // A list of values, or a word that stands for all of them and names none.
  if (shape === 'list') return Array.isArray(value) ? mapShape(value, true, map) : value;
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map((item) => {
      const next = mapShape(item, shape, map);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? (mapped as T) : value;
  }
  if (shape === 'handle' && personWord(value)) return value;
  // One that names its machine already is the same on every machine.
  if (shape === 'address')
    return typeof value === 'string' && split(value).machine === null ? (map(value) as T) : value;
  if (shape === true || shape === 'handle')
    return typeof value === 'string' && value ? (map(value) as T) : value;
  if (typeof value !== 'object') return value;
  if (shape === 'keys' || shape === 'handles' || shape['*']) {
    let changed = false;
    const entries = Object.entries(value).map(([key, item]) => {
      const next = shape === 'handles' && personWord(key) ? key : map(key);
      const mapped =
        shape === 'keys' || shape === 'handles' ? item : mapShape(item, shape['*'], map);
      if (next !== key || mapped !== item) changed = true;
      return [next, mapped];
    });
    return changed ? Object.fromEntries(entries) : value;
  }
  let result = value;
  for (const [key, child] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) continue;
    const before: unknown = Reflect.get(value, key);
    const after = mapShape(before, child, map);
    if (before !== after) {
      if (result === value) result = { ...value };
      Reflect.set(result, key, after);
    }
  }
  return result;
}

export function mapFields<T extends { type: string }>(
  message: T,
  fields: Readonly<Record<string, FieldKind>>,
  map: Mapper,
): T {
  const shape: Record<string, Shape> = {};
  for (const [field, kind] of Object.entries(fields)) {
    if (kind === 'space' || kind === 'text' || kind === 'relative' || kind === 'address') continue;
    const handler = kind === 'nested' ? nested[`${message.type}.${field}`] : true;
    if (!handler) throw new Error('Missing nested field handler');
    shape[field] =
      (message.type === 'mcp:compose' && field === 'to') ||
      (message.type === 'mcp:ask' && field === 'callerHandle')
        ? 'handle'
        : handler;
  }
  return mapShape(message, shape, map);
}
