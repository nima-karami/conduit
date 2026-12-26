import type { Grant, Level } from '@conduit/protocol/network/access';
import type { Directory, PersonEntry } from '@conduit/protocol/network/directory';
import type { Choice, Filter } from '../../shell/seams';
import { type AgentRow, agentRows, NO_QUERY } from '../agents/agent-tree';
import { pickedFilter } from '../picked-filter';
import { MACHINES_STR } from './machines-strings';

export type Machine = Directory['machines'][number];
export type OpenMachine = Extract<Machine, { online: boolean }>;
export type MachineSort = keyof typeof MACHINES_STR.sorts;
/** `picked` holds the filter's values by group: person, state. */
export interface MachineQuery {
  readonly text: string;
  readonly picked: Readonly<Record<string, readonly string[]>>;
}
export interface MachineCard {
  readonly machine: Machine;
  readonly owner: PersonEntry | undefined;
  readonly mine: boolean;
  /** The ones that haven't ended; whoever waits for the person comes first. */
  readonly agents: readonly AgentRow[];
}

export const NO_MACHINE_QUERY: MachineQuery = { text: '', picked: {} };
export const isOpen = (machine: Machine): machine is OpenMachine => machine.access !== 'locked';
const stateOf = (machine: Machine) =>
  isOpen(machine) ? (machine.online ? 'online' : 'offline') : null;

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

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

export function machineCards(
  directory: Directory,
  { text, picked }: MachineQuery,
  sort: MachineSort,
  now: number,
): MachineCard[] {
  const people = new Map(directory.people.map((person) => [person.id, person]));
  const running = runningAgents(directory, now);
  const words = text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const allows = (group: string, value: string | null) =>
    !picked[group]?.length || (value !== null && picked[group].includes(value));
  const waits = (card: MachineCard) =>
    card.agents.some(({ session }) => session.state === 'needs_you') ? 0 : 1;
  const part = ({ machine, mine }: MachineCard) => (mine ? 0 : isOpen(machine) ? 1 : 2);

  return directory.machines
    .map(
      (machine): MachineCard => ({
        machine,
        owner: people.get(machine.owner),
        mine: machine.owner === directory.me,
        agents: running.get(machine.id) ?? [],
      }),
    )
    .filter(({ machine, owner, agents }) => {
      if (!allows('person', machine.owner) || !allows('state', stateOf(machine))) return false;
      const about = [machine.name, owner?.name ?? '', ...agents.map(({ session }) => session.title)]
        .join('\n')
        .toLocaleLowerCase();
      return words.every((word) => about.includes(word));
    })
    .sort(
      (a, b) =>
        part(a) - part(b) ||
        (sort === 'name' ? names.compare(a.machine.name, b.machine.name) : 0) ||
        (sort === 'needs-you' ? waits(a) - waits(b) : 0),
    );
}

export function machineFilter(
  directory: Directory,
  query: MachineQuery,
  change: (query: MachineQuery) => void,
): Filter {
  const owners = new Set(directory.machines.map((machine) => machine.owner));
  const states = new Set(directory.machines.map(stateOf));
  const groups = [
    {
      id: 'person',
      label: MACHINES_STR.person,
      options: directory.people
        .filter(({ id }) => owners.has(id))
        .map(({ id, name }) => ({ value: id, label: name })),
    },
    {
      id: 'state',
      label: MACHINES_STR.state,
      options: (['online', 'offline'] as const)
        .filter((state) => states.has(state))
        .map((state) => ({ value: state, label: MACHINES_STR[state] })),
    },
  ];
  return pickedFilter(groups, query, change);
}

export const machineSort = (value: MachineSort, pick: (sort: MachineSort) => void): Choice => ({
  value,
  options: Object.entries(MACHINES_STR.sorts).map(([id, label]) => ({ value: id, label })),
  pick: (sort) => pick(sort as MachineSort),
});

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
