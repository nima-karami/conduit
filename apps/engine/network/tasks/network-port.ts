import { randomUUID } from 'node:crypto';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Directory, MachineEntry, SessionEntry } from '@conduit/protocol/network/directory';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { agentToolArgs, type CallOutcome } from '@conduit/protocol/network/tasks';
import type { RecipientStatus, Result } from '@conduit/workspace/conduit-mcp/types';
import type { MachineView } from '@conduit/workspace/contracts/machines';
import { formatAddress, parseAddress } from '@conduit/workspace/network/addresses';
import { z } from 'zod';
import type { AgentTool } from '../../compose/module';
import {
  type NetworkPort,
  networkToolError,
  type OwnRemoteEntry,
} from '../../conduit-mcp/remote-routing';
import type { StructuredOutput } from '../../conduit-mcp/tools';
import { inboundMessageId, inboundThreadId } from '../transport/inbound-ids';
import type { createAgentNetwork } from './agent-network';
import { namedId, refuse } from './calls';
import { type LocalMachine, measuredMachines } from './measured-machines';

type Calls = ReturnType<typeof createAgentNetwork>['calls'];
/** The signed-in network as this engine sees it. */
export interface AgentView {
  machine: string;
  person: string;
  /** Null until the Cloud has said so once. */
  directory(): Pick<Directory, 'machines' | 'sessions'> | null;
  calls: Calls;
}
interface Deps {
  cloud(): Pick<CloudCaller, 'call'> | null;
  local: LocalMachine;
  view(): AgentView | null;
  onChange(listener: () => void): () => void;
  sessionOf(handle: string): string | null;
  selfName(): string;
  setStatus(message: string, address: string, status: RecipientStatus): Promise<void>;
  warn(): void;
}
type Open = Exclude<MachineEntry, { access: 'locked' }>;
const open = (machine: MachineEntry): machine is Open => machine.access !== 'locked';
const presence = {
  starting: 'busy',
  working: 'busy',
  needs_you: 'idle',
  idle: 'idle',
  ended: 'exited',
  checking: 'idle',
} as const satisfies Record<SessionEntry['state'], OwnRemoteEntry['presence']>;
const openArgs = z.strictObject(agentToolArgs.open_session.shape).omit({ machine: true });
const opened = z.object({ session: z.string(), task: z.string() });
const sent = z.object({ task: z.string().optional(), waiting: z.literal(true).optional() });

const toolAnswer = z.custom<Result<StructuredOutput>>(
  (value) =>
    z
      .union([
        z.object({ ok: z.literal(true), value: z.looseObject({}) }),
        z.object({
          ok: z.literal(false),
          error: z.looseObject({ code: z.string(), message: z.string() }),
        }),
      ])
      .safeParse(value).success,
);
/** That machine answers with its own short names, which say nothing here: a session goes by its id. */
function namedHere(answer: Result<StructuredOutput>, asked: unknown): Result<StructuredOutput> {
  if (!answer.ok) return answer;
  const value = z.looseObject({}).parse(answer.value);
  return {
    ok: true,
    value: {
      ...value,
      ...('session' in value ? { session: asked } : {}),
      ...('handle' in value ? { handle: value.session_id } : {}),
    },
  };
}

