import type { Role } from '@conduit/protocol/network/access';
import { Lock as IconLock } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { IconCheck } from '../../icons';
import { useKeptFocus } from '../../sharing/use-kept-focus';
import type { Column } from '../table/columns';
import { DataTable } from '../table/data-table';
import type { TableSort } from '../table/table-view';
import { ROLES_STR as STR } from './people-strings';
import { upTo } from './role-dialog';
import { type RoleColumn, type RoleGroup, type RoleRow, roleGroups, roleRows } from './roles-model';
import {
  NO_DROP,
  NothingMatches,
  OfItsOwn,
  RowEnd,
  type RowMenu,
  TableRowFrame,
  useRowMenus,
} from './table-parts';
import type { PeopleNetwork } from './use-people';
import { holders, useRoleActions } from './use-role-actions';

const column = (id: RoleColumn, width: number): Column<RoleColumn> => ({
  id,
  label: STR.columns[id],
  width,
  // Those who have the most, and those who may, come first.
  ...(id !== 'role' && id !== 'upTo' && { descendingFirst: true }),
});
const NAME = column('role', 246);
const WIDTHS: Record<Exclude<RoleColumn, 'role'>, number> = {
  people: 100,
  upTo: 100,
  'machines.bring': 110,
  'library.propose': 110,
  'library.approve': 110,
  'people.manage': 110,
};
const GOES: readonly RoleColumn[] = [
  'people.manage',
  'library.approve',
  'library.propose',
  'machines.bring',
  'upTo',
  'people',
];

export function RolesTable({
  here,
  adding,
  onAdded,
  text,
  kinds,
  onClear,
  group,
  sort,
  columns,
  onSort,
  folded,
  onFold,
}: {
  here: PeopleNetwork;
  /** The header asked for a new one. */
  adding: boolean;
  onAdded(): void;
  text: string;
  kinds: readonly string[];
  onClear(): void;
  group: RoleGroup;
  sort: TableSort<RoleColumn>;
  /** Without the name, which always shows. */
  columns: readonly RoleColumn[];
  onSort(sort: TableSort<RoleColumn>): void;
  folded: ReadonlySet<string>;
  onFold(id: string): void;
}) {
  const actions = useRoleActions(here, adding, onAdded);
  const menus = useRowMenus();
  const box = useRef<HTMLDivElement>(null);
  useKeptFocus(box);
  const groups = useMemo(
    () =>
      roleGroups(
        roleRows(here.roles, (role) => holders(here, role).length),
        text,
        kinds,
        { sort, group },
      ),
    [here, text, kinds, sort, group],
  );
  const menuOf =
    ({ role }: RoleRow): RowMenu =>
    () =>
      actions.manages ? actions.menu(role) : [];
  const openOf = (role: Role) => (actions.editable(role) ? () => actions.edit(role) : undefined);

  function cell({ role, people }: RoleRow, id: RoleColumn) {
    if (id === 'role') return null;
    if (id === 'people') return <span>{people.toLocaleString()}</span>;
    if (id === 'upTo') return <span>{upTo(role)}</span>;
    return (
      role.permissions.includes(id) && (
        <span className="ptable__yes" role="img" aria-label={STR.yes} title={STR.permission[id]}>
          <IconCheck size={16} />
        </span>
      )
    );
  }

  return (
    <div ref={box} tabIndex={-1} className="ptable">
      {groups.length === 0 && (text !== '' || kinds.length > 0) ? (
        <NothingMatches onClear={onClear} />
      ) : (
        <DataTable
          label={STR.table}
          first={NAME}
          columns={columns.flatMap((id) => (id === 'role' ? [] : column(id, WIDTHS[id])))}
          goes={GOES}
          sort={sort}
          onSort={onSort}
          groups={groups}
          tree={false}
          folded={folded}
          onFold={onFold}
          drop={NO_DROP}
          onOpen={({ role }) => openOf(role)?.()}
          onMenu={(row, at) => menus.open(menuOf(row), at, true)}
          renderCell={cell}
          renderRow={(row, attributes, { cells, setCursor }) => {
            const { role } = row;
            return (
              <TableRowFrame
                key={row.key}
                attributes={attributes}
                setCursor={setCursor}
                onOpen={openOf(role)}
                onMenu={(at) => menus.open(menuOf(row), at, false)}
              >
                <div role="rowheader" className="ptable__name">
                  {/* In the mark's place, so that names line up with their column's. */}
                  <span className="ptable__mark">
                    {role.builtIn && (
                      <span role="img" aria-label={STR.readyMade} title={STR.readyMade}>
                        <IconLock size={14} aria-hidden />
                      </span>
                    )}
                  </span>
                  {actions.editable(role) ? (
                    <OfItsOwn>
                      <button
                        type="button"
                        // The list has one tab stop; Enter on the row does the same.
                        tabIndex={-1}
                        className="ptable__title ptable__link"
                        aria-label={STR.edit(role.name)}
                        onClick={() => actions.edit(role)}
                      >
                        {role.name}
                      </button>
                    </OfItsOwn>
                  ) : (
                    <bdi className="ptable__title" title={role.name}>
                      {role.name}
                    </bdi>
                  )}
                </div>
                {cells}
                <RowEnd>{actions.manages && menus.button(STR.more(role.name), menuOf(row))}</RowEnd>
              </TableRowFrame>
            );
          }}
        />
      )}
      {menus.menus}
      {actions.dialogs}
    </div>
  );
}
