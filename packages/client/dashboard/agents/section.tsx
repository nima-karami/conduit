import type { Directory } from '@conduit/protocol/network/directory';
import { List } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { EmptyState } from '../../components/empty-state';
import { createLiveAnnouncer } from '../../live-region';
import {
  type Section,
  type SectionHeader,
  useDialogs,
  useDirectory,
  useNavigation,
  useNetworkStore,
} from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
import { PasskeyOffer } from '../../sign-in/passkey-offer';
import { CloudPage } from '../cloud-page';
import { TABLE_STR } from '../table/table-strings';
import { columnChoices, sortChoice } from '../table/table-view';
import { useAgentActions } from './agent-actions';
import { AgentBlocks, AgentGroups } from './agent-groups';
import { AgentTable } from './agent-table';
import { type AgentQuery, agentGroups, isFiltering, NO_QUERY, type Space } from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import { agentFilter, viewChoices } from './filters';
import { NewSpaceDialog } from './new-space';
import { readSpaceLibrary, type SpaceItem } from './space-library';
import { type SpaceLibrary, SpacePage } from './space-page';
import { COLUMNS, type ColumnId, GROUPINGS, type GroupId, tableGroups } from './table-model';
import { usePageView } from './table-view-store';
import './agents.css';
import { Loading } from '../../loading/loading';

const ALL = 'all';
const NO_ITEMS: readonly SpaceItem[] = [];
const NONE_FOLDED: ReadonlySet<string> = new Set();

function useSpaceLibrary(space: Space | undefined): SpaceLibrary {
  const { cloud } = useNetworkStore();
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{
    of: string;
    items: readonly SpaceItem[] | null;
    failed: boolean;
  } | null>(null);
  const id = space?.id;
  const network = space?.network;
  // biome-ignore lint/correctness/useExhaustiveDependencies: trying again is a new attempt at the same space.
  useEffect(() => {
    if (id === undefined || network === undefined) return;
    const controller = new AbortController();
    void readSpaceLibrary(cloud, { id, network }, controller.signal).then((items) => {
      if (!controller.signal.aborted) setRead({ of: id, items, failed: items === null });
    });
    return () => controller.abort();
  }, [cloud, id, network, attempt]);
  const mine = read !== null && read.of === id ? read : null;
  return {
    items: mine?.items ?? null,
    failed: mine?.failed ?? false,
    retry: () => {
      setRead(null);
      setAttempt((n) => n + 1);
    },
  };
}

/** Says once that a machine went or came back; its rows only dim. */
function OfflineNews({ directory }: { directory: Directory | null }) {
  const region = useRef<HTMLDivElement>(null);
  const [announce] = useState(() => createLiveAnnouncer(() => region.current));
  const before = useRef(new Map<string, boolean>());
  useEffect(() => {
    const now = new Map<string, boolean>();
    const news: string[] = [];
    for (const machine of directory?.machines ?? []) {
      if (machine.access === 'locked') continue;
      now.set(machine.id, machine.online);
      const was = before.current.get(machine.id);
      if (was !== undefined && was !== machine.online)
        news.push(
          machine.online ? AGENTS_STR.back(machine.name) : AGENTS_STR.offline(machine.name),
        );
    }
    before.current = now;
    if (news.length > 0) announce(news.join('. '));
  }, [directory, announce]);
  return <div ref={region} className="sr-only" aria-live="polite" />;
}

function useNav(): ReturnType<Section['useNav']> {
  return { count: useDirectory()?.sessions.length };
}

