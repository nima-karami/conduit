import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { Users as IconUsers } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { onDemandDialog, onDemandView } from '../../on-demand-view';
import { problem } from '../../pages/entry-page';
import { useCloudValue } from '../../sharing/cloud-values';
import { DashPanel } from '../../shell/dashboard-panel';
import { DASHBOARD_STR } from '../../shell/dashboard-strings';
import {
  type Choice,
  type Filter,
  type Section,
  type SectionHeader,
  useNavigation,
  useNetworkStore,
} from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
import { TABLE_STR } from '../table/table-strings';
import { columnChoices, sortChoice, type TableView } from '../table/table-view';
import { ACTIVITY_GROUPS, activityRows } from './activity-model';
import { type ActivityKind, describe, kindOf } from './activity-text';
import { Everyone } from './everyone';
import { PEOPLE_COLUMNS, PEOPLE_GROUPS, PEOPLE_STATES } from './people-model';
import { ACTIVITY_STR, ROLES_STR, PEOPLE_STR as STR } from './people-strings';
import { useActivityView, usePeopleView, useRolesView } from './people-view-store';
import { ROLE_COLUMNS, ROLE_GROUPS } from './roles-model';
import { type PeopleNetwork, usePeopleNetwork } from './use-people';
import { usePeopleNav } from './use-people-nav';
import './people.css';
import { Waiting } from '../../loading/loading';

const waits = () => <Waiting kind="rows" label={STR.loading} room={320} />;
const ActivityPage = onDemandView(() => import('./activity').then((m) => m.ActivityPage), waits);
const PersonPage = onDemandView(
  () => import('./person-page').then((m) => m.PersonPage),
  () => (
    <DashPanel as="article" surface="col-1" className="person">
      <Waiting kind="rows" label={STR.loading} room={320} />
    </DashPanel>
  ),
);
const RolesPage = onDemandView(() => import('./roles').then((m) => m.RolesPage), waits);
const PeopleTable = onDemandView(() => import('./people-table').then((m) => m.PeopleTable), waits);
const RolesTable = onDemandView(() => import('./roles-table').then((m) => m.RolesTable), waits);
const ActivityTable = onDemandView(
  () => import('./activity-table').then((m) => m.ActivityTable),
  waits,
);
const InviteDialog = onDemandDialog(
  async () => (await import('../../sharing/invite-dialog')).InviteDialog,
);

type Picked = Readonly<Record<string, readonly string[]>>;
const NONE: Picked = {};
const isPicked = (picked: Picked) => Object.values(picked).some((values) => values.length > 0);
const passes = (picked: Picked, group: string, value: string | null | undefined) =>
  !picked[group]?.length || (value != null && picked[group].includes(value));

const alone = (node: ReactNode) => (
  <DashPanel surface="col-0" className="dash__panel--fill">
    {node}
  </DashPanel>
);

function filterOf(
  groups: readonly Omit<Filter['groups'][number], 'picked'>[],
  picked: Picked,
  change: (picked: Picked) => void,
): Filter {
  return {
    groups: groups.map((group) => ({ ...group, picked: picked[group.id] ?? [] })),
    change: (group, values) => change({ ...picked, [group]: values }),
    clear: () => change(NONE),
  };
}

function tabsFor(here: PeopleNetwork, selected: string): NonNullable<SectionHeader['tabs']> {
  const at = { view: 'dashboard', section: 'people' } as const;
  return {
    selected,
    items: [
      { id: 'people', label: DASHBOARD_STR.pages.people, place: at },
      { id: 'roles', label: STR.roles, place: { ...at, page: 'roles' } },
      ...(here.may('activity.see')
        ? [{ id: 'activity', label: STR.activity, place: { ...at, page: 'activity' } as const }]
        : []),
    ],
  };
}

function Failed({ error, retry }: { error: NetworkErrorCode; retry(): void }) {
  return (
    <p className="people__failed" role="alert">
      {problem(error)}
      <button type="button" className="btn btn--sm" onClick={retry}>
        {STR.retry}
      </button>
    </p>
  );
}

const NONE_FOLDED: ReadonlySet<string> = new Set();

/** The columns a table draws: not one hidden, nor the one its rows are grouped by. */
const drawn = <C extends string>(
  columns: readonly C[],
  hidden: readonly C[],
  grouped: string,
): C[] => columns.filter((one) => !hidden.includes(one) && one !== grouped);

