import { Monitor, Settings } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { isDesktop } from '../../bridge';
import { EmptyState } from '../../components/empty-state';
import { onDemandView } from '../../on-demand-view';
import { useAccessRequests, useCloudValue } from '../../sharing/cloud-values';
import { DashPanel } from '../../shell/dashboard-panel';
import {
  type Section,
  type SectionHeader,
  useDialogs,
  useDirectory,
  useNavigation,
  useNetworkStore,
} from '../../shell/seams';
import { useAgentActions } from '../agents/agent-actions';
import { CloudPage, PageLoading } from '../cloud-page';
import { AddMachine } from './add-machine';
import { LockedMachine } from './locked-machine';
import { MachineCard } from './machine-card';
import {
  isOpen,
  type MachineSort,
  machineCards,
  machineFilter,
  machineSort,
  NO_MACHINE_QUERY,
  type OpenMachine,
  runningAgents,
} from './machine-list';
import { MACHINES_STR } from './machines-strings';
import { useMachineActions } from './use-machine-actions';
import { useMachineSettings } from './use-machine-settings';
import '../agents/agents.css';
import '../../pages/account.css';
import '../../sharing/sharing.css';
import './machines.css';

const MachinePage = onDemandView(
  () => import('./machine-page').then((m) => m.MachinePage),
  () => alone(null),
);
const ReplacedLinks = onDemandView(() => import('./replaced-links').then((m) => m.ReplacedLinks));

function useNav(): ReturnType<Section['useNav']> {
  return { count: useDirectory()?.machines.length };
}

/** What isn't cards or columns takes one panel. */
const alone = (node: ReactNode) => (
  <DashPanel surface="col-0" className="dash__panel--fill">
    {node}
  </DashPanel>
);

const useView: Section['useView'] = (place) => {
  const store = useNetworkStore();
  const { go } = useNavigation();
  const { newAgent } = useDialogs();
  const directory = useDirectory();
  const status = useSyncExternalStore(store.subscribe, store.status);
  const [query, setQuery] = useState(NO_MACHINE_QUERY);
  const [sort, setSort] = useState<MachineSort>('added');
  const [adding, setAdding] = useState(false);
  const agentActions = useAgentActions();

  const id = place.view === 'dashboard' && place.section === 'machines' ? place.machine : undefined;
  const machines = directory?.machines ?? [];
  const machine = machines.find((entry) => entry.id === id);
  const open = machine && isOpen(machine) ? machine : undefined;
  const mine = (entry: OpenMachine) => entry.owner === directory?.me;
  const settings = useMachineSettings(
    (id === undefined ? machines : machine ? [machine] : []).filter(
      (entry): entry is OpenMachine => isOpen(entry) && entry.online && mine(entry),
    ),
  );
  const actions = useMachineActions(settings);
  const { cloud } = store;
  const readGrants = useCallback(
    (signal: AbortSignal) => cloud.call('GET grants', { signal }),
    [cloud],
  );
  const grants = useCloudValue(open && mine(open) ? readGrants : null);
  const requests = useAccessRequests(
    id === undefined && machines.some(({ access }) => access === 'locked'),
  );
  const now = useMemo(() => (directory ? { directory, at: Date.now() } : null), [directory]);
  const cards = useMemo(
    () => (now ? machineCards(now.directory, query, sort, now.at) : []),
    [now, query, sort],
  );
  const running = useMemo(
    () => (now && id !== undefined ? (runningAgents(now.directory, now.at).get(id) ?? []) : []),
    [now, id],
  );

  const goTo = (to: string) => go({ view: 'dashboard', section: 'machines', machine: to });
  const add =
    store.origin === null
      ? undefined
      : { label: MACHINES_STR.add.title, run: () => setAdding(true) };

  const list = (): ReactNode => {
    if (machines.length === 0)
      return alone(
        add ? (
          <div className="agents-page__first">
            <button type="button" className="btn btn--primary" onClick={add.run}>
              {MACHINES_STR.first}
            </button>
          </div>
        ) : (
          <EmptyState variant="pane" title={MACHINES_STR.none} />
        ),
      );
    if (cards.length === 0)
      return alone(
        <EmptyState
          variant="pane"
          title={MACHINES_STR.noMatch}
          action={
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => setQuery(NO_MACHINE_QUERY)}
            >
              {MACHINES_STR.clearFilters}
            </button>
          }
        />,
      );
    return (
      <div className="machines">
        {cards.map((card) => (
          <MachineCard
            key={card.machine.id}
            card={card}
            update={actions.updateOf(card.machine.id)}
            notUpdated={actions.notUpdated(card.machine)}
            requests={requests}
            actions={{
              open: goTo,
              openAgent: agentActions.open,
              update: () => isOpen(card.machine) && void actions.update(card.machine),
            }}
          />
        ))}
      </div>
    );
  };
  const content = (): ReactNode => {
    if (!directory)
      return status === 'offline'
        ? null
        : alone(<PageLoading ready={false} label={MACHINES_STR.loading} />);
    if (id === undefined) return list();
    if (!machine) return alone(<EmptyState variant="pane" title={MACHINES_STR.gone} />);
    if (!open)
      return alone(
        <LockedMachine
          machine={machine.id}
          owner={directory.people.find((person) => person.id === machine.owner)}
        />,
      );
    return (
      <MachinePage
        key={open.id}
        directory={directory}
        machine={open}
        running={running}
        actions={agentActions}
        setUp={mine(open) && open.online ? (cli, step) => actions.setUp(open, cli, step) : null}
        grants={grants}
        notUpdated={open.online ? actions.notUpdated(open) : null}
        update={actions.updateOf(open.id)}
        onUpdate={() => void actions.update(open)}
      />
    );
  };

  const pageHeader = (): Partial<SectionHeader> => {
    const back = () => go({ view: 'dashboard', section: 'machines' });
    if (!open) return { back };
    const canStart = mine(open) || open.access === 'control-start';
    return {
      back,
      ...(mine(open) && {
        menu: actions.menu(open),
        ...(open.online && {
          actions: [
            {
              label: MACHINES_STR.settings,
              icon: <Settings size={16} aria-hidden />,
              run: () => actions.openSettings(open),
            },
          ],
        }),
      }),
      ...(canStart &&
        open.online && {
          add: {
            label: MACHINES_STR.newAgent,
            // The dialog knows this computer as the one without an id.
            run: () => newAgent(open.id === store.thisMachine ? {} : { machine: open.id }),
          },
        }),
    };
  };
  const header: SectionHeader = {
    title: machine?.name ?? MACHINES_STR.title,
    ...(id === undefined
      ? directory && {
          search: { text: query.text, change: (text: string) => setQuery({ ...query, text }) },
          filter: machineFilter(directory, query, setQuery),
          sort: machineSort(sort, setSort),
          add,
        }
      : pageHeader()),
  };
  return {
    header,
    split: true,
    content: (
      <>
        {id === undefined && isDesktop && <ReplacedLinks />}
        <CloudPage>{content()}</CloudPage>
        {actions.overlays}
        {agentActions.overlays}
        {adding && store.origin !== null && (
          <AddMachine origin={store.origin} onOpen={goTo} onClose={() => setAdding(false)} />
        )}
      </>
    ),
  };
};

export const machinesSection: Section = {
  id: 'machines',
  icon: <Monitor size={16} />,
  label: MACHINES_STR.title,
  useNav,
  useView,
};
