import { formatStateAge } from '@conduit/workspace/sidebar-state';
import { AtSign as IconAt } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { MenuEntry } from '../../components/context-menu';
import { PersonMark } from '../../components/person-mark';
import { SelectField } from '../../components/select-field';
import { IconCheck, IconClose } from '../../icons';
import { lastUsed } from '../../pages/account-strings';
import { problem } from '../../pages/entry-page';
import { isBelow, type Named, type Person, resourceKey, shareables } from '../../sharing/access';
import { useGrants } from '../../sharing/cloud-values';
import { HandOverOffers, useHandOvers } from '../../sharing/hand-over-offers';
import { ResourceGlyph } from '../../sharing/resource-glyph';
import { ShareDialog } from '../../sharing/share-dialog';
import { INVITE_STR } from '../../sharing/sharing-strings';
import { useKeptFocus } from '../../sharing/use-kept-focus';
import { DASHBOARD_STR } from '../../shell/dashboard-strings';
import { useNavigation } from '../../shell/seams';
import type { Column } from '../table/columns';
import { DataTable } from '../table/data-table';
import type { TableSort } from '../table/table-view';
import { Suspended } from './everyone';
import {
  type PeopleColumn,
  type PeopleGroup,
  type PeopleQuery,
  type PeopleRow,
  peopleGroups,
  peopleRows,
} from './people-model';
import { PEOPLE_STR as STR } from './people-strings';
import {
  NO_DROP,
  NothingMatches,
  OfItsOwn,
  RowEnd,
  type RowMenu,
  TableRowFrame,
  useNow,
  useRowMenus,
} from './table-parts';
import { useInvites } from './use-invites';
import type { PeopleNetwork } from './use-people';
import { useRoleChange } from './use-role-change';

const column = (id: PeopleColumn, width: number): Column<PeopleColumn> => ({
  id,
  label: STR.columns[id],
  width,
  // Counts run from the most, and Last seen from the newest.
  ...((id === 'machines' || id === 'agents' || id === 'seen') && { descendingFirst: true }),
});
/** The mark and 200 px of name. */
const NAME = column('name', 246);
const WIDTHS: Record<Exclude<PeopleColumn, 'name'>, number> = {
  email: 250,
  role: 150,
  machines: 110,
  agents: 90,
  seen: 150,
};
/** The first to go when the table is too narrow, as beside one person. */
const GOES: readonly PeopleColumn[] = ['agents', 'machines', 'email', 'role', 'seen'];