/** The header of a table page: how it is grouped, its columns, and which network it is of. */
function tableTools<C extends string, G extends string>({
  view,
  change,
  fixed,
  columns,
  labels,
  groups,
  groupLabels,
  more,
  choice,
}: {
  view: TableView<C, G>;
  change(view: TableView<C, G>): void;
  /** The columns that are always drawn. */
  fixed: readonly C[];
  /** Those that can be hidden. */
  columns: readonly C[];
  labels: Record<C, string>;
  groups: readonly G[];
  groupLabels: Record<G, string>;
  more: string;
  choice: Choice | undefined;
}): Pick<SectionHeader, 'table' | 'menu'> {
  return {
    table: {
      sort: sortChoice(
        [...fixed, ...drawn(columns, view.hidden, view.group)],
        labels,
        view.sort,
        (sort) => change({ ...view, sort }),
      ),
      group: {
        value: view.group,
        options: groups.map((value) => ({ value, label: groupLabels[value] })),
        pick: (group) => change({ ...view, group: group as G }),
      },
      columns: columnChoices(TABLE_STR.columns, columns, labels, view.hidden, (hidden) =>
        change({ ...view, hidden }),
      ),
      more,
    },
    // A table's header has no place of its own for this choice, so it is in "…".
    ...(choice && {
      menu: choice.options.map(({ value, label }, i) => ({
        key: value,
        label,
        radio: true,
        checked: value === choice.value,
        heading: i === 0 ? STR.network : undefined,
        onClick: () => choice.pick(value),
      })),
    }),
  };
}

