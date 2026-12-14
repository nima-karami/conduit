// Node-free: the renderer imports the catalog and resolution for Settings and the session dialog.
// Model: docs/specs/archive/2026-10-30-conduit-mcp-tool-policy.md §3.
import { LIBRARY_TOOL_NAMES, type LibraryToolName } from '../contracts/library';
import type { ClientKind } from './client-info';
import type { PolicyDecision } from './policy-types';
import { type ToolError, toolError } from './types';

export { LIBRARY_TOOL_NAMES };

export const MESSAGING_TOOL_NAMES = [
  'list_sessions',
  'read_guide',
  'wait_sessions',
  'send_message',
  'read_inbox',
  'read_attachment',
] as const;
export const REQUEST_TOOL_NAMES = [
  'request_input',
  'wait_request',
  'withdraw_request',
  'list_requests',
] as const;
const SESSION_TOOL_NAMES = [
  'list_agents',
  'open_session',
  'open_terminal',
  'read_screen',
  'send_input',
  'close_session',
  'focus_session',
  'attach_folder',
] as const;
const EDITOR_TOOL_NAMES = [
  'open_file',
  'close_files',
  'open_review',
  'open_diff',
  'open_git_history',
  'open_url',
] as const;
const MACHINE_TOOL_NAMES = ['list_machines', 'connect_machine', 'disconnect_machine'] as const;
export const TOOL_NAMES = [
  ...MESSAGING_TOOL_NAMES,
  ...REQUEST_TOOL_NAMES,
  ...SESSION_TOOL_NAMES,
  ...EDITOR_TOOL_NAMES,
  ...MACHINE_TOOL_NAMES,
  ...LIBRARY_TOOL_NAMES,
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export type ToolGroup = 'messaging' | 'requests' | 'sessions' | 'editor' | 'machines' | 'library';
export const TOOL_GROUPS: readonly { group: ToolGroup; tools: readonly ToolName[] }[] = [
  { group: 'messaging', tools: MESSAGING_TOOL_NAMES },
  { group: 'requests', tools: REQUEST_TOOL_NAMES },
  { group: 'sessions', tools: SESSION_TOOL_NAMES },
  { group: 'editor', tools: EDITOR_TOOL_NAMES },
  { group: 'machines', tools: MACHINE_TOOL_NAMES },
  { group: 'library', tools: LIBRARY_TOOL_NAMES },
];

export const ACCESS_VALUES = ['off', 'ask', 'on'] as const;
export const WHEN_VALUES = ['viewing', 'always'] as const;
export const REACH_VALUES = ['self', 'opened', 'window', 'any'] as const;
export const MOVE_VALUES = ['yes', 'no'] as const;
export type Access = (typeof ACCESS_VALUES)[number];
export type When = (typeof WHEN_VALUES)[number];
export type Reach = (typeof REACH_VALUES)[number];
export type Move = (typeof MOVE_VALUES)[number];
export type PolicyField = 'access' | 'when' | 'reach' | 'move';
type PolicyValue = Access | When | Reach | Move;

/** Only the tool's applicable fields are present (spec §3.2). */
export interface ToolPolicy {
  access: Access;
  when?: When;
  reach?: Reach;
  move?: Move;
}
export type PolicyLayer = Partial<Record<ToolName, Partial<ToolPolicy>>>;
export type GlobalPolicy = Record<ToolName, ToolPolicy>;
export type CliKind = Exclude<ClientKind, 'fake'>;
export const CLI_KINDS: readonly CliKind[] = ['claude', 'codex', 'cursor', 'opencode', 'agent'];
export type CliPolicyLayers = Partial<Record<CliKind, PolicyLayer>>;
export type PolicySource = 'session' | 'cli' | 'global';
export interface PolicyLayers {
  session?: PolicyLayer;
  cli?: PolicyLayer;
  global: GlobalPolicy;
}
export interface ResolvedPolicy {
  policy: ToolPolicy;
  /** One entry per applicable field; access always applies. */
  source: Partial<Record<PolicyField, PolicySource>> & { access: PolicySource };
}
/** Per field; 'inherit' deletes that field from the layer. */
export interface ToolPolicyPatch {
  access?: Access | 'inherit';
  when?: When | 'inherit';
  reach?: Reach | 'inherit';
  move?: Move | 'inherit';
}

type RateBudget = 'act' | 'show';
type MessagingToolName = (typeof MESSAGING_TOOL_NAMES)[number];
type RequestToolName = (typeof REQUEST_TOOL_NAMES)[number];
export interface ToolSpec<B extends RateBudget | null = RateBudget | null> {
  /** Applicable fields, 'access' first. */
  fields: readonly PolicyField[];
  /** Offered access values: messaging tools have no 'ask'. */
  access: readonly Access[];
  /** Offered reach values when 'reach' applies (Part B rows). */
  reach?: readonly Reach[];
  /** null: messaging, not budgeted. */
  budget: B;
  defaults: ToolPolicy;
}

// Messaging has no 'ask': a card per read_inbox is noise (spec §3.2).
// Requests have no 'ask' either: a policy card to ask permission to ask the human would be noise.
const MESSAGING_SPEC: ToolSpec<null> = {
  fields: ['access'],
  access: ['off', 'on'],
  budget: null,
  defaults: { access: 'on' },
};
const SESSION_FIELDS: readonly PolicyField[] = ['access', 'when', 'move'];
// Every reach row lists its values: offered() would otherwise fall back to all of REACH_VALUES.
// reach:any only for focus_session and close_session (spec §3.2).
const REACH_TO_ANY: readonly Reach[] = ['self', 'opened', 'window', 'any'];
const REACH_TO_WINDOW: readonly Reach[] = ['self', 'opened', 'window'];
const VIEW_SPEC: ToolSpec<RateBudget> = {
  fields: ['access', 'when'],
  access: ACCESS_VALUES,
  budget: 'show',
  defaults: { access: 'on', when: 'viewing' },
};

const LIBRARY_SPEC: ToolSpec<'show'> = {
  fields: ['access'],
  access: ['off', 'on'],
  budget: 'show',
  defaults: { access: 'on' },
};

/** Typed per tool so a control tool's budget is never null. */
export const TOOL_SPECS: Readonly<{
  [K in ToolName]: ToolSpec<K extends MessagingToolName | RequestToolName ? null : RateBudget>;
}> = {
  list_sessions: MESSAGING_SPEC,
  read_guide: MESSAGING_SPEC,
  list_agents: {
    fields: ['access'],
    access: ['off', 'on'],
    budget: 'show',
    defaults: { access: 'on' },
  },
  wait_sessions: MESSAGING_SPEC,
  send_message: MESSAGING_SPEC,
  read_inbox: MESSAGING_SPEC,
  read_attachment: MESSAGING_SPEC,
  request_input: MESSAGING_SPEC,
  wait_request: MESSAGING_SPEC,
  withdraw_request: MESSAGING_SPEC,
  list_requests: MESSAGING_SPEC,
  open_session: {
    fields: SESSION_FIELDS,
    access: ACCESS_VALUES,
    budget: 'act',
    defaults: { access: 'ask', when: 'viewing', move: 'yes' },
  },
  open_terminal: {
    fields: SESSION_FIELDS,
    access: ACCESS_VALUES,
    budget: 'act',
    defaults: { access: 'off', when: 'viewing', move: 'yes' },
  },
  read_screen: {
    fields: ['access', 'when', 'reach'],
    access: ACCESS_VALUES,
    reach: REACH_TO_ANY,
    budget: 'show',
    defaults: { access: 'on', when: 'viewing', reach: 'opened' },
  },
  send_input: {
    fields: ['access', 'when', 'reach'],
    access: ACCESS_VALUES,
    reach: REACH_TO_ANY,
    budget: 'act',
    defaults: { access: 'ask', when: 'viewing', reach: 'opened' },
  },
  open_file: VIEW_SPEC,
  close_session: {
    fields: ['access', 'when', 'reach'],
    access: ACCESS_VALUES,
    reach: REACH_TO_ANY,
    budget: 'act',
    defaults: { access: 'ask', when: 'viewing', reach: 'window' },
  },
  focus_session: {
    fields: ['access', 'when', 'reach', 'move'],
    access: ACCESS_VALUES,
    reach: REACH_TO_ANY,
    budget: 'show',
    defaults: { access: 'on', when: 'viewing', reach: 'window', move: 'yes' },
  },
  attach_folder: {
    fields: ['access', 'when', 'reach'],
    access: ACCESS_VALUES,
    reach: REACH_TO_WINDOW,
    budget: 'act',
    defaults: { access: 'ask', when: 'viewing', reach: 'opened' },
  },
  close_files: VIEW_SPEC,
  open_review: VIEW_SPEC,
  open_diff: VIEW_SPEC,
  open_git_history: VIEW_SPEC,
  open_url: VIEW_SPEC,
  // A machine's link is the network's, not a window's: nothing here shows on screen (spec 4.6).
  list_machines: {
    fields: ['access'],
    access: ['off', 'on'],
    budget: 'show',
    defaults: { access: 'on' },
  },
  connect_machine: {
    fields: ['access'],
    access: ACCESS_VALUES,
    budget: 'act',
    defaults: { access: 'ask' },
  },
  disconnect_machine: {
    fields: ['access'],
    access: ACCESS_VALUES,
    budget: 'act',
    defaults: { access: 'ask' },
  },
  browse_library: LIBRARY_SPEC,
  search_library: LIBRARY_SPEC,
  read_library: LIBRARY_SPEC,
};

const defaultsCopy = (): GlobalPolicy => {
  const out = {} as GlobalPolicy;
  for (const t of TOOL_NAMES) out[t] = { ...TOOL_SPECS[t].defaults };
  return out;
};

export const DEFAULT_TOOL_POLICY: Readonly<GlobalPolicy> = Object.freeze(defaultsCopy());

const NAMES: ReadonlySet<string> = new Set(TOOL_NAMES);
const MESSAGING: ReadonlySet<ToolName> = new Set(MESSAGING_TOOL_NAMES);
const REQUESTS: ReadonlySet<ToolName> = new Set(REQUEST_TOOL_NAMES);
const SERVER_ACTIONS: ReadonlySet<ToolName> = new Set([
  'list_agents',
  'open_session',
  'open_terminal',
  'close_session',
  'attach_folder',
  // They reach the network, not a window, so an allowed one runs without a ready window.
  'list_machines',
  'connect_machine',
  'disconnect_machine',
]);

export function isToolName(v: unknown): v is ToolName {
  return typeof v === 'string' && NAMES.has(v);
}

export function isMessagingTool(t: ToolName): boolean {
  return MESSAGING.has(t);
}

export function isRequestTool(t: ToolName): boolean {
  return REQUESTS.has(t);
}

// v0.64 predates the machine tools: a v0.64 layer never set them, so migration must not read them.
const MACHINES: ReadonlySet<ToolName> = new Set(MACHINE_TOOL_NAMES);
export function isMachineTool(t: ToolName): boolean {
  return MACHINES.has(t);
}

const LIBRARY: ReadonlySet<ToolName> = new Set(LIBRARY_TOOL_NAMES);

export function isLibraryTool(t: ToolName): t is LibraryToolName {
  return LIBRARY.has(t);
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const offered = (tool: ToolName, field: PolicyField): readonly PolicyValue[] => {
  const spec = TOOL_SPECS[tool];
  switch (field) {
    case 'access':
      return spec.access;
    case 'when':
      return WHEN_VALUES;
    case 'reach':
      return spec.reach ?? REACH_VALUES;
    case 'move':
      return MOVE_VALUES;
  }
};

/** v is offered for that tool's field. */
export function isValidField<F extends PolicyField>(
  tool: ToolName,
  field: F,
  v: unknown,
): v is NonNullable<ToolPolicy[F]> {
  return TOOL_SPECS[tool].fields.includes(field) && offered(tool, field).some((x) => x === v);
}

function setField<F extends PolicyField>(
  target: Partial<ToolPolicy>,
  f: F,
  v: ToolPolicy[F] | 'inherit',
): void {
  if (v === 'inherit') delete target[f];
  else target[f] = v;
}

/** The valid applicable fields of one raw tool entry; undefined when none survive. */
function coerceEntry(tool: ToolName, v: unknown): Partial<ToolPolicy> | undefined {
  if (!isRecord(v)) return undefined;
  const out: Partial<ToolPolicy> = {};
  for (const f of TOOL_SPECS[tool].fields) {
    const x = v[f];
    if (isValidField(tool, f, x)) setField(out, f, x);
  }
  return Object.keys(out).length ? out : undefined;
}

/** A v0.50 `true` switch: on, and unconditional because v0.50 had no on-screen condition. */
const legacyOn = (tool: ToolName): Partial<ToolPolicy> =>
  TOOL_SPECS[tool].fields.includes('when') ? { access: 'on', when: 'always' } : { access: 'on' };

/**
 * Complete global layer. When `v` is a record it wins and `legacy` is ignored; per tool, valid
 * applicable fields overlay the defaults. Otherwise a v0.50 `mcpTools` record migrates per tool:
 * true → {access:'on', when:'always'} (when only if applicable) over the defaults; false on a tool
 * whose v0.50 default was true (MESSAGING_TOOL_NAMES) → {access:'off'}; anything else → defaults.
 * Never throws.
 */
export function coerceGlobalPolicy(v: unknown, legacy?: unknown): GlobalPolicy {
  const out = defaultsCopy();
  if (isRecord(v)) {
    for (const t of TOOL_NAMES) Object.assign(out[t], coerceEntry(t, v[t]));
    return out;
  }
  if (!isRecord(legacy)) return out;
  for (const t of TOOL_NAMES) {
    // A v0.50 false only says something on a tool that defaulted to true (spec §3.1).
    if (legacy[t] === true) Object.assign(out[t], legacyOn(t));
    else if (legacy[t] === false && isMessagingTool(t)) out[t].access = 'off';
  }
  return out;
}

/** Known tools, applicable fields, valid values only; empty entries dropped; undefined when empty. */
export function coercePolicyLayer(v: unknown): PolicyLayer | undefined {
  if (!isRecord(v)) return undefined;
  const out: PolicyLayer = {};
  for (const t of TOOL_NAMES) {
    const entry = coerceEntry(t, v[t]);
    if (entry) out[t] = entry;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Known CLI kinds only, each through coercePolicyLayer; undefined when empty. */
export function coerceCliLayers(v: unknown): CliPolicyLayers | undefined {
  if (!isRecord(v)) return undefined;
  const out: CliPolicyLayers = {};
  for (const k of CLI_KINDS) {
    const layer = coercePolicyLayer(v[k]);
    if (layer) out[k] = layer;
  }
  return Object.keys(out).length ? out : undefined;
}

/** v0.50 Session.mcpToolOverrides: true → {access:'on', when:'always'}; false → {access:'off'}. */
export function migrateToolOverrides(v: unknown): PolicyLayer | undefined {
  if (!isRecord(v)) return undefined;
  const out: PolicyLayer = {};
  for (const t of TOOL_NAMES) {
    if (v[t] === true) out[t] = legacyOn(t);
    else if (v[t] === false) out[t] = { access: 'off' };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Per applicable field: first valid value in session, cli, global. Total; never throws. */
export function resolvePolicy(tool: ToolName, layers: PolicyLayers): ResolvedPolicy {
  const order: readonly [PolicySource, Partial<ToolPolicy> | undefined][] = [
    ['session', layers.session?.[tool]],
    ['cli', layers.cli?.[tool]],
    ['global', layers.global[tool]],
  ];
  const fields = TOOL_SPECS[tool].fields;
  const pick = <F extends PolicyField>(f: F): [ToolPolicy[F], PolicySource] => {
    for (const [src, entry] of order) {
      const v = isRecord(entry) ? entry[f] : undefined;
      if (isValidField(tool, f, v)) return [v, src];
    }
    // The global layer is complete once coerced; a corrupt one still resolves to the default.
    return [TOOL_SPECS[tool].defaults[f], 'global'];
  };
  const [access, accessSource] = pick('access');
  const policy: ToolPolicy = { access };
  const source: ResolvedPolicy['source'] = { access: accessSource };
  const field = <F extends PolicyField>(f: F): ToolPolicy[F] => {
    const [v, src] = pick(f);
    source[f] = src;
    return v;
  };
  if (fields.includes('when')) policy.when = field('when');
  if (fields.includes('reach')) policy.reach = field('reach');
  if (fields.includes('move')) policy.move = field('move');
  return { policy, source };
}

/** Immutable. A field 'inherit' deletes it; an emptied tool entry is dropped; undefined when empty. */
export function withPolicyPatch(
  layer: PolicyLayer | undefined,
  tool: ToolName,
  patch: ToolPolicyPatch,
): PolicyLayer | undefined {
  const entry: Partial<ToolPolicy> = { ...layer?.[tool] };
  if (patch.access !== undefined) setField(entry, 'access', patch.access);
  if (patch.when !== undefined) setField(entry, 'when', patch.when);
  if (patch.reach !== undefined) setField(entry, 'reach', patch.reach);
  if (patch.move !== undefined) setField(entry, 'move', patch.move);
  const next: PolicyLayer = { ...layer };
  if (Object.keys(entry).length) next[tool] = entry;
  else delete next[tool];
  return Object.keys(next).length ? next : undefined;
}

/** IPC boundary: null when any key isn't an applicable field, any value is invalid, or it is empty. */
export function coercePolicyPatch(tool: ToolName, v: unknown): ToolPolicyPatch | null {
  if (!isRecord(v)) return null;
  const fields = TOOL_SPECS[tool].fields;
  const keys = Object.keys(v);
  if (!keys.length || keys.some((k) => !fields.some((f) => f === k))) return null;
  let invalid = false;
  const pick = <F extends PolicyField>(
    f: F,
  ): NonNullable<ToolPolicy[F]> | 'inherit' | undefined => {
    if (!Object.hasOwn(v, f)) return undefined;
    const x = v[f];
    if (x === 'inherit' || isValidField(tool, f, x)) return x;
    invalid = true;
    return undefined;
  };
  const out: ToolPolicyPatch = {};
  const access = pick('access');
  if (access !== undefined) out.access = access;
  const when = pick('when');
  if (when !== undefined) out.when = when;
  const reach = pick('reach');
  if (reach !== undefined) out.reach = reach;
  const move = pick('move');
  if (move !== undefined) out.move = move;
  return invalid ? null : out;
}

/** Also the call flow's fail-closed answer for a policy that reached it as 'off'. */
export const toolDisabled = (tool: ToolName): ToolError =>
  toolError('tool_disabled', `${tool} is not enabled for this session`, undefined, {
    hint: `Review access to ${tool} in the agent’s Permissions side panel`,
  });

export const NOT_IN_SESSION_HINT =
  'Conduit MCP tools work only from a CLI that a Conduit terminal started; run it there';

/** Also the call flow's refusal when an ask finds no owner window while an app is connected. */
export const windowNotReady = (): ToolError =>
  toolError('window_not_ready', "this session's Conduit window isn't ready; try again shortly");

/**
 * Spec §3.3 steps 1–5; null ⇒ proceed. Steps 4–5 only for non-messaging tools; thunks run lazily.
 * `routed`: the call names another machine (CON-40 S3). It is a server action on this side (spec 4.6),
 * so it needs no ready window, and when:viewing never applies to it.
 */
export function gateToolCall(i: {
  sessionId: string | null;
  messagingOn: boolean;
  tool: ToolName;
  decision: Pick<PolicyDecision, 'decision' | 'rule'>;
  ownerReady: () => boolean;
  onScreen: () => boolean;
  appConnected: boolean;
  routed?: boolean;
}): ToolError | null {
  if (i.sessionId === null)
    return toolError('not_in_session', 'this MCP connection is not a Conduit session', undefined, {
      hint: NOT_IN_SESSION_HINT,
    });
  // The agent catalog answers with the master switch off: a 'none' row says why nothing messages.
  if (!i.messagingOn && i.tool !== 'list_agents')
    return toolError('messaging_off', 'Conduit messaging is turned off');
  if (i.decision.decision === 'deny') return toolDisabled(i.tool);
  if (isMessagingTool(i.tool) || isRequestTool(i.tool) || isLibraryTool(i.tool)) return null;
  const serverAction = SERVER_ACTIONS.has(i.tool) || i.routed === true;
  // REQ-D21c: with no app at all, an always-ask may wait for one, but only for a server action, which
  // can run once approved without a window (docs/specs/archive/2026-11-14-user-input-requests.md §4.3).
  if (
    !i.appConnected &&
    i.decision.decision === 'ask' &&
    i.decision.rule.when === 'always' &&
    serverAction
  )
    return null;
  // Without a ready window there is no card to ask on and no visibility to trust; an `on` server
  // action needs neither (architecture D8).
  if (!i.ownerReady())
    return i.decision.decision === 'allow' && serverAction ? null : windowNotReady();
  if (i.decision.rule.when === 'viewing' && !i.onScreen() && i.routed !== true)
    return toolError('caller_not_visible', `${i.tool} only runs while your session is on screen`);
  return null;
}
