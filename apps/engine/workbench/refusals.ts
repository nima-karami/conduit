import type { RemoteAction } from '@conduit/protocol/network/access';
import { HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { sentBy } from '@conduit/workspace/contracts/sent-by';
import {
  isWorkbenchRequest,
  WORKBENCH_REPLIES,
} from '@conduit/workspace/contracts/workbench-replies';
import { rangeKey } from '@conduit/workspace/git-range';
import { langFromPath } from '@conduit/workspace/lang';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { z } from 'zod';
import { typeOf } from './part';

const couldNot: Partial<Record<RemoteAction, string>> = {
  'files.read': 'This could not be opened from another device.',
  'files.write': 'This change could not be saved from another device.',
  'git.write': 'The repository could not be changed from another device.',
  'session.edit': 'The agent could not be changed from another device.',
  'session.start': 'The agent could not be started from another device.',
  stop: 'The agent could not be stopped from another device.',
  answer: 'The answer could not be given from another device.',
  message: 'The message could not be sent from another device.',
  'machine.settings': 'The settings could not be changed from another device.',
};

type Request = keyof typeof WORKBENCH_REPLIES;
type FailureType<T extends Request> = (typeof WORKBENCH_REPLIES)[T] extends readonly [
  unknown,
  infer Failure,
]
  ? Failure
  : (typeof WORKBENCH_REPLIES)[T];
type Fields = Record<string, unknown>;
type FailurePayload = {
  [T in Request]: (
    fields: Fields,
    why: string,
  ) => Omit<Extract<HostToWebview, { type: FailureType<T> }>, 'type' | 'requestId'>;
};

const text = (fields: Fields, key: string) => (typeof fields[key] === 'string' ? fields[key] : '');
const op = (_fields: Fields, message: string) => ({ ok: false as const, message });
const scope = (fields: Fields) => ({
  ok: false as const,
  sessionId: text(fields, 'sessionId'),
  reason: 'noSession' as const,
});
const policy = () => ({ result: { ok: false as const, error: 'read-only' as const } });
const refuseReview = (_fields: Fields, message: string) => ({
  status: 'refused' as const,
  message,
});
const codex = (fields: Fields) => ({
  sessionId: text(fields, 'sessionId'),
  generation: typeof fields.generation === 'number' ? fields.generation : 0,
  view: { status: 'unavailable' as const },
});
const endpoint = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('working') }),
  z.object({ kind: z.literal('commit'), sha: z.string() }),
  z.object({ kind: z.literal('branch'), ref: z.string() }),
  z.object({ kind: z.literal('tag'), ref: z.string() }),
]);