/** The machines and agents of the signed-in network. */
export function signedInNetwork(d: Deps): NetworkPort {
  function machines() {
    const view = d.view();
    return (view?.directory()?.machines ?? []).filter(open).filter((m) => m.id !== view?.machine);
  }
  const byId = (id: string) => machines().find((m) => m.id === id);
  function entry(session: SessionEntry, machine?: Open): OwnRemoteEntry {
    const { openedBy } = session;
    const machineName = machine?.name ?? session.machineName ?? session.machine;
    return {
      trust: 'own',
      handle: session.session,
      sessionId: session.session,
      label: session.title,
      address: formatAddress(session.session, session.machine),
      display: formatAddress(session.session, machineName),
      machineId: session.machine,
      machine: machineName,
      link: machine ? (machine.online ? 'up' : 'down') : 'degraded',
      parentSessionId: null,
      opener: openedBy && { handle: openedBy.session, machineId: openedBy.machine },
      agent: session.harness,
      project: null,
      home: '',
      roots: [],
      presence: presence[session.state],
      messaging: 'connected',
      mayMessage: session.agents !== 'view',
      connectable: true,
      notices: 'pull',
    };
  }
  function entries(): OwnRemoteEntry[] {
    const view = d.view();
    const all = new Map(machines().map((m) => [m.id, m]));
    return (view?.directory()?.sessions ?? [])
      .filter(
        (session) =>
          session.machine !== view?.machine && session.agents && session.state !== 'ended',
      )
      .map((session) => entry(session, all.get(session.machine)));
  }
  const row = (m: Open): MachineView => ({
    machine: m.name,
    machine_id: m.id,
    target: m.id,
    state: m.online ? 'up' : 'down',
    mode: 'full',
    os: m.system,
    arch: null,
    conduit_version: m.version,
    agents: m.agents.filter((a) => a.state === 'ready').map((a) => a.cli),
    sessions: entries().filter((e) => e.machineId === m.id).length,
    last_seen: new Date(m.lastSeen).toISOString(),
  });
  const knownSession = (machine: string, session: string) =>
    entries().find((row) => row.machineId === machine && row.sessionId === session);
  return {
    selfName: d.selfName,
    async taskMessage({ from, to, machine, text, parentTask, requestId, files }) {
      const failed = (error: NetworkErrorCode) => ({
        ok: false as const,
        error: networkToolError(error, refuse(error).message),
      });
      const view = d.view();
      if (!view) return failed('signed_out');
      const session = d.sessionOf(from);
      const target = machine ? to : d.sessionOf(to);
      if (!session || !target) return failed('no_access');
      if (machine && knownSession(machine, target)?.mayMessage !== true) return failed('no_access');
      const sender = { machine: view.machine, session };
      const recipient = { machine: machine ?? view.machine, session: target };
      if (parentTask === undefined && view.calls.needsParent(sender, recipient))
        return failed('task_required');
      const answer = await view.calls.message(
        sender,
        recipient,
        text,
        requestId,
        view.person,
        parentTask,
        files?.map(({ name, data }) => ({ name, bytes: data })),
      );
      if (!answer.ok) return { ok: false, error: networkToolError(answer.error, answer.message) };
      return {
        ok: true,
        value: {
          ...sent.parse(answer.value),
          message_id: inboundMessageId(view.machine, requestId),
          thread_id: inboundThreadId(view.machine, requestId, () => false),
          recipients: [{ handle: machine ? formatAddress(to, machine) : to, status: 'queued' }],
        },
      };
    },
    localTaskTarget(handle, raw) {
      const view = d.view();
      const session = d.sessionOf(handle);
      if (!view || !session) return null;
      const args = z.looseObject({}).safeParse(raw);
      if (!args.success) return null;
      const explicit = args.data.parentTask !== undefined || args.data.requestId !== undefined;
      const hasTasks = view.calls.hasTasks({ machine: view.machine, session });
      return explicit || hasTasks
        ? { machineId: view.machine, machine: d.selfName(), home: '', label: '' }
        : null;
    },
    sessionTarget(machine, session) {
      if (machines().some((row) => row.id === machine || row.name === machine)) return null;
      const targets = entries().filter(
        (row) =>
          row.sessionId === session && (row.machineId === machine || row.machine === machine),
      );
      if (targets.length !== 1) return null;
      const [target] = targets;
      return {
        machineId: target.machineId,
        machine: target.machine,
        home: '',
        label: target.label,
      };
    },
    tree() {
      const view = d.view();
      const seen = view?.directory();
      if (!view || !seen) return null;
      const sessions = seen.sessions
        .filter((s) => s.agents || s.machine === view.machine)
        .map(({ machine, session, openedBy }) => ({ machine, session, parent: openedBy }));
      return { here: view.machine, sessions };
    },
    // Someone else's machine that may come here isn't always one that I may see.
    hasPeer: (id) => (byId(id) ? true : z.uuid().safeParse(id).success ? null : false),
    ownLinkName: (id) => byId(id)?.name,
    ownMachines: () => {
      const person = d.view()?.person;
      return machines()
        .filter((m) => m.owner === person)
        .map(({ id, name }) => ({ machineId: id, name }));
    },
    remoteEntries: entries,
    listMachines: () => machines().map(row),
    measuredMachines: (ask) => measuredMachines({ ...d, machines, row }, ask),
    resolve(target) {
      const asked = parseAddress(target);
      const named = asked?.machine;
      if (!asked || !named) return null;
      const exact = entries().filter((e) => e.sessionId === asked.handle);
      const found = new Set([
        ...machines()
          .filter((m) => m.id === named || m.name === named)
          .map((m) => m.id),
        ...exact
          .filter((e) => e.machineId === named || e.machine === named)
          .map((e) => e.machineId),
      ]);
      if (!found.size) {
        const view = d.view();
        const own = view?.directory()?.machines.find((m) => m.id === view.machine);
        return view && (named === view.machine || (own && open(own) && named === own.name))
          ? { kind: 'local', handle: asked.handle }
          : null;
      }
      if (found.size > 1)
        return { kind: 'unknown', hint: 'more than one machine has that name; use its id' };
      const known = exact.find((e) => found.has(e.machineId));
      return known
        ? { kind: 'remote', entry: known }
        : { kind: 'unknown', hint: 'use an address from list_sessions' };
    },
    enqueue(msg, recipients, files = []) {
      const view = d.view();
      const current = new Set(
        entries()
          .filter((r) => r.mayMessage)
          .map((r) => r.address),
      );
      const session = d.sessionOf(msg.from);
      const send = (to: OwnRemoteEntry) => {
        // Person messages go through the authenticated Workbench route.
        if (
          !view ||
          !session ||
          !current.has(to.address) ||
          msg.attachments.length !== files.length
        )
          return { address: to.address, status: 'refused', reason: 'capability_off' } as const;
        const address = { machine: to.machineId, session: to.sessionId };
        void view.calls
          .message(
            { machine: view.machine, session },
            address,
            msg.body,
            namedId(`${msg.messageId} ${to.address}`),
            view.person,
            undefined,
            files.map(({ name, data }) => ({ name, bytes: data })),
          )
          .then((answer) =>
            answer.ok ? null : d.setStatus(msg.messageId, to.address, 'undelivered'),
          )
          .catch(d.warn);
        return { address: to.address, status: 'queued', reason: null } as const;
      };
      return recipients.map(send);
    },
    waitReading(address) {
      const asked = parseAddress(address);
      const machine = asked?.machine && byId(asked.machine);
      if (!asked || !machine) return null;
      // While these are off its sessions leave the directory, and they may still run.
      if (!open(machine) || !machine.online || !machine.remoteAccess) return 'unreachable';
      const session = d
        .view()
        ?.directory()
        ?.sessions.find((s) => s.machine === machine.id && s.session === asked.handle);
      return {
        sessionId: address,
        handle: address,
        // It was listed when the wait began, so one that is gone has been closed.
        presence: session ? presence[session.state] : 'exited',
        needsYou: session?.state === 'needs_you',
        completions: session?.turns ?? 0,
        // The host counts these in its own messages.
        unreadFrom: 0,
      };
    },
    peerCapabilitiesOf: (id) => (byId(id) ? { messaging: true, monitor: true, drive: true } : null),
    async call(machine, tool, args, handle, signal, callId) {
      const shared =
        (tool === 'read_screen' || tool === 'send_input') &&
        typeof args.session === 'string' &&
        knownSession(machine, args.session);
      const failed = (error: NetworkErrorCode, message: string) =>
        ({ ok: false, error: networkToolError(error, message) }) as const;
      if (!shared && !byId(machine) && machine !== d.view()?.machine)
        return failed('no_access', 'That machine is not one you may use.');
      const view = d.view();
      const session = d.sessionOf(handle);
      if (!view || !session) return failed('signed_out', 'Sign in to use other machines.');
      // Nothing takes the focus on another machine.
      const { focus: _focus, ...rest } = args;
      const from = { machine: view.machine, session };
      if (tool !== 'open_session') {
        const answer = await view.calls.run(from, machine, tool, rest, signal);
        if (!answer.ok) return failed(answer.error, answer.message);
        return namedHere(toolAnswer.parse(answer.value), rest.session);
      }
      const asked = openArgs.safeParse(rest);
      if (!asked.success) return failed('invalid', z.prettifyError(asked.error));
      const { requestId = callId ?? randomUUID(), parentTask, ...request } = asked.data;
      const answer = await view.calls.open(from, machine, request, requestId, parentTask);
      if (!answer.ok) return failed(answer.error, answer.message);
      const made = opened.parse(answer.value);
      return {
        ok: true,
        value: { session_id: made.session, handle: made.session, task: made.task },
      };
    },
    onChange: d.onChange,
  };
}

/** What an agent does with a task it has or gave, wherever the other agent is. */
export async function callAgentTool(
  { calls, machine, person }: AgentView,
  tool: AgentTool,
  args: unknown,
  session: string,
): Promise<CallOutcome> {
  const from = { machine, session };
  if (tool === 'cancel_task') {
    const asked = agentToolArgs.cancel_task.safeParse(args);
    return asked.success ? calls.cancel(from, asked.data.task, person) : refuse('invalid');
  }
  const asked = agentToolArgs.submit_worker_report.safeParse(args);
  if (!asked.success) return refuse('invalid');
  const { task, text, requestId } = asked.data;
  return calls.report(from, task, text, requestId, person);
}
