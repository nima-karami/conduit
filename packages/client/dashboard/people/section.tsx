import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { Users as IconUsers } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { onDemandDialog, onDemandView } from '../../on-demand-view';
import { problem } from '../../pages/entry-page';
import { useCloudValue } from '../../sharing/cloud-values';
import { DashPanel } from '../../shell/dashboard-panel';
import {
  type Choice,
  type Filter,
  type Section,
  type SectionHeader,
  useNetworkStore,
} from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
import { PageLoading } from '../cloud-page';
import { type ActivityKind, describe, kindOf } from './activity-text';
import { Everyone } from './everyone';
import { ACTIVITY_STR, ROLES_STR, PEOPLE_STR as STR } from './people-strings';
import { type PeopleNetwork, usePeopleNetwork } from './use-people';
import { usePeopleNav } from './use-people-nav';
import './people.css';

const ActivityPage = onDemandView(() => import('./activity').then((m) => m.ActivityPage));
const PersonPage = onDemandView(
  () => import('./person-page').then((m) => m.PersonPage),
  () => <DashPanel as="article" surface="col-1" className="person" aria-busy />,
);
const RolesPage = onDemandView(() => import('./roles').then((m) => m.RolesPage));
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
      { id: 'people', label: STR.title, place: at },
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

const useView: Section['useView'] = (place) => {
  const { cloud } = useNetworkStore();
  const phone = useWindowSize() === 'phone';
  const { here, loaded, choice } = usePeopleNetwork();
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(NONE);
  const [sort, setSort] = useState('name');
  const [history, setHistory] = useState({ text: '', picked: NONE });
  const [open, setOpen] = useState<'invite' | 'role' | null>(null);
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
      header: { title: STR.title },
      split: true,
      content: alone(<PageLoading ready={false} label={STR.loading} />),
    };
  // With several networks the choice sits beside the sort, and only then.
  const group: Pick<SectionHeader, 'group'> = choice ? { group: choice } : {};
  const failed = loaded.error && !loaded.value && (
    <Failed error={loaded.error} retry={loaded.retry} />
  );

  if (page === 'roles')
    return {
      header: {
        title: STR.title,
        tabs: tabsFor(here, 'roles'),
        ...group,
        ...(here.may('roles.manage') && {
          add: { label: ROLES_STR.add, run: () => setOpen('role') },
        }),
      },
      split: true,
      content: alone(
        failed || <RolesPage here={here} adding={open === 'role'} onAdded={() => setOpen(null)} />,
      ),
    };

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
    return {
      header: {
        title: STR.title,
        tabs: tabsFor(here, 'activity'),
        ...group,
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
      split: true,
      content: alone(
        activity.error && !activity.value ? (
          <Failed error={activity.error} retry={activity.retry} />
        ) : (
          activity.value && (
            <ActivityPage
              here={here}
              entries={entries}
              filtering={filtering}
              onClear={() => setHistory({ text: '', picked: NONE })}
            />
          )
        ),
      ),
    };
  }

  const words = text.trim().toLocaleLowerCase();
  const shown = here.people
    .filter(
      (person) =>
        `${person.name} ${person.email ?? ''}`.toLocaleLowerCase().includes(words) &&
        passes(picked, 'role', here.roleOf(person)?.id),
    )
    .sort((a, b) => {
      if (sort === 'seen') return b.lastSeen - a.lastSeen;
      // The owner first, and the rest as anyone would look them up.
      const { owner } = here.network;
      return Number(b.id === owner) - Number(a.id === owner) || a.name.localeCompare(b.name);
    });
  const person = typeof page === 'object' ? page.person : undefined;
  const sorting: Choice = {
    value: sort,
    options: [
      { value: 'name', label: STR.sortName },
      { value: 'seen', label: STR.sortSeen },
    ],
    pick: setSort,
  };
  const header: SectionHeader = {
    title: STR.title,
    // On a phone one person is a page of their own; wider, they stand beside the list.
    ...(!(phone && person) && { tabs: tabsFor(here, 'people') }),
    ...group,
    ...(!(phone && person) && {
      search: { text, change: setText },
      filter: filterOf(
        [
          {
            id: 'role',
            label: STR.role,
            options: here.roles.map((role) => ({ value: role.id, label: role.name })),
          },
        ],
        picked,
        setPicked,
      ),
      sort: sorting,
      ...(here.may('people.manage') && {
        add: { label: STR.invite, run: () => setOpen('invite') },
      }),
    }),
  };
  const content: ReactNode = (
    <>
      {failed}
      <div className="people" data-picked={person !== undefined || undefined}>
        {!(phone && person) && (
          <Everyone
            here={here}
            shown={shown}
            picked={person}
            filtering={words !== '' || isPicked(picked)}
            onClear={() => {
              setText('');
              setPicked(NONE);
            }}
          />
        )}
        {person && <PersonPage key={person} here={here} id={person} />}
      </div>
      {open === 'invite' && (
        <InviteDialog network={here.network.id} onClose={() => setOpen(null)} />
      )}
    </>
  );
  return { header, content, split: true };
};

export const peopleSection: Section = {
  id: 'people',
  icon: <IconUsers size={16} />,
  label: STR.title,
  useNav: usePeopleNav,
  useView,
};
