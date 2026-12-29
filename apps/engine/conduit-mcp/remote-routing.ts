// Node-free. The MCP host reads remote sessions through NetworkPort; the directory implementation
// lives in apps/engine/network/tasks/network-port.ts.

import type { SessionAddress } from '@conduit/protocol/network/directory';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import type { AttachmentSnapshot } from '@conduit/workspace/conduit-mcp/attachments';
import type { Capabilities } from '@conduit/workspace/conduit-mcp/remote-principal';
import {
  type Handle,
  type MessageRecord,
  type RecipientStatus,
  type Result,
  type SendMessageOutput,
  type ToolError,
  type ToolErrorCode,
  toolError,
} from '@conduit/workspace/conduit-mcp/types';
import type { AskSummary } from '@conduit/workspace/conduit-mcp/ui-types';
import type { ListMachinesOutput, MachineView } from '@conduit/workspace/contracts/machines';
import { parseAddress } from '@conduit/workspace/network/addresses';
import type { WaitReading } from './session-waits';
import type { DirectoryEntry, StructuredOutput } from './tools';

const TOOL_CODES: Partial<Record<NetworkErrorCode, ToolErrorCode>> = {
  invalid: 'invalid_args',
  no_access: 'not_permitted',
  not_found: 'not_found',
  limit: 'rate_limited',
  timeout: 'timed_out',
  conflict: 'invalid_args',
  would_loop: 'invalid_args',
  chain_too_long: 'invalid_args',
  task_required: 'invalid_args',
  session_ended: 'unknown_session',
};
// The session tools a lead may route to another machine.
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

export interface MonitorOpener {
  handle: string;
  machineId: string | null;
}

/** `reason` keeps the network's own code, which tells more cases apart. */
export const networkToolError = (error: NetworkErrorCode, message: string) =>
  toolError(TOOL_CODES[error] ?? 'unreachable', message, undefined, { reason: error });

interface RemoteAddress {
  handle: Handle;
  label: string;
  /** Canonical 'handle@m-xxxxxxxx'. */
  address: string;
  /** Shown form 'handle@<machine name>'. */
  display: string;
  machineId: string;
  machine: string;
  link: 'up' | 'degraded' | 'down';
}

export interface OwnRemoteEntry extends RemoteAddress, DirectoryEntry {
  trust: 'own';
  mayMessage?: boolean;
  /**
   * Who opened it, as I name them: a handle with machineId null is my own lead; otherwise a lead on
   * the machine named. Null when nobody I can name opened it.
   */
  opener: MonitorOpener | null;
}

export type RemoteEntry = OwnRemoteEntry;

export type RemoteResolution =
  | { kind: 'local'; handle: Handle }
  | { kind: 'remote'; entry: RemoteEntry }
  | { kind: 'unknown'; hint: string };

export interface RemoteRecipientOutcome {
  address: string;
  status: 'queued' | 'refused';
  reason:
    | 'peer_unreachable'
    | 'peer_revoked'
    | 'peer_incompatible'
    | 'capability_off'
    | 'outbox_full'
    | null;
}

export type SendTaskMessageOutput = SendMessageOutput & { task?: string; waiting?: boolean };

export interface NetworkPort {
  taskMessage?(input: {
    from: string;
    to: string;
    machine?: string;
    text: string;
    parentTask?: string;
    requestId: string;
    files?: readonly AttachmentSnapshot[];
  }): Promise<Result<SendTaskMessageOutput>>;
  localTaskTarget?(handle: string, args: unknown): RoutedTarget | null;
  sessionTarget?(machine: string, session: string): RoutedTarget | null;
  /** Every session in the directory that agents may see, ended ones too, and this machine's own id in it. */
  tree?(): {
    here: string;
    sessions: (SessionAddress & { parent: SessionAddress | null })[];
  } | null;
  hasPeer(machineId: string): boolean | null;
  remoteEntries(): RemoteEntry[];
  /**
   * Runs a session tool on another machine, as `principalHandle` there. The answer is that machine's
   * result, or a tool error.
   */
  call(
    machineId: string,
    tool: RoutedTool,
    args: Record<string, unknown>,
    principalHandle: string,
    signal: AbortSignal,
    callId?: string,
  ): Promise<Result<StructuredOutput>>;
  /** Null when the target names no other machine, so it is resolved here. */
  resolve(target: string): RemoteResolution | null;
  enqueue(
    msg: MessageRecord,
    recipients: RemoteEntry[],
    files?: readonly AttachmentSnapshot[],
  ): RemoteRecipientOutcome[];
  waitReading(address: string, callerHandle: Handle): WaitReading | 'unreachable' | null;
  /** What that machine lets me do, not what I let it do. */
  peerCapabilitiesOf(machineId: string): Capabilities | null;
  onChange(listener: () => void): () => void;
  /** Every machine I may use, with its state, meta and session count. */
  listMachines(): MachineView[];
  /**
   * The same with this machine, what each has and how busy it is (list_machines). Numbers that don't
   * come in time are null; it never fails for want of them. `mayOpen`: the asking agent may open sessions.
   */
  measuredMachines(ask: { mayOpen: boolean; signal: AbortSignal }): Promise<ListMachinesOutput>;
  /** This machine's name, shown to a remote lead that must be answered here (remote_ask). */
  selfName(): string;
  ownLinkName(machineId: string): string | undefined;
  /** The owner's other machines, also those that are offline. */
  ownMachines(): { machineId: string; name: string }[];
}