const payload = {
  openRepo: () => ({ droppedRoots: [], error: 'access-ended' }),
  'term:submit': () => ({ status: 'unavailable' }),
  readFile: (f, error) => {
    const path = text(f, 'path');
    const nothing = { content: '', truncated: false, binary: false };
    return { doc: { path, language: langFromPath(path), ...nothing, error } };
  },
  'launcher:addCustom': (_f, error) => ({ error }),
  'folder:probe': () => ({ results: [], error: 'server-unavailable' }),
  'launch:preview': () => ({ skippedAddDirRoots: [], error: 'unresolvable' }),
  'brief:probe': () => ({ ok: false, error: 'brief-io' }),
  'brief:agentPreview': () => ({ supported: false, has: false, error: 'brief-io' }),
  'session:addRoot': op,
  'session:removeRoot': op,
  'session:relaunchBatch': () => ({ relaunched: [] }),
  'session:reparent': op,
  'session:cancelMove': op,
  'session:setHome': op,
  'session:locateFolder': () => ({ ok: false, reason: 'server-unavailable' }),
  'session:addDirsToAgent': scope,
  'session:restart': scope,
  'session:setProject': op,
  'project:create': () => ({ ok: false, reason: 'store-unavailable' }),
  'project:deletePreview': () => ({ rules: [], unavailable: true }),
  'project:delete': op,
  'git:history': (f) => ({
    sessionId: text(f, 'sessionId'),
    repoRoot: text(f, 'repoRoot') || undefined,
    query: text(f, 'query').trim() || undefined,
    commits: [],
    layout: { rows: [], edges: [], laneCount: 0 },
    hasMore: false,
    state: 'error',
  }),
  'git:commitDiff': (f, error) => ({
    sessionId: text(f, 'sessionId'),
    root: text(f, 'root') || undefined,
    sha: text(f, 'sha'),
    files: [],
    error,
  }),
  'git:headBlob': (f) => ({ path: text(f, 'path'), headSha: null, text: null, reason: 'error' }),
  'git:rangeDiff': (f, error) => {
    const base = endpoint.safeParse(f.base),
      head = endpoint.safeParse(f.head);
    return {
      sessionId: text(f, 'sessionId'),
      repoRoot: text(f, 'repoRoot') || undefined,
      key: base.success && head.success ? rangeKey(base.data, head.data) : '',
      files: [],
      error,
    };
  },
  'mcp:compose': (_f, message) => ({
    result: { ok: false, error: { code: 'host_unavailable', message, retryable: true } },
  }),
  'mcp:thread:get': () => ({ thread: null }),
  'mcp:markAllRead': () => ({ ok: false, ids: [] }),
  'mcp:attachment:get': () => ({ result: { ok: false, error: 'denied' } }),
  'mcp:requestAnswer': () => ({ result: unavailable }),
  'mcp:personMessage': () => ({
    result: {
      ok: false,
      error: 'no_access',
      message: 'You do not have access to message this agent.',
    },
  }),
  'mcp:permissionAnswer': (_f, message) => ({ ok: false, reason: 'not_answerable', message }),
  'mcp:activity:get': (_f, error) => ({ page: { rows: [], next: null, writable: false, error } }),
  'mcp:activity:lookup': () => ({ result: { ok: false, error: 'unavailable' } }),
  'mcp:preview': policy,
  'mcp:replay': policy,
  'mcp:ownerPermissions:get': () => ({ page: { permissions: [], nextCursor: null } }),
  'mcp:linkCodexThread': codex,
  'mcp:codexPostureQuery': codex,
  'mcp:saveAssignment': policy,
  'mcp:saveProfile': policy,
  'mcp:deleteProfile': policy,
  'mcp:reviewLocalPolicy': policy,
  'mcp:policyRetry': policy,
  'mcp:acknowledgeMigration': policy,
  'mcp:grantLifecycle': policy,
  'mcp:allowOnce': (_f, error) => ({ ok: false, error }),
  'git:resolveRange': (f, error) => ({
    sessionId: text(f, 'sessionId'),
    repoRoot: text(f, 'repoRoot') || undefined,
    preset: f.preset === 'branchPoint' ? 'branchPoint' : 'unpushed',
    error,
  }),
  rename: op,
  kill: op,
  updateServerSettings: () => ({ ok: false, settings: DEFAULT_SETTINGS }),
  contentSearch: (f, why) => ({
    root: text(f, 'root'),
    results: [],
    truncated: false,
    error: `Couldn't search. ${why}`,
  }),
  'review:setNotes': refuseReview,
  'review:setMark': refuseReview,
  resolvePathToken: (f, error) => ({
    sessionId: text(f, 'sessionId'),
    cwd: '',
    rootsSig: '',
    roots: [],
    results: [],
    error,
  }),
  'git:refs': (f, error) => ({
    sessionId: text(f, 'sessionId'),
    repoRoot: text(f, 'repoRoot') || undefined,
    branches: [],
    current: null,
    remotes: [],
    tags: [],
    error,
  }),
  'md:image': (_f, error) => ({ error }),
  resolveModule: (_f, reason) => ({ ok: false, reason }),
  'html:canPreview': (_f, detail) => ({ result: { ok: false, reason: 'unreadable', detail } }),
} satisfies FailurePayload;

const envelope = z.looseObject({
  type: z.string(),
  requestId: z.union([z.number(), z.string().min(1).max(256)]),
});
const stringIds = new Set([
  'mcp:requestAnswer',
  'mcp:personMessage',
  'mcp:permissionAnswer',
  'html:canPreview',
]);

const unavailable = {
  ok: false,
  reason: 'not_found',
  message: 'This request is no longer available.',
  request: null,
} as const;

export function requestUnavailable(
  requestId: string,
): Extract<HostToWebview, { type: 'mcp:requestResult' }> {
  return {
    type: 'mcp:requestResult',
    requestId,
    result: unavailable,
  };
}

/** What to tell the person whose message was refused, or null when they asked for nothing. */
export function refusalFor(message: unknown): HostToWebview | null {
  const type = typeOf(message);
  const known = typeof type === 'string' && Object.hasOwn(HOST_RULES, type);
  const rule = known ? HOST_RULES[type as WebviewToHost['type']] : null;
  const words = rule?.owner === 'engine' ? couldNot[rule.action] : undefined;
  const why = words ?? 'This could not be done from another device.';
  const asked = envelope.safeParse(message);
  if (asked.success && isWorkbenchRequest(asked.data.type)) {
    const { type: request, requestId } = asked.data;
    if (stringIds.has(request) === (typeof requestId === 'string')) {
      const replies = WORKBENCH_REPLIES[request];
      const type = typeof replies === 'string' ? replies : replies[1];
      // The mapped payload table checks each result's fields against this protocol discriminant.
      return { type, requestId, ...payload[request](asked.data, why) } as HostToWebview;
    }
  }
  return sentBy(message) === 'app' ? null : { type: 'error', message: why };
}
