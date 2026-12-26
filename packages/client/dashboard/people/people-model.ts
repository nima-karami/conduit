import type { Directory } from '@conduit/protocol/network/directory';
import type { Person } from '../../sharing/access';
import { compareCells, type TableView } from '../table/table-view';
import { PEOPLE_STR as STR } from './people-strings';
import { type Invite, inviteName } from './use-invites';
import type { PeopleNetwork } from './use-people';

export const PEOPLE_COLUMNS = ['name', 'email', 'role', 'machines', 'agents', 'seen'] as const;
export type PeopleColumn = (typeof PEOPLE_COLUMNS)[number];
export const PEOPLE_GROUPS = ['none', 'role', 'state'] as const;
export type PeopleGroup = (typeof PEOPLE_GROUPS)[number];
/** In the order their rows and groups stand. */
export const PEOPLE_STATES = ['waiting', 'joined', 'invited'] as const;

interface Base {
  readonly key: string;
  readonly parent: null;
  readonly depth: 0;
  readonly name: string;
  readonly email: string;
  readonly role: string;
}
export type PeopleRow = Base &
  (
    | {
        readonly state: 'joined';
        readonly person: Person;
        /** Of what the reader's directory lists. */
        readonly machines: number;
        readonly agents: number;
      }
    | { readonly state: 'waiting'; readonly invite: Invite }
    | { readonly state: 'invited'; readonly invite: Invite }
  );

/** A session belongs to whoever owns its machine; one that has ended no longer counts. */
function owned(directory: Directory) {
  const owners = new Map(directory.machines.map((machine) => [machine.id, machine.owner]));
  const machines = new Map<string, number>();
  const agents = new Map<string, number>();
  const count = (of: Map<string, number>, owner: string | undefined) => {
    if (owner) of.set(owner, (of.get(owner) ?? 0) + 1);
  };
  for (const machine of directory.machines) count(machines, machine.owner);
  for (const session of directory.sessions)
    if (session.state !== 'ended') count(agents, owners.get(session.machine));
  return { machines, agents };
}

export function peopleRows(here: PeopleNetwork, invites: readonly Invite[]): PeopleRow[] {
  const { machines, agents } = owned(here.directory);
  const base = (key: string, name: string, email: string, role: string) =>
    ({ key, parent: null, depth: 0, name, email, role }) as const;
  return [
    ...here.people.map((person) => ({
      ...base(person.id, person.name, person.email ?? '', here.roleOf(person)?.id ?? ''),
      state: 'joined' as const,
      person,
      machines: machines.get(person.id) ?? 0,
      agents: agents.get(person.id) ?? 0,
    })),
    ...invites.map((invite) => ({
      ...base(`invite:${invite.id}`, inviteName(invite), invite.waiting?.email ?? '', invite.role),
      state: invite.waiting ? ('waiting' as const) : ('invited' as const),
      invite,
    })),
  ];
}

export interface PeopleQuery {
  readonly text: string;
  readonly picked: Readonly<Record<string, readonly string[]>>;
}

export function peopleGroups(
  here: PeopleNetwork,
  rows: readonly PeopleRow[],
  { text, picked }: PeopleQuery,
  { sort, group }: Pick<TableView<PeopleColumn, PeopleGroup>, 'sort' | 'group'>,
) {
  const words = text.trim().toLocaleLowerCase();
  const passes = (id: string, value: string) => !picked[id]?.length || picked[id].includes(value);
  const shown = rows.filter(
    (row) =>
      `${row.name} ${row.email}`.toLocaleLowerCase().includes(words) &&
      passes('role', row.role) &&
      passes('state', row.state),
  );
  const roleName = (id: string) => here.roles.find((role) => role.id === id)?.name ?? '';
  const way = sort.reversed ? -1 : 1;
  const joined = (row: PeopleRow, column: 'machines' | 'agents') =>
    row.state === 'joined' ? row[column] : 0;
  const compare = (a: PeopleRow, b: PeopleRow) => {
    const { column } = sort;
    if (column === 'name') return compareCells(a.name, b.name);
    if (column === 'email') return compareCells(a.email, b.email);
    if (column === 'role') return compareCells(roleName(a.role), roleName(b.role));
    if (column === 'machines' || column === 'agents') return joined(b, column) - joined(a, column);
    const seen = (row: PeopleRow) => (row.state === 'joined' ? row.person.lastSeen : 0);
    return seen(b) - seen(a);
  };
  // Who waits needs an answer and stands first; an invite nobody used stands last.
  const rank = (row: PeopleRow) => PEOPLE_STATES.indexOf(row.state);
  const sorted = [...shown].sort(
    (a, b) => rank(a) - rank(b) || compare(a, b) * way || compareCells(a.name, b.name),
  );
  if (group === 'none')
    return sorted.length ? [{ id: '', label: null, rows: sorted as readonly PeopleRow[] }] : [];
  const keys: readonly string[] =
    group === 'role' ? here.roles.map((role) => role.id) : PEOPLE_STATES;
  return keys.flatMap((id) => {
    const members = sorted.filter((row) => (group === 'role' ? row.role : row.state) === id);
    const label = group === 'role' ? roleName(id) : STR.states[id as PeopleRow['state']];
    return members.length ? [{ id, label, rows: members as readonly PeopleRow[] }] : [];
  });
}