const useView: Section['useView'] = (place) => {
  const { cloud } = useNetworkStore();
  const { go } = useNavigation();
  const phone = useWindowSize() === 'phone';
  const { here, loaded, choice } = usePeopleNetwork();
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(NONE);
  const [sort, setSort] = useState('name');
  const [roleQuery, setRoleQuery] = useState({ text: '', picked: NONE });
  const [history, setHistory] = useState({ text: '', picked: NONE });
  const [open, setOpen] = useState<'invite' | 'role' | null>(null);
  const [peopleView, setPeopleView] = usePeopleView();
  const [rolesView, setRolesView] = useRolesView();
  const [activityView, setActivityView] = useActivityView();
  const [folds, setFolds] = useState<Readonly<Record<string, ReadonlySet<string>>>>({});
  const folding = (table: string, group: string) => {
    const key = `${table} ${group}`;
    const folded = folds[key] ?? NONE_FOLDED;
    return {
      folded,
      onFold(id: string) {
        const next = new Set(folded);
        if (!next.delete(id)) next.add(id);
        setFolds((all) => ({ ...all, [key]: next }));
      },
    };
  };
  const page = place.view === 'dashboard' && place.section === 'people' ? place.page : undefined;

  const id = here?.network.id;
  const activity = useCloudValue(
    useMemo(
      () =>
        id && page === 'activity'
          ? (signal: AbortSignal) =>
              cloud.call('GET networks/:id/activity', { params: { id }, signal })
          : null,
      [cloud, id, page],
    ),
  );

  if (!here)
    return {
      header: { title: DASHBOARD_STR.pages.people },
      split: phone,
      content: phone ? (
        alone(<Waiting kind="rows" label={STR.loading} room={320} />)
      ) : (
        <Waiting kind="rows" label={STR.loading} room={320} />
      ),
    };
  // A phone's page is cards under its head; wider, one panel holds the head and its table.
  const framed = (content: ReactNode) => (phone ? alone(content) : content);
  // With several networks the choice sits beside the sort, and only then.
  const group: Pick<SectionHeader, 'group'> = choice ? { group: choice } : {};
  const failed = loaded.error && !loaded.value && (
    <Failed error={loaded.error} retry={loaded.retry} />
  );

  if (page === 'roles') {
    const kinds = roleQuery.picked.kind ?? [];
    const grouped = rolesView.group;
    const hideable = ROLE_COLUMNS.filter((one) => one !== 'role');
    return {
      header: {
        title: DASHBOARD_STR.pages.people,
        tabs: tabsFor(here, 'roles'),
        ...(phone
          ? group
          : {
              search: {
                text: roleQuery.text,
                change: (next: string) => setRoleQuery({ ...roleQuery, text: next }),
              },
              filter: filterOf(
                [
                  {
                    id: 'kind',
                    label: ROLES_STR.kind,
                    options: (['ready', 'own'] as const).map((value) => ({
                      value,
                      label: ROLES_STR.kinds[value],
                    })),
                  },
                ],
                roleQuery.picked,
                (next) => setRoleQuery({ ...roleQuery, picked: next }),
              ),
              ...tableTools({
                view: rolesView,
                change: setRolesView,
                fixed: ['role'],
                columns: hideable,
                labels: ROLES_STR.columns,
                groups: ROLE_GROUPS,
                groupLabels: ROLES_STR.groups,
                more: STR.roles,
                choice,
              }),
            }),
        ...(here.may('roles.manage') && {
          add: { label: ROLES_STR.add, run: () => setOpen('role') },
        }),
      },
      split: phone,
      content: framed(
        failed ||
          (phone ? (
            <RolesPage here={here} adding={open === 'role'} onAdded={() => setOpen(null)} />
          ) : (
            <RolesTable
              here={here}
              adding={open === 'role'}
              onAdded={() => setOpen(null)}
              text={roleQuery.text.trim()}
              kinds={kinds}
              onClear={() => setRoleQuery({ text: '', picked: NONE })}
              group={grouped}
              sort={rolesView.sort}
              columns={drawn(hideable, rolesView.hidden, grouped)}
              onSort={(next) => setRolesView({ ...rolesView, sort: next })}
              {...folding('roles', grouped)}
            />
          )),
      ),
    };
  }

  if (page === 'activity') {
    const words = history.text.trim().toLocaleLowerCase();
    const all = activity.value ?? [];
    const kinds = new Set(all.map(kindOf));
    const entries = all.filter((entry) => {
      const { who, did } = describe(entry, here.directory, here.roles);
      return (
        `${who} ${did}`.toLocaleLowerCase().includes(words) &&
        passes(history.picked, 'person', entry.who) &&
        passes(history.picked, 'kind', kindOf(entry))
      );
    });
    const filtering = words !== '' || isPicked(history.picked);
    const clear = () => setHistory({ text: '', picked: NONE });
    const grouped = activityView.group;
    const hideable = ['kind', 'when'] as const;
    return {
      header: {
        title: DASHBOARD_STR.pages.people,
        tabs: tabsFor(here, 'activity'),
        ...(phone
          ? group
          : tableTools({
              view: activityView,
              change: setActivityView,
              fixed: ['person', 'what'],
              columns: hideable,
              labels: ACTIVITY_STR.columns,
              groups: ACTIVITY_GROUPS,
              groupLabels: ACTIVITY_STR.groups,
              more: STR.activity,
              choice,
            })),
        search: { text: history.text, change: (next) => setHistory({ ...history, text: next }) },
        filter: filterOf(
          [
            {
              id: 'person',
              label: ACTIVITY_STR.person,
              options: here.people.map((one) => ({ value: one.id, label: one.name })),
            },
            {
              id: 'kind',
              label: ACTIVITY_STR.kind,
              options: (Object.keys(ACTIVITY_STR.kinds) as ActivityKind[])
                .filter((kind) => kinds.has(kind))
                .map((kind) => ({ value: kind, label: ACTIVITY_STR.kinds[kind] })),
            },
          ],
          history.picked,
          (next) => setHistory({ ...history, picked: next }),
        ),
      },
      split: phone,
      content: framed(
        activity.error && !activity.value ? (
          <Failed error={activity.error} retry={activity.retry} />
        ) : (
          activity.value &&
            (phone ? (
              <ActivityPage here={here} entries={entries} filtering={filtering} onClear={clear} />
            ) : (
              <ActivityTable
                rows={activityRows(entries, here.directory, here.roles)}
                filtering={filtering}
                onClear={clear}
                group={grouped}
                sort={activityView.sort}
                columns={drawn(hideable, activityView.hidden, grouped)}
                onSort={(next) => setActivityView({ ...activityView, sort: next })}
                {...folding('activity', grouped)}
              />
            ))
        ),
      ),
    };
  }

  const words = text.trim().toLocaleLowerCase();
  const person = typeof page === 'object' ? page.person : undefined;
  const oneOnPhone = phone && person !== undefined;
  const filtering = words !== '' || isPicked(picked);
  const clear = () => {
    setText('');
    setPicked(NONE);
  };
  const roleFilter = {
    id: 'role',
    label: STR.role,
    options: here.roles.map((role) => ({ value: role.id, label: role.name })),
  };
  const sorting: Choice = {
    value: sort,
    options: [
      { value: 'name', label: STR.sortName },
      { value: 'seen', label: STR.sortSeen },
    ],
    pick: setSort,
  };
  const grouped = peopleView.group;
  const hideable = PEOPLE_COLUMNS.filter((one) => one !== 'name');
  const header: SectionHeader = {
    title: DASHBOARD_STR.pages.people,
    // On a phone one person is a page of their own; wider, they stand beside the list.
    ...(!oneOnPhone && { tabs: tabsFor(here, 'people') }),
    ...(phone && group),
    ...(!oneOnPhone && {
      search: { text, change: setText },
      filter: filterOf(
        [
          roleFilter,
          // Only someone who manages people is told of anyone who has not joined.
          ...(!phone && here.may('people.manage')
            ? [
                {
                  id: 'state',
                  label: STR.state,
                  options: PEOPLE_STATES.map((value) => ({ value, label: STR.states[value] })),
                },
              ]
            : []),
        ],
        picked,
        setPicked,
      ),
      ...(phone
        ? { sort: sorting }
        : tableTools({
            view: peopleView,
            change: setPeopleView,
            fixed: ['name'],
            columns: hideable,
            labels: STR.columns,
            groups: PEOPLE_GROUPS,
            groupLabels: STR.groups,
            more: DASHBOARD_STR.pages.people,
            choice,
          })),
      ...(here.may('people.manage') && {
        add: { label: STR.invite, run: () => setOpen('invite') },
      }),
    }),
  };
  const dialog = open === 'invite' && (
    <InviteDialog network={here.network.id} onClose={() => setOpen(null)} />
  );
  if (!phone) {
    const close = () => go({ view: 'dashboard', section: 'people' });
    const content = (
      <>
        {failed}
        <PeoplePage onClose={person === undefined ? undefined : close}>
          <div className="people-page__table">
            <PeopleTable
              here={here}
              picked={person}
              query={{ text, picked }}
              filtering={filtering}
              onClear={clear}
              group={grouped}
              sort={peopleView.sort}
              columns={drawn(hideable, peopleView.hidden, grouped)}
              onSort={(next) => setPeopleView({ ...peopleView, sort: next })}
              {...folding('people', grouped)}
            />
          </div>
          {person && <PersonPage key={person} here={here} id={person} onClose={close} />}
        </PeoplePage>
        {dialog}
      </>
    );
    return { header, content, split: false };
  }

  const shown = here.people
    .filter(
      (one) =>
        `${one.name} ${one.email ?? ''}`.toLocaleLowerCase().includes(words) &&
        passes(picked, 'role', here.roleOf(one)?.id),
    )
    .sort((a, b) => {
      if (sort === 'seen') return b.lastSeen - a.lastSeen;
      // The owner first, and the rest as anyone would look them up.
      const { owner } = here.network;
      return Number(b.id === owner) - Number(a.id === owner) || a.name.localeCompare(b.name);
    });
  const content: ReactNode = (
    <>
      {failed}
      <div className="people" data-picked={person !== undefined || undefined}>
        {!person && (
          <Everyone
            here={here}
            shown={shown}
            picked={person}
            filtering={filtering}
            onClear={clear}
          />
        )}
        {person && <PersonPage key={person} here={here} id={person} />}
      </div>
      {dialog}
    </>
  );
  return { header, content, split: true };
};

/** The table and, beside it, whoever is open. Escape closes them. */
function PeoplePage({ onClose, children }: { onClose?(): void; children: ReactNode }) {
  return (
    <div
      className="people-page"
      onKeyDown={(e) => {
        // A menu or a dialog outside this element has its own Escape, and so has a field.
        if (e.key !== 'Escape' || !onClose || e.defaultPrevented) return;
        const target = e.target as HTMLElement;
        if (!e.currentTarget.contains(target) || target.tagName === 'INPUT') return;
        e.preventDefault();
        onClose();
      }}
    >
      {children}
    </div>
  );
}

export const peopleSection: Section = {
  id: 'people',
  icon: <IconUsers size={16} />,
  label: DASHBOARD_STR.pages.people,
  useNav: usePeopleNav,
  useView,
};
