import type { Directory, PersonEntry } from '@conduit/protocol/network/directory';
import type { MachineFacts } from '@conduit/protocol/network/machine-facts';
import { useMemo, useRef } from 'react';
import { memoryPercent } from '../../machines/load-bar';
import { cliName } from '../../new-session/new-session-strings';
import type { Filter } from '../../shell/seams';
import { pickedFilter } from '../picked-filter';
import type { PlacedRow } from '../table/place-rows';
import { compareCells, type TableSort } from '../table/table-view';
import { isOpen, type Machine, runningAgents } from './machine-list';
import { MACHINES_STR } from './machines-strings';
import { installedPrograms, type Program } from './programs';

/** In the order they stand. The first is the machine itself. */
export const COLUMNS = [
  'name',
  'programs',
  'processor',
  'memory',
  'agents',
  'person',
  'added',
  'system',
  'version',
] as const;
export type ColumnId = (typeof COLUMNS)[number];
export const GROUPINGS = ['none', 'person', 'system', 'state'] as const;
export type GroupId = (typeof GROUPINGS)[number];
/** Their own way is the most first. */
export const MOST_FIRST: ReadonlySet<ColumnId> = new Set(['programs', 'agents']);

export interface MachineRow extends PlacedRow {
  readonly machine: Machine;
  readonly owner: PersonEntry | undefined;
  readonly mine: boolean;
  /** Empty when the directory doesn't say who. */
  readonly person: string;
  readonly programs: readonly Program[];
  /** How many have not ended. */
  readonly agents: number;
  readonly titles: readonly string[];
  /** Null while the machine is off, and until it has said. */
  readonly load: MachineFacts['load'];
  readonly added: number | null;
}

/** `picked` holds the filter's values by group: state, program, person. */
export interface MachineQuery {
  readonly text: string;
  readonly picked: Readonly<Record<string, readonly string[]>>;
}
export const NO_MACHINE_QUERY: MachineQuery = { text: '', picked: {} };

export function machineRows(
  directory: Directory,
  facts: ReadonlyMap<string, MachineFacts>,
  now: number,
): MachineRow[] {
  const people = new Map(directory.people.map((person) => [person.id, person]));
  const running = runningAgents(directory, now);
  return directory.machines.map((machine) => {
    const open = isOpen(machine) ? machine : null;
    const owner = people.get(machine.owner);
    const mine = machine.owner === directory.me;
    // A locked machine shows who owns it and nothing else.
    const said = open ? facts.get(machine.id) : undefined;
    const agents = open ? (running.get(machine.id) ?? []) : [];
    return {
      key: machine.id,
      parent: null,
      depth: 0,
      machine,
      owner,
      mine,
      person: mine ? MACHINES_STR.you : (owner?.name ?? ''),
      programs: open ? installedPrograms(open.agents) : [],
      agents: agents.length,
      titles: agents.map(({ session }) => session.title),
      load: (open?.online && said?.load) || null,
      added: said?.added ?? null,
    };
  });
}

const stateOf = ({ machine }: MachineRow) =>
  isOpen(machine) ? (machine.online ? 'online' : 'offline') : null;
const programNames = (row: MachineRow) => row.programs.map(({ cli }) => cliName(cli));

export function matches({ text, picked }: MachineQuery) {
  const words = text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const allows = (group: string, values: readonly (string | null)[]) =>
    !picked[group]?.length || values.some((value) => value && picked[group].includes(value));
  return (row: MachineRow) => {
    if (
      !allows('state', [stateOf(row)]) ||
      !allows('program', programNames(row)) ||
      !allows('person', [row.machine.owner])
    )
      return false;
    const about = [row.machine.name, row.owner?.name ?? '', ...row.titles]
      .join('\n')
      .toLocaleLowerCase();
    return words.every((word) => about.includes(word));
  };
}

export function machineFilter(
  rows: readonly MachineRow[],
  query: MachineQuery,
  change: (query: MachineQuery) => void,
): Filter {
  const states = new Set(rows.map(stateOf));
  const owners = new Map(rows.map((row) => [row.machine.owner, row.person]));
  return pickedFilter(
    [
      {
        id: 'state',
        label: MACHINES_STR.state,
        options: (['online', 'offline'] as const)
          .filter((state) => states.has(state))
          .map((state) => ({ value: state, label: MACHINES_STR[state] })),
      },
      {
        id: 'program',
        label: MACHINES_STR.program,
        options: [...new Set(rows.flatMap(programNames))]
          .sort(compareCells)
          .map((name) => ({ value: name, label: name })),
      },
      {
        id: 'person',
        label: MACHINES_STR.person,
        options: [...owners]
          .filter(([, label]) => label)
          .map(([value, label]) => ({ value, label })),
      },
    ],
    query,
    change,
  );
}