const useView: Section['useView'] = (place) => {
  const store = useNetworkStore();
  const { go } = useNavigation();
  const { newAgent, share } = useDialogs();
  const directory = useDirectory();
  const status = useSyncExternalStore(store.subscribe, store.status);
  const actions = useAgentActions();
  const phone = useWindowSize() === 'phone';
  const [naming, setNaming] = useState(false);
  const [queries, setQueries] = useState<Readonly<Record<string, AgentQuery>>>({});

  const id = place.view === 'dashboard' && place.section === 'agents' ? place.space : undefined;
  const space = directory?.spaces.find((entry) => entry.id === id);
  /** Shown by name until the directory has it. */
  const [made, setMade] = useState<Space | null>(null);
  const madeListed = directory?.spaces.some((entry) => entry.id === made?.id);
  useEffect(() => {
    if (madeListed) setMade(null);
  }, [madeListed]);
  const arriving = !space && made !== null && made.id === id ? made : null;
  const library = useSpaceLibrary(space);
  const items = library.items ?? NO_ITEMS;
  const query = queries[id ?? ALL] ?? NO_QUERY;
  const setQuery = (next: AgentQuery) => setQueries((all) => ({ ...all, [id ?? ALL]: next }));

  const page = id === undefined ? ALL : `space:${id}`;
  const [pageView, setPageView] = usePageView(page);
  // Within a space there is one space, so it is neither a column nor a way to group.
  const onSpace = id !== undefined;
  const grouped = onSpace && pageView.group === 'space' ? 'none' : pageView.group;
  const hideable = COLUMNS.filter(
    (column) => column !== 'name' && !(onSpace && column === 'space'),
  );
  const columns = hideable.filter(
    (column) => !pageView.hidden.includes(column) && column !== grouped,
  );
  const sort = pageView.sort;
  const listed = useMemo(
    () =>
      directory && phone ? agentGroups(directory, query, () => pageView.list, Date.now()) : [],
    [directory, phone, query, pageView.list],
  );
  const tabled = useMemo(
    () =>
      directory && !phone
        ? tableGroups(directory, query, { sort, group: grouped }, Date.now(), id ?? null)
        : [],
    [directory, phone, query, sort, grouped, id],
  );
  const [folds, setFolds] = useState<Readonly<Record<string, ReadonlySet<string>>>>({});
  const folding = `${page} ${grouped}`;
  const folded = folds[folding] ?? NONE_FOLDED;
  const fold = (group: string) => {
    const next = new Set(folded);
    if (!next.delete(group)) next.add(group);
    setFolds((all) => ({ ...all, [folding]: next }));
  };

  const words = query.text.trim().toLocaleLowerCase();
  const kinds = query.picked.library ?? [];
  const shownItems = items.filter(
    (item) =>
      item.name.toLocaleLowerCase().includes(words) &&
      (kinds.length === 0 || kinds.includes(item.kind)),
  );

  const content = (): ReactNode => {
    if (!directory || arriving) return null;
    if (id !== undefined && !space)
      return <EmptyState variant="pane" title={AGENTS_STR.spaceGone} />;
    const groups = phone ? listed : tabled;
    if (isFiltering(query) && groups.length === 0 && shownItems.length === 0)
      return (
        <EmptyState
          variant="pane"
          title={AGENTS_STR.noMatch}
          action={
            <button type="button" className="btn btn--sm" onClick={() => setQuery(NO_QUERY)}>
              {AGENTS_STR.clearFilters}
            </button>
          }
        />
      );
    const table = (label: string) =>
      tabled.length > 0 && (
        <AgentTable
          label={label}
          groups={tabled}
          group={grouped}
          sort={sort}
          columns={columns}
          onSort={(next) => setPageView({ ...pageView, sort: next })}
          folded={folded}
          onFold={fold}
          actions={actions}
        />
      );
    if (space) {
      const own = listed.find((group) => group.space?.id === space.id);
      return (
        <SpacePage
          space={space}
          agents={
            (phone
              ? own && own.count > 0 && <AgentBlocks group={own} actions={actions} />
              : table(AGENTS_STR.space(space.name))) || null
          }
          items={shownItems}
          library={library}
        />
      );
    }
    const list = phone ? (
      <AgentGroups groups={listed} actions={actions} />
    ) : (
      <div className="agents-page">{table(AGENTS_STR.title)}</div>
    );
    const unjoined = directory.sessions.length === 0 && directory.machines.length === 0;
    const first = (
      <button
        type="button"
        className="btn btn--primary"
        onClick={() => go({ view: 'dashboard', section: 'machines' })}
      >
        {AGENTS_STR.firstMachine}
      </button>
    );
    // On a phone this list is all of Editor's "no agent picked", so it also says what is missing.
    if (phone && (unjoined || groups.length === 0))
      return (
        <EmptyState
          variant="pane"
          title={AGENTS_STR.noAgentsYet}
          action={
            unjoined ? (
              first
            ) : (
              <button type="button" className="btn btn--primary" onClick={() => newAgent({})}>
                {AGENTS_STR.newAgent}
              </button>
            )
          }
        />
      );
    if (unjoined)
      return (
        <>
          <div className="agents-page__first">{first}</div>
          {groups.length > 0 && list}
        </>
      );
    if (groups.length === 0) return <EmptyState variant="pane" title={AGENTS_STR.noAgents} />;
    return list;
  };

  const newSpace = () => setNaming(true);
  const menu = [
    ...(space ? actions.spaceMenu(space) : []),
    ...(directory && !onSpace ? [{ label: AGENTS_STR.newSpace, onClick: newSpace }] : []),
  ];
  const header: SectionHeader = {
    title: space?.name ?? arriving?.name ?? AGENTS_STR.title,
    ...(id !== undefined && { back: () => go({ view: 'dashboard', section: 'agents' }) }),
    ...(space && {
      people: [...new Set([space.owner, ...space.people])],
      ...(space.owner === directory?.me && {
        share: () => share({ kind: 'space', id: space.id }),
      }),
    }),
    ...(menu.length > 0 && { menu }),
    ...(directory && {
      search: { text: query.text, change: (text: string) => setQuery({ ...query, text }) },
      filter: agentFilter(directory, id ?? null, items, query, setQuery),
      ...(phone
        ? viewChoices(pageView.list, (list) => setPageView({ ...pageView, list }))
        : {
            table: {
              sort: sortChoice<ColumnId>(['name', ...columns], AGENTS_STR.columns, sort, (next) =>
                setPageView({ ...pageView, sort: next }),
              ),
              group: {
                value: grouped,
                options: GROUPINGS.filter((value) => !(onSpace && value === 'space')).map(
                  (value) => ({ value, label: AGENTS_STR.tableGroups[value] }),
                ),
                pick: (group: string) => setPageView({ ...pageView, group: group as GroupId }),
              },
              columns: columnChoices(
                TABLE_STR.columns,
                hideable,
                AGENTS_STR.columns,
                pageView.hidden,
                (hidden) => setPageView({ ...pageView, hidden }),
              ),
              more: AGENTS_STR.title,
            },
          }),
      add: {
        label: AGENTS_STR.newAgent,
        run: () => newAgent(space ? { space: space.id } : {}),
      },
    }),
  };
  return {
    header,
    split: space !== undefined,
    content: (
      <>
        <OfflineNews directory={directory} />
        {id === undefined && <PasskeyOffer />}
        <CloudPage>
          {(directory || status !== 'offline') && (
            <Loading
              ready={!!directory && !arriving}
              kind="rows"
              label={AGENTS_STR.loading}
              room={320}
            >
              {content()}
            </Loading>
          )}
        </CloudPage>
        {actions.overlays}
        {naming && id === undefined && (
          <NewSpaceDialog
            onMade={(space) => {
              setMade(space);
              go({ view: 'dashboard', section: 'agents', space: space.id });
            }}
            onClose={() => setNaming(false)}
          />
        )}
      </>
    ),
  };
};

export const agentsSection: Section = {
  id: 'agents',
  icon: <List size={16} />,
  label: AGENTS_STR.title,
  useNav,
  useView,
};
