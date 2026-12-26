import type { Grant, Level } from '@conduit/protocol/network/access';
import type { Directory, PersonEntry } from '@conduit/protocol/network/directory';
import { type AgentRow, agentRows, NO_QUERY } from '../agents/agent-tree';

export type Machine = Directory['machines'][number];
export type OpenMachine = Extract<Machine, { online: boolean }>;
export const isOpen = (machine: Machine): machine is OpenMachine => machine.access !== 'locked';
export function runningAgents(directory: Directory, now: number): Map<string, AgentRow[]> {
  const byMachine = new Map<string, AgentRow[]>();
  for (const row of agentRows(directory, NO_QUERY, 'needs-you', now)) {
    if (row.session.state === 'ended') continue;
    const known = byMachine.get(row.machine.id);
    if (known) known.push(row);
    else byMachine.set(row.machine.id, [row]);
  }
  return byMachine;
}

export interface AccessRow {
  readonly person: Pick<PersonEntry, 'id' | 'name'>;
  readonly level: Level;
  /** What they reach there. Empty for the whole machine. */
  readonly to: readonly string[];
}

/** Everyone a grant lets reach this machine, or something on it. */
export function accessRows(
  directory: Directory,
  grants: readonly Grant[],
  machine: string,
): AccessRow[] {
  const here = directory.sessions.filter((session) => session.machine === machine);
  const reached = ({ on }: Grant): string | null | undefined => {
    if (on.kind === 'machine') return on.id === machine ? null : undefined;
    if (on.kind === 'session')
      return on.machine === machine
        ? here.find(({ session }) => session === on.session)?.title
        : undefined;
    return here.some(({ space }) => space === on.id)
      ? directory.spaces.find(({ id }) => id === on.id)?.name
      : undefined;
  };
  const rows = new Map<string, { person: PersonEntry; level: Level; to: string[] }>();
  for (const grant of grants) {
    const to = reached(grant);
    const person = directory.people.find(({ id }) => id === grant.to);
    if (to === undefined || !person) continue;
    const key = `${grant.to} ${grant.level}`;
    const row = rows.get(key) ?? { person, level: grant.level, to: [] };
    if (to !== null) row.to.push(to);
    rows.set(key, row);
  }
  return [...rows.values()];
}