/** What the engine asks of the MCP host. */
export interface McpNetworkPort {
  spaceRuleChanges(
    from: string | null,
    to: string | null,
  ): import('@conduit/workspace/placement').SpaceRuleChange[] | null;
  /** A receipt or failure for a remote recipient of a message sent from here. */
  setRemoteStatus(messageId: string, address: string, status: RecipientStatus): Promise<void>;
}

/** The tools that take `machine`: they run on that machine, or on this one when it is absent. */
const MACHINE_ARG_TOOLS: ReadonlySet<RoutedTool> = new Set<RoutedTool>([
  'list_agents',
  'open_session',
  'open_terminal',
]);
/** The tools that take a `handle@machine` session address (CON-40 S3). */
const ADDRESS_ARG_TOOLS: ReadonlySet<RoutedTool> = new Set<RoutedTool>([
  'read_screen',
  'send_input',
  'close_session',
  'attach_folder',
]);
const MAX_MACHINE_CHARS = 128;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isRoutedTool = (name: string): name is RoutedTool =>
  ROUTED_TOOLS.some((tool) => tool === name);

/**
 * Where a session tool call goes. `machine` names the machine a call runs on (list_agents, open_*);
 * `address` is a session on a machine I dialed (read_screen, send_input, close_session). `args` are
 * what that machine reads: the machine is never forwarded, and the address's handle replaces it.
 */
export type RoutedIntent =
  | { tool: RoutedTool; kind: 'machine'; machine: string; args: Record<string, unknown> }
  | {
      tool: RoutedTool;
      kind: 'address';
      handle: string;
      /** The machine part as typed: a name or machine id. */
      machine: string;
      address: string;
      args: Record<string, unknown>;
    };

/** The machine a routed call names, as the lead typed it: a machine ref, or the address it reaches. */
export function routedRefOf(tool: string, args: unknown): string | null {
  const routed = routedIntentOf(tool, args);
  if (!routed.ok || routed.value === null) return null;
  return routed.value.kind === 'machine' ? routed.value.machine : routed.value.address;
}

/**
 * Whether a session tool call names another machine by its args. A malformed one counts too, so it is
 * refused as bad arguments, not as a window it never needed.
 */
export function isRoutedCall(tool: string, args: unknown): boolean {
  const routed = routedIntentOf(tool, args);
  return !routed.ok || routed.value !== null;
}

/**
 * The routed intent of a session tool call, or null when the call stays on this machine. A malformed
 * address or machine is invalid_args here, before anything is sent.
 */
export function routedIntentOf(tool: string, rawArgs: unknown): Result<RoutedIntent | null> {
  if (!isRoutedTool(tool)) return { ok: true, value: null };
  const args = isRecord(rawArgs) ? rawArgs : {};
  if (MACHINE_ARG_TOOLS.has(tool) && args.machine !== undefined) {
    const { machine, ...rest } = args;
    if (typeof machine !== 'string' || machine.length === 0 || machine.length > MAX_MACHINE_CHARS)
      return {
        ok: false,
        error: toolError('invalid_args', 'machine must be a machine name or id'),
      };
    return { ok: true, value: { tool, kind: 'machine', machine, args: rest } };
  }
  if (
    ADDRESS_ARG_TOOLS.has(tool) &&
    typeof args.session === 'string' &&
    args.session.includes('@')
  ) {
    const parsed = parseAddress(args.session);
    if (parsed === null || parsed.machine === null)
      return {
        ok: false,
        error: toolError('invalid_args', `${args.session} is not a handle@machine address`),
      };
    if (tool === 'close_session' && (args.sessions !== undefined || args.children !== undefined))
      return {
        ok: false,
        error: toolError(
          'invalid_args',
          'close one session on another machine at a time',
          undefined,
          { hint: 'pass session alone for a session on another machine' },
        ),
      };
    if (tool === 'close_session' && asksAsLead(args))
      return { ok: false, error: toolError('invalid_args', 'pass session alone') };
    return {
      ok: true,
      value: {
        tool,
        kind: 'address',
        handle: parsed.handle,
        machine: parsed.machine,
        address: args.session,
        args: { ...args, session: parsed.handle },
      },
    };
  }
  return { ok: true, value: null };
}

/** A machine or session on another machine, as the routed call needs it. */
export interface RoutedTarget {
  machineId: string;
  /** The name the machine is shown by. */
  machine: string;
  label: string;
  home: string;
}