const DAY_MS = 86_400_000;
export function ageText(added: number, now: number): string {
  const days = Math.max(0, Math.floor((now - added) / DAY_MS));
  if (days < 60) return MACHINES_STR.ages.days(days);
  if (days < 365) return MACHINES_STR.ages.months(Math.round(days / 30));
  return MACHINES_STR.ages.years((days / 365).toFixed(1).replace('.0', ''));
}

/** Null is an empty cell. */
function value(row: MachineRow, column: ColumnId): number | string | null {
  const open = isOpen(row.machine) ? row.machine : null;
  if (column === 'name') return row.machine.name;
  if (column === 'programs') return row.programs.length || null;
  if (column === 'processor') return row.load?.processor ?? null;
  if (column === 'memory') return row.load && memoryPercent(row.load);
  if (column === 'agents') return row.agents || null;
  if (column === 'person') return row.person || null;
  // The column prints ages, so its smallest is the newest.
  if (column === 'added') return row.added === null ? null : -row.added;
  if (column === 'system') return open && MACHINES_STR.systems[open.system];
  return open?.version ?? null;
}

/** Online, then offline, then locked, whatever the column or direction. */
const part = ({ machine }: MachineRow) => (isOpen(machine) ? (machine.online ? 0 : 1) : 2);

export function compareMachines({ column, reversed }: TableSort<ColumnId>) {
  const way = (MOST_FIRST.has(column) ? -1 : 1) * (reversed ? -1 : 1);
  return (a: MachineRow, b: MachineRow) => {
    const x = value(a, column);
    const y = value(b, column);
    const order =
      x === null || y === null
        ? Number(x === null) - Number(y === null)
        : way *
          (typeof x === 'number' && typeof y === 'number'
            ? x - y
            : compareCells(String(x), String(y)));
    return part(a) - part(b) || order || compareCells(a.machine.name, b.machine.name);
  };
}

const STATES = ['online', 'offline', 'locked'];

/** What a row's group is told apart by, and its heading. */
function groupOf(row: MachineRow, group: GroupId): { id: string; label: string | null } {
  const { machine } = row;
  if (group === 'person')
    return { id: machine.owner, label: row.person || MACHINES_STR.someoneElse };
  if (group === 'system')
    return isOpen(machine)
      ? { id: machine.system, label: MACHINES_STR.systems[machine.system] }
      : { id: 'locked', label: MACHINES_STR.locked };
  if (group === 'state') {
    const state = stateOf(row) ?? 'locked';
    return { id: state, label: MACHINES_STR[state] };
  }
  return { id: '', label: null };
}

export function arrange(rows: readonly MachineRow[], sort: TableSort<ColumnId>, group: GroupId) {
  const groups = new Map<string, { id: string; label: string | null; keys: string[] }>();
  for (const row of [...rows].sort(compareMachines(sort))) {
    const of = groupOf(row, group);
    const known = groups.get(of.id);
    if (known) known.keys.push(row.key);
    else groups.set(of.id, { ...of, keys: [row.key] });
  }
  return [...groups.values()].sort(
    (a, b) =>
      (group === 'state' ? STATES.indexOf(a.id) - STATES.indexOf(b.id) : 0) ||
      Number(a.id === 'locked') - Number(b.id === 'locked') ||
      compareCells(a.label ?? '', b.label ?? ''),
  );
}

/**
 * The shown rows in their groups. The numbers in them are live, but the order is taken again only
 * when the person sorts, groups, filters or searches, when a machine comes, goes, or turns on or off,
 * and when a machine gets its first numbers.
 */
export function useMachineGroups(
  rows: readonly MachineRow[],
  sort: TableSort<ColumnId>,
  group: GroupId,
  query: MachineQuery,
) {
  const shown = rows.filter(matches(query));
  /** Numbers that lapse for a moment and come back are not new ones. */
  const measured = useRef(new Set<string>());
  for (const row of rows) if (row.load) measured.current.add(row.key);
  const when = JSON.stringify([
    sort,
    group,
    query,
    shown.map((row) => [
      row.key,
      part(row),
      groupOf(row, group).id,
      measured.current.has(row.key),
      row.added !== null,
    ]),
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `when` says what a new order is owed to.
  const arranged = useMemo(() => arrange(shown, sort, group), [when]);
  const live = new Map(shown.map((row) => [row.key, row]));
  return arranged.map(({ keys, ...of }) => ({
    ...of,
    rows: keys.flatMap((key) => live.get(key) ?? []),
  }));
}
