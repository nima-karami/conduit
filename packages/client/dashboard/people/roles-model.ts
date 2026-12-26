import { level, type Role } from '@conduit/protocol/network/access';
import { compareCells, type TableView } from '../table/table-view';
import { ROLES_STR as STR } from './people-strings';

/** The permissions that have a column, each under its own id. */
export const ROLE_PERMISSIONS = [
  'machines.bring',
  'library.propose',
  'library.approve',
  'people.manage',
] as const;
export const ROLE_COLUMNS = ['role', 'people', 'upTo', ...ROLE_PERMISSIONS] as const;
export type RoleColumn = (typeof ROLE_COLUMNS)[number];
export const ROLE_GROUPS = ['none', 'kind'] as const;
export type RoleGroup = (typeof ROLE_GROUPS)[number];

export interface RoleRow {
  readonly key: string;
  readonly parent: null;
  readonly depth: 0;
  readonly role: Role;
  readonly people: number;
  readonly kind: keyof typeof STR.kinds;
}

export const roleRows = (roles: readonly Role[], having: (role: Role) => number): RoleRow[] =>
  roles.map((role) => ({
    key: role.id,
    parent: null,
    depth: 0,
    role,
    people: having(role),
    kind: role.builtIn ? 'ready' : 'own',
  }));

export function roleGroups(
  rows: readonly RoleRow[],
  text: string,
  kinds: readonly string[],
  { sort, group }: Pick<TableView<RoleColumn, RoleGroup>, 'sort' | 'group'>,
) {
  const words = text.trim().toLocaleLowerCase();
  const way = sort.reversed ? -1 : 1;
  const compare = (a: RoleRow, b: RoleRow) => {
    const { column } = sort;
    if (column === 'role') return compareCells(a.role.name, b.role.name);
    if (column === 'people') return b.people - a.people;
    if (column === 'upTo')
      return level.options.indexOf(a.role.maxLevel) - level.options.indexOf(b.role.maxLevel);
    // Those that may come first.
    return (
      Number(b.role.permissions.includes(column)) - Number(a.role.permissions.includes(column))
    );
  };
  // Equal ones keep the order the Cloud lists them in.
  const sorted = rows
    .filter(
      (row) =>
        row.role.name.toLocaleLowerCase().includes(words) &&
        (kinds.length === 0 || kinds.includes(row.kind)),
    )
    .sort((a, b) => compare(a, b) * way);
  if (group === 'none')
    return sorted.length ? [{ id: '', label: null, rows: sorted as readonly RoleRow[] }] : [];
  return (['ready', 'own'] as const).flatMap((id) => {
    const members = sorted.filter((row) => row.kind === id);
    return members.length
      ? [{ id, label: STR.kinds[id], rows: members as readonly RoleRow[] }]
      : [];
  });
}