/** The added machine a name or id names. Only machines I have added answer. */
export function machineTarget(
  network: Pick<NetworkPort, 'listMachines'>,
  ref: string,
): Result<RoutedTarget> {
  const matches = network
    .listMachines()
    .filter((m) => m.machine === ref || m.machine_id === ref || m.target === ref);
  const ids = [...new Set(matches.map((m) => m.machine_id))];
  const [only] = matches;
  if (only === undefined)
    return {
      ok: false,
      error: toolError('machine_unknown', `no machine is called ${ref}`, undefined, {
        hint: 'name a machine from list_machines',
      }),
    };
  if (ids.length > 1)
    return {
      ok: false,
      error: toolError('machine_unknown', `more than one machine is called ${ref}`, undefined, {
        hint: `retry with one of these ids: ${ids.join(', ')}`,
        valid: ids,
      }),
    };
  return {
    ok: true,
    value: {
      machineId: only.machine_id,
      machine: addressableName(network.listMachines(), only),
      label: '',
      home: '',
    },
  };
}

/**
 * The name a machine's results carry: its name when that is unique among the added machines and
 * survives as the machine part of an address; otherwise its id, so the address a result names is
 * always one the lead can send back (CON-40 S3 review).
 */
export function addressableName(
  machines: readonly Pick<MachineView, 'machine' | 'machine_id'>[],
  m: Pick<MachineView, 'machine' | 'machine_id'>,
): string {
  const sameName = machines.filter((x) => x.machine === m.machine).length;
  const usable = parseAddress(`handle@${m.machine}`)?.machine === m.machine;
  return sameName === 1 && usable ? m.machine : m.machine_id;
}

/*
 * A session address is resolved on the machine that owns the session, never from A's snapshot of it:
 * a snapshot lags and depends on B's monitor capability. A resolves only the machine part here, and
 * B decides whether the handle exists there.
 */

/** The name a session on another machine goes by in a result: handle@<machine name>, as list_sessions shows it. */
export function routedName(handle: string, machine: string): string {
  return `${handle}@${machine}`;
}

/** A routed result with its session named on the machine it came from. list_agents rows come back as they are. */
export function nameOnMachine(
  tool: RoutedTool,
  out: StructuredOutput,
  machine: string,
): StructuredOutput {
  if (tool === 'list_agents') return out;
  // Handles are renamed onto the machine; session ids (session_id, close_session's `closed`) pass
  // through as B's own ids (plan decision 5).
  const named: Record<string, unknown> = { ...out };
  for (const key of ['handle', 'session'] as const) {
    const value = named[key];
    if (typeof value === 'string') named[key] = routedName(value, machine);
  }
  return named;
}

/**
 * What an ask card shows for a routed call (the owner of this machine answers it here). A call whose
 * arguments can't be shown is null, so the caller refuses before it asks anyone.
 */
export function routedAskSummary(
  intent: RoutedIntent,
  target: RoutedTarget,
  shown: string | null,
): AskSummary | null {
  const { args } = intent;
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  switch (intent.tool) {
    case 'open_session': {
      const path = str(args.path);
      const agent = str(args.agent);
      if (path === null || agent === null) return null;
      const model = str(args.model);
      const message = str(args.message);
      return {
        tool: 'open_session',
        path,
        agent,
        focus: args.focus !== false,
        machine: target.machine,
        ...(model === null ? {} : { model }),
        ...(message === null ? {} : { message: message.length }),
      };
    }
    case 'open_terminal': {
      const path = str(args.path);
      const command = str(args.command);
      if (path === null || command === null) return null;
      return {
        tool: 'open_terminal',
        path,
        command,
        focus: args.focus !== false,
        machine: target.machine,
      };
    }
    case 'list_agents':
      return { tool: 'list_agents' };
    case 'read_screen':
      return { tool: 'read_screen', target: shown ?? target.machine };
    case 'close_session':
      return { tool: 'close_session', target: shown ?? target.machine };
    case 'attach_folder': {
      const path = str(args.path);
      if (path === null) return null;
      return { tool: 'attach_folder', path, target: shown ?? target.machine };
    }
    case 'send_input': {
      const text = str(args.text) ?? '';
      const keys = Array.isArray(args.keys)
        ? args.keys.filter((k): k is string => typeof k === 'string')
        : [];
      return {
        tool: 'send_input',
        target: shown ?? target.machine,
        label: target.label,
        home: target.home,
        text,
        keys,
      };
    }
  }
}

/** What a machine adds to close_session for a lead (led-close.ts). An agent can't pass it itself. */
export const asksAsLead = (args: unknown): boolean =>
  typeof args === 'object' && args !== null && ['led', 'path', 'via'].some((key) => key in args);

/** A control tool target naming another machine: orchestrate is v1 (NET §4.1), so say so plainly. */
export function remoteTargetRefusal(target: string): ToolError | null {
  const parsed = parseAddress(target);
  if (parsed === null || parsed.machine === null) return null;
  return toolError(
    'peer_unsupported',
    `${target} is on another machine; opening, typing into or reading sessions on other machines isn't available yet`,
    undefined,
    { hint: 'message it with send_message instead' },
  );
}

/** Local rows keep their order and come first, so a bare handle still finds its local session. */
export function mergeDirectory(
  local: DirectoryEntry[],
  remote: RemoteEntry[],
): (DirectoryEntry | RemoteEntry)[] {
  return [...local, ...remote];
}

export function isRemote(e: DirectoryEntry | RemoteEntry): e is RemoteEntry {
  return 'address' in e;
}
