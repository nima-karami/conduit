import type { Directory } from '@conduit/protocol/network/directory';
import { FolderPlus, List } from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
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
import { CloudPage, PageLoading } from '../cloud-page';
import { useAgentActions } from './agent-actions';
import { AgentGroups } from './agent-groups';
import {
  type AgentQuery,
  agentGroups,
  DEFAULT_VIEW,
  isFiltering,
  NO_QUERY,
  type Space,
  type SpaceView,
} from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import { agentFilter, viewChoices } from './filters';
import { NewSpaceDialog } from './new-space';
import { readSpaceLibrary, type SpaceItem } from './space-library';
import { type SpaceLibrary, SpacePage } from './space-page';
import './agents.css';

const ALL = 'all';
const NO_ITEMS: readonly SpaceItem[] = [];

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
  const preferences = useSyncExternalStore(store.subscribe, store.preferences);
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

  // The Agents page has no space of its own, so its view is kept under the person's id.
  const viewKey = id ?? directory?.me;
  /** Chosen here. Saving takes a moment, and the next choice builds on this one. */
  const [views, setViews] = useState<Readonly<Record<string, SpaceView>>>({});
  useEffect(() => {
    if (!preferences) return;
    const saved = (key: string, { sort, group }: SpaceView) =>
      preferences.spaces[key]?.sort === sort && preferences.spaces[key]?.group === group;
    setViews((all) => {
      const left = Object.entries(all).filter(([key, view]) => !saved(key, view));
      return left.length === Object.keys(all).length ? all : Object.fromEntries(left);
    });
  }, [preferences]);
  const view = (viewKey && (views[viewKey] ?? preferences?.spaces[viewKey])) || DEFAULT_VIEW;
  const groups = useMemo(
    () => (directory ? agentGroups(directory, query, () => view, Date.now()) : []),
    [directory, query, view],
  );
  const setView = useCallback(
    (next: SpaceView) => {
      if (!viewKey) return;
      const chosen = { ...views, [viewKey]: next };
      setViews(chosen);
      store.setPreferences({ spaces: { ...preferences?.spaces, ...chosen } });
    },
    [store, preferences, viewKey, views],
  );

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
    if (space)
      return (
        <SpacePage
          space={space}
          group={groups.find((group) => group.space?.id === space.id)}
          items={shownItems}
          library={library}
          actions={actions}
        />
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
          {groups.length > 0 && <AgentGroups groups={groups} actions={actions} />}
        </>
      );
    if (groups.length === 0) return <EmptyState variant="pane" title={AGENTS_STR.noAgents} />;
    return <AgentGroups groups={groups} actions={actions} />;
  };

  const newSpace = () => setNaming(true);
  const header: SectionHeader = {
    title: space?.name ?? arriving?.name ?? AGENTS_STR.title,
    ...(id !== undefined && { back: () => go({ view: 'dashboard', section: 'agents' }) }),
    ...(space && {
      people: [...new Set([space.owner, ...space.people])],
      menu: actions.spaceMenu(space),
      ...(space.owner === directory?.me && {
        share: () => share({ kind: 'space', id: space.id }),
      }),
    }),
    ...(directory &&
      id === undefined &&
      // An action takes a row of its own on a phone.
      (phone
        ? { menu: [{ label: AGENTS_STR.newSpace, onClick: newSpace }] }
        : {
            actions: [
              {
                label: AGENTS_STR.newSpace,
                icon: <FolderPlus size={16} aria-hidden />,
                run: newSpace,
              },
            ],
          })),
    ...(directory && {
      search: { text: query.text, change: (text: string) => setQuery({ ...query, text }) },
      filter: agentFilter(directory, id ?? null, items, query, setQuery),
      ...viewChoices(view, setView),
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
            <PageLoading ready={!!directory && !arriving} label={AGENTS_STR.loading}>
              {content()}
            </PageLoading>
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
