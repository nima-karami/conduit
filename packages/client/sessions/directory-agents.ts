import type { Directory, PersonEntry } from '@conduit/protocol/network/directory';
import { id as networkId } from '@conduit/protocol/network/result';
import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import type { AgentNode } from '@conduit/workspace/agent-node';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import type { Project } from '@conduit/workspace/types';
import { sessionMachine } from './session-machine';
import { SIDEBAR_STR } from './sidebar-strings';

export interface DirectoryAgent extends AgentNode {
  icon: ResolvedSessionIcon;
  harness: string;
  form?: 'full' | 'lite';
  /** The person may only look at it. */
  viewOnly?: boolean;
  /** The machine's owner, when that is somebody else. */
  person?: Pick<PersonEntry, 'id' | 'name'>;
}

/**
 * A parent as this window lists it. An opener on another machine has no session id here, only its
 * machine and the id it has there; another machine names a parent on this one by its full address.
 */
export function withParentElsewhere<T extends AgentNode>(node: T, thisMachine: string | null): T {
  if (node.treeParentId) {
    const { machine, id } = split(node.treeParentId);
    return machine !== null && machine === thisMachine ? { ...node, treeParentId: id } : node;
  }
  const machine = networkId.safeParse(node.openedBy?.machineId);
  if (node.treeParentId !== undefined || !node.openedBy || !machine.success) return node;
  const at = machine.data === thisMachine ? null : machine.data;
  return { ...node, treeParentId: qualify(at, node.openedBy.handle) };
}

export function directoryAgents(
  directory: Directory | null,
  thisMachine: string | null,
  projects: readonly Project[],
): DirectoryAgent[] {
  if (!directory) return [];
  const machines = new Map(directory.machines.map((machine) => [machine.id, machine]));
  const projectIds = new Map(projects.flatMap((p) => (p.space ? [[p.space, p.id] as const] : [])));
  const idOf = (machine: string, session: string) =>
    qualify(machine === thisMachine ? null : machine, session);

  const people = new Map(directory.people.map((person) => [person.id, person]));
  // This computer's own are listed by the window that owns each, from its own state.
  const elsewhere = directory.sessions.filter((session) => session.machine !== thisMachine);
  return elsewhere.map((session) => {
    const id = idOf(session.machine, session.session);
    const machine = machines.get(session.machine);
    const device = sessionMachine(machine, session);
    const owner = machine && 'owner' in machine ? machine.owner : undefined;
    return {
      id,
      name: session.title,
      home: '',
      roots: [],
      status: session.state === 'ended' ? 'exited' : 'running',
      createdAt: session.lastActivity,
      lastActiveAt: session.lastActivity,
      projectId: session.space ? projectIds.get(session.space) : undefined,
      busy: session.state === 'working' || session.state === 'starting',
      attentionReason: session.state === 'needs_you' ? 'blocked' : undefined,
      treeParentId: session.openedBy
        ? idOf(session.openedBy.machine, session.openedBy.session)
        : null,
      remote: {
        machineId: session.machine,
        machineName: device.name ?? SIDEBAR_STR.anotherMachine,
        offline: device.online === false,
      },
      icon: { type: 'kind', kind: agentIconKindFromText(session.harness) ?? 'terminal' },
      harness: session.harness,
      form: device.form,
      viewOnly: session.access === 'view',
      person: owner === directory.me ? undefined : people.get(owner ?? ''),
    };
  });
}