export function PeopleTable({
  here,
  picked,
  query,
  filtering,
  onClear,
  group,
  sort,
  columns,
  onSort,
  folded,
  onFold,
}: {
  here: PeopleNetwork;
  /** The person open beside the table. */
  picked: string | undefined;
  query: PeopleQuery;
  filtering: boolean;
  onClear(): void;
  group: PeopleGroup;
  sort: TableSort<PeopleColumn>;
  /** Without the name, which always shows. */
  columns: readonly PeopleColumn[];
  onSort(sort: TableSort<PeopleColumn>): void;
  folded: ReadonlySet<string>;
  onFold(id: string): void;
}) {
  const { go } = useNavigation();
  const now = useNow();
  const { directory, network } = here;
  const offers = useHandOvers();
  const grants = useGrants();
  const invites = useInvites(here);
  const roles = useRoleChange(here, (them) => {
    if (them.id === picked) go({ view: 'dashboard', section: 'people' });
  });
  const menus = useRowMenus();
  const [sharing, setSharing] = useState<{ what: Named; to: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useKeptFocus(box);
  const rows = useMemo(() => peopleRows(here, invites.invites), [here, invites.invites]);
  const groups = useMemo(
    () => peopleGroups(here, rows, query, { sort, group }),
    [here, rows, query, sort, group],
  );

  /** What the reader could share with them and hasn't. */
  function shareEntries(person: Person): MenuEntry[] {
    const shared = new Set(
      (grants.value ?? [])
        .filter((grant) => grant.by === directory.me && grant.to === person.id)
        .map(({ on }) => resourceKey(on)),
    );
    const more = shareables(directory, network.id).filter(({ on }) => !shared.has(resourceKey(on)));
    if (more.length === 0)
      return [{ label: INVITE_STR.nothingToShare, disabled: true, onClick: () => {} }];
    return more.map((what) => ({
      key: resourceKey(what.on),
      label: what.name,
      icon: <ResourceGlyph of={what} />,
      wrapLabel: true,
      onClick: () => setSharing({ what, to: person.id }),
    }));
  }

  const menuOf =
    (row: PeopleRow): RowMenu =>
    (follow) => {
      if (row.state === 'joined') {
        const { person } = row;
        return [
          ...(person.id === directory.me
            ? []
            : [{ label: STR.shareSomething, onClick: () => follow(shareEntries(person)) }]),
          ...(here.manages(person)
            ? [{ label: STR.remove, danger: true, onClick: () => roles.askRemove(person) }]
            : []),
        ];
      }
      const { invite } = row;
      const { waiting } = invite;
      if (waiting)
        return [
          { label: STR.letInAction, onClick: () => invites.askLetIn(invite, waiting) },
          { label: STR.refuseAction, danger: true, onClick: () => invites.refuse(invite) },
        ];
      return [
        {
          label: STR.yourLink,
          title: STR.oldStops,
          onClick: () => void invites.copyLink(invite.id),
        },
        { label: STR.cancelAction, danger: true, onClick: () => invites.cancel(invite) },
      ];
    };

  const open = (row: PeopleRow) =>
    go({
      view: 'dashboard',
      section: 'people',
      ...(row.key !== picked && { page: { person: row.key } }),
    });

  function cell(row: PeopleRow, id: PeopleColumn) {
    if (id === 'email') return row.email && <span title={row.email}>{row.email}</span>;
    if (id === 'role')
      return rolePick(row) ?? <span>{here.roles.find((one) => one.id === row.role)?.name}</span>;
    if (id === 'machines' || id === 'agents')
      return row.state === 'joined' && row[id] > 0 && <span>{row[id].toLocaleString()}</span>;
    if (row.state === 'invited') return <span>{INVITE_STR.daysLeft(row.invite.expiresAt)}</span>;
    if (row.state === 'waiting') return null;
    const { lastSeen } = row.person;
    const present = lastUsed(lastSeen, now) === null;
    return (
      <>
        {present && <span className="ptable__dot" aria-hidden />}
        <span title={new Date(lastSeen).toLocaleString()}>
          {present ? STR.here : formatStateAge(lastSeen, now)}
        </span>
      </>
    );
  }

  /** The role as a field, for someone the reader may change. */
  function rolePick(row: PeopleRow) {
    if (row.state !== 'joined' || !here.manages(row.person)) return null;
    const held = here.roleOf(row.person);
    return (
      <OfItsOwn>
        <SelectField
          ariaLabel={STR.roleOf(row.person.name)}
          value={held?.id ?? ''}
          options={here.roles
            .filter((one) => isBelow(one, here.mine))
            .map((one) => ({ value: one.id, label: one.name }))}
          onChange={(value) => {
            const next = here.roles.find((one) => one.id === value);
            if (held && next && next.id !== held.id) void roles.changeRole(row.person, held, next);
          }}
        />
      </OfItsOwn>
    );
  }

  function end(row: PeopleRow) {
    if (row.state === 'waiting') {
      const { invite } = row;
      const { waiting } = invite;
      if (!waiting) return null;
      return (
        <>
          <button
            type="button"
            className="iconbtn"
            aria-label={STR.letIn(waiting.name)}
            title={STR.letIn(waiting.name)}
            onClick={() => invites.askLetIn(invite, waiting)}
          >
            <IconCheck size={16} />
          </button>
          <button
            type="button"
            className="iconbtn"
            aria-label={STR.refuse(waiting.name)}
            title={STR.refuse(waiting.name)}
            onClick={() => invites.refuse(invite)}
          >
            <IconClose size={16} />
          </button>
        </>
      );
    }
    const has =
      row.state === 'invited' || row.person.id !== directory.me || here.manages(row.person);
    const done = row.state === 'invited' && invites.copied === row.invite.id;
    return has && menus.button(STR.moreFor(row.name), menuOf(row), done ? STR.copied : undefined);
  }

  const failure = invites.error ?? roles.error ?? (grants.error && problem(grants.error));
  return (
    <div ref={box} tabIndex={-1} className="ptable">
      <HandOverOffers offers={offers.value ?? []} />
      <Suspended key={network.id} here={here} />
      <p className="people__error" role="alert">
        {failure}
      </p>
      {groups.length === 0 && filtering ? (
        <NothingMatches onClear={onClear} />
      ) : (
        <DataTable
          label={DASHBOARD_STR.pages.people}
          first={NAME}
          columns={columns.flatMap((id) => (id === 'name' ? [] : column(id, WIDTHS[id])))}
          goes={GOES}
          sort={sort}
          onSort={onSort}
          groups={groups}
          tree={false}
          folded={folded}
          onFold={onFold}
          drop={NO_DROP}
          onOpen={(row) => {
            if (row.state === 'joined') return open(row);
            const { waiting } = row.invite;
            if (waiting) return invites.askLetIn(row.invite, waiting);
            // Pressing the row's own button keeps the menu joined to it.
            box.current?.querySelector<HTMLElement>('[data-cursor] .ptable__more')?.click();
          }}
          onMenu={(row, at) => menus.open(menuOf(row), at, true)}
          renderCell={cell}
          renderRow={(row, attributes, { cells, setCursor }) => (
            <TableRowFrame
              key={row.key}
              attributes={attributes}
              setCursor={setCursor}
              data-selected={row.key === picked || undefined}
              data-waiting={row.state === 'waiting' || undefined}
              onOpen={row.state === 'joined' ? () => open(row) : undefined}
              onMenu={(at) => menus.open(menuOf(row), at, false)}
            >
              <div role="rowheader" className="ptable__name">
                {row.state === 'joined' ? (
                  <PersonMark person={row.person} decorative />
                ) : (
                  <span className="ptable__mark" aria-hidden>
                    <IconAt size={16} />
                  </span>
                )}
                <bdi className="ptable__title" title={row.name}>
                  {row.name}
                </bdi>
              </div>
              {cells}
              <RowEnd>{end(row)}</RowEnd>
            </TableRowFrame>
          )}
        />
      )}
      {menus.menus}
      {invites.dialog}
      {roles.dialog}
      {sharing && (
        <ShareDialog on={sharing.what.on} to={sharing.to} onClose={() => setSharing(null)} />
      )}
    </div>
  );
}
