import { Monitor, Settings } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { isDesktop } from '../../bridge';
import { EmptyState } from '../../components/empty-state';
import { useMachineFacts } from '../../machines/machine-facts';
import { onDemandView } from '../../on-demand-view';
import { useAccessRequests, useCloudValue } from '../../sharing/cloud-values';
import { DashPanel } from '../../shell/dashboard-panel';
import { DASHBOARD_STR } from '../../shell/dashboard-strings';
import {
  type Section,
  type SectionHeader,
  useDialogs,
  useDirectory,
  useNavigation,
  useNetworkStore,
} from '../../shell/seams';
import { useWindowSize } from '../../shell/window-size';
import { useAgentActions } from '../agents/agent-actions';
import { CloudPage } from '../cloud-page';
import { TABLE_STR } from '../table/table-strings';
import { columnChoices, sortChoice } from '../table/table-view';
import { AddMachine } from './add-machine';
import { LockedMachine } from './locked-machine';
import { isOpen, type OpenMachine, runningAgents } from './machine-list';
import { MachineTable } from './machine-table';
import {
  COLUMNS,
  type ColumnId,
  GROUPINGS,
  type GroupId,
  machineFilter,
  machineRows,
  NO_MACHINE_QUERY,
  useMachineGroups,
} from './machine-table-model';
import { useMachineView } from './machine-view-store';
import { MACHINES_STR } from './machines-strings';
import { useMachineActions } from './use-machine-actions';
import { useMachineSettings } from './use-machine-settings';
import '../agents/agents.css';
import '../../pages/account.css';
import '../../sharing/sharing.css';
import './machines.css';
import { Waiting } from '../../loading/loading';

const MachinePage = onDemandView(
  () => import('./machine-page').then((m) => m.MachinePage),
  () => alone(<Waiting kind="rows" label={MACHINES_STR.loading} room={320} />),
);
const ReplacedLinks = onDemandView(() => import('./replaced-links').then((m) => m.ReplacedLinks));

function useNav(): ReturnType<Section['useNav']> {
  return { count: useDirectory()?.machines.length };
}

const NONE_FOLDED: ReadonlySet<string> = new Set();

/** A machine's page that isn't columns takes one panel. */
const alone = (node: ReactNode) => (
  <DashPanel surface="col-0" className="dash__panel--fill">
    {node}
  </DashPanel>
);

const useView: Section['useView'] = (place) => {
  const store = useNetworkStore();
  const { go } = useNavigation();
  const { newAgent } = useDialogs();
  const phone = useWindowSize() === 'phone';
  const directory = useDirectory();
  const status = useSyncExternalStore(store.subscribe, store.status);
  const [query, setQuery] = useState(NO_MACHINE_QUERY);
  const [view, setView] = useMachineView('all');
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
  const facts = useMachineFacts(id === undefined);
  const rows = useMemo(
    () => (directory ? machineRows(directory, facts, Date.now()) : []),
    [directory, facts],
  );
  const { sort, group, hidden } = view;
  const groups = useMachineGroups(rows, sort, group, query);
  const hideable = COLUMNS.filter((column) => column !== 'name');
  const columns = hideable.filter((column) => !hidden.includes(column) && column !== group);
  const [folds, setFolds] = useState<Readonly<Record<string, ReadonlySet<string>>>>({});
  const folded = folds[group] ?? NONE_FOLDED;
  const fold = (of: string) => {
    const next = new Set(folded);
    if (!next.delete(of)) next.add(of);
    setFolds((all) => ({ ...all, [group]: next }));
  };
  const running = useMemo(
    () =>
      directory && id !== undefined ? (runningAgents(directory, Date.now()).get(id) ?? []) : [],
    [directory, id],
  );

  const goTo = (to: string) => go({ view: 'dashboard', section: 'machines', machine: to });
  const add =
    store.origin === null
      ? undefined
      : { label: MACHINES_STR.add.title, run: () => setAdding(true) };

  const list = (): ReactNode => {
    if (machines.length === 0)
      return add ? (
        <div className="machines__first">
          <button type="button" className="btn btn--primary" onClick={add.run}>
            {MACHINES_STR.first}
          </button>
        </div>
      ) : (
        <EmptyState variant="pane" title={MACHINES_STR.none} />
      );
    if (groups.length === 0)
      return (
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
        />
      );
    return (
      <div className="machines">
        <MachineTable
          groups={groups}
          sort={sort}
          columns={columns}
          onSort={(next) => setView({ ...view, sort: next })}
          folded={folded}
          onFold={fold}
          onOpen={goTo}
          actions={actions}
          requests={requests}
          actionsAlwaysShown={phone}
        />
      </div>
    );
  };
  const content = (): ReactNode => {
    if (!directory)
      return status === 'offline'
        ? null
        : (id === undefined ? (node: ReactNode) => node : alone)(
            <Waiting kind="rows" label={MACHINES_STR.loading} room={320} />,
          );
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
  const grouping = {
    value: group,
    options: GROUPINGS.map((value) => ({ value, label: MACHINES_STR.groups[value] })),
    pick: (next: string) => setView({ ...view, group: next as GroupId }),
  };
  const listHeader = (): Partial<SectionHeader> => ({
    search: { text: query.text, change: (text: string) => setQuery({ ...query, text }) },
    filter: machineFilter(rows, query, setQuery),
    add,
    // A phone's header has no table tools, so it sorts and groups from its view menu.
    ...(phone
      ? {
          sort: {
            value: sort.column,
            options: COLUMNS.map((value) => ({ value, label: MACHINES_STR.columns[value] })),
            pick: (column: string) =>
              setView({ ...view, sort: { column: column as ColumnId, reversed: false } }),
          },
          group: grouping,
        }
      : {
          table: {
            sort: sortChoice<ColumnId>(['name', ...columns], MACHINES_STR.columns, sort, (next) =>
              setView({ ...view, sort: next }),
            ),
            group: grouping,
            columns: columnChoices(
              TABLE_STR.columns,
              hideable,
              MACHINES_STR.columns,
              hidden,
              (next) => setView({ ...view, hidden: next }),
            ),
            more: DASHBOARD_STR.pages.machines,
          },
        }),
  });
  const header: SectionHeader = {
    title: machine?.name ?? DASHBOARD_STR.pages.machines,
    ...(id === undefined ? directory && listHeader() : pageHeader()),
  };
  return {
    header,
    split: id !== undefined,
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
  label: DASHBOARD_STR.pages.machines,
  useNav,
  useView,
};
