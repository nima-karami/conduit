import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { Pencil, TriangleAlert, WifiOff } from 'lucide-react';
import { type MouseEvent, useRef, useState } from 'react';
import { ProgramMark } from '../../agent-marks/live-mark';
import { ContextMenu, type MenuEntry, type MenuState } from '../../components/context-menu';
import { PersonMark } from '../../components/person-mark';
import { pressedAfresh } from '../../components/pressed-afresh';
import { IconMore } from '../../icons';
import { IconWorking } from '../../loading/loading';
import { LoadBar, memoryPercent, memoryText } from '../../machines/load-bar';
import { useMachineFacts, useSetMachineIcon } from '../../machines/machine-facts';
import { MachineMark } from '../../machines/machine-mark';
import { cliName } from '../../new-session/new-session-strings';
import { pushToast } from '../../overlays/toast-store';
import { AskForAccessIn } from '../../sharing/ask-access';
import type { useAccessRequests } from '../../sharing/cloud-values';
import { DASHBOARD_STR } from '../../shell/dashboard-strings';
import { useDialogs, useNetworkStore } from '../../shell/seams';
import { type Rect, triggerMenu } from '../../workbench/menu-position';
import type { Column } from '../table/columns';
import { DataTable, type TableGroup } from '../table/data-table';
import type { TableSort } from '../table/table-view';
import { MachineIconPicker } from './machine-icon-picker';
import { isOpen, type OpenMachine } from './machine-list';
import { ageText, type ColumnId, type MachineRow, MOST_FIRST } from './machine-table-model';
import { MACHINES_STR } from './machines-strings';
import type { useMachineActions } from './use-machine-actions';

const column = (id: ColumnId, width: number): Column<ColumnId> => ({
  id,
  label: MACHINES_STR.columns[id],
  width,
  ...(MOST_FIRST.has(id) && { descendingFirst: true }),
});
const NAME = column('name', 160);
const WIDTHS: Record<Exclude<ColumnId, 'name'>, number> = {
  programs: 118,
  processor: 150,
  memory: 190,
  agents: 90,
  person: 84,
  added: 90,
  system: 100,
  version: 90,
};
/** The first to go when the table is too narrow for all of them. */
const GOES: readonly ColumnId[] = [
  'version',
  'system',
  'added',
  'person',
  'programs',
  'agents',
  'memory',
  'processor',
];
const NAME_CHARS = 80;
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** What a press inside a row does must not also open the machine. */
const only = (run: (target: HTMLElement) => void) => (e: MouseEvent<HTMLElement>) => {
  e.stopPropagation();
  run(e.currentTarget);
};

function Cell({ column, row }: { column: ColumnId; row: MachineRow }) {
  const open = isOpen(row.machine) ? row.machine : null;
  if (column === 'programs')
    return row.programs.map(({ cli, state }) => {
      const signedOut = state !== 'ready';
      const name = cliName(cli);
      const label = signedOut ? MACHINES_STR.programNotSignedIn(name) : name;
      return (
        <span
          key={cli}
          className="machine-row__program"
          data-signed-out={signedOut || undefined}
          role="img"
          title={label}
          aria-label={label}
        >
          <ProgramMark
            icon={{ type: 'kind', kind: agentIconKindFromText(cli) ?? 'terminal' }}
            size={20}
          />
        </span>
      );
    });
  if (column === 'processor') {
    if (open && !open.online) return <span>{MACHINES_STR.offline}</span>;
    const { load } = row;
    return load && <LoadBar percent={load.processor} value={`${load.processor}%`} />;
  }
  if (column === 'memory')
    return row.load && <LoadBar percent={memoryPercent(row.load)} value={memoryText(row.load)} />;
  if (column === 'agents') return row.agents > 0 && <span>{row.agents.toLocaleString()}</span>;
  if (column === 'person') return row.owner && <PersonMark person={row.owner} />;
  if (column === 'added')
    return (
      row.added !== null && (
        <span title={fullDate.format(row.added)}>{ageText(row.added, Date.now())}</span>
      )
    );
  if (column === 'system') return open && <span>{MACHINES_STR.systems[open.system]}</span>;
  return open && <span title={open.version}>{open.version}</span>;
}

function RenameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    const next = value?.trim();
    onDone(next && next !== name ? next : null);
  };
  return (
    <input
      autoFocus
      className="machine-row__rename"
      aria-label={MACHINES_STR.renameOf(name)}
      defaultValue={name}
      maxLength={NAME_CHARS}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') finish(null);
      }}
    />
  );
}

/** A row's menu: hung from its "…", or at the pointer or row where it was asked for without one. */
interface OpenMenu {
  readonly id: string;
  readonly place: Omit<MenuState, 'items'>;
  readonly opening: object;
  readonly fromButton: boolean;
}

/** Every machine as one table. */
export function MachineTable({
  groups,
  sort,
  columns,
  onSort,
  folded,
  onFold,
  onOpen,
  actions,
  requests,
  actionsAlwaysShown = false,
}: {
  groups: readonly TableGroup<MachineRow>[];
  sort: TableSort<ColumnId>;
  /** Without the machine itself, which always shows. */
  columns: readonly ColumnId[];
  onSort: (sort: TableSort<ColumnId>) => void;
  folded: ReadonlySet<string>;
  onFold: (id: string) => void;
  onOpen: (machine: string) => void;
  actions: ReturnType<typeof useMachineActions>;
  requests: ReturnType<typeof useAccessRequests>;
  /** A finger has no hover to find a row's "…" with. */
  actionsAlwaysShown?: boolean;
}) {
  const { thisMachine } = useNetworkStore();
  const { newAgent, share } = useDialogs();
  const facts = useMachineFacts(false);
  const setIcon = useSetMachineIcon();
  const table = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const moreButton = useRef<HTMLElement | null>(null);
  const [picking, setPicking] = useState<{ id: string; anchor: Rect } | null>(null);
  const iconButton = useRef<HTMLElement | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** Names on their way to their machine, shown until the directory has something else. */
  const [sent, setSent] = useState<ReadonlyMap<string, { from: string; to: string }>>(new Map());

  const rows = groups.flatMap((group) => group.rows);
  const rowOf = (id: string | undefined) => rows.find((row) => row.key === id);
  const nameOf = ({ machine }: MachineRow) => {
    const name = sent.get(machine.id);
    return name?.from === machine.name ? name.to : machine.name;
  };
  const focus = () =>
    table.current?.querySelector<HTMLElement>('.dtable')?.focus({ preventScroll: true });
  const iconOf = (machine: OpenMachine) =>
    facts.get(machine.id)?.icon ?? (machine.form === 'lite' ? 'server' : 'monitor');

  const pick = (id: string) => {
    const icon = [...(table.current?.querySelectorAll<HTMLElement>('[data-icon-of]') ?? [])].find(
      (button) => button.dataset.iconOf === id,
    );
    if (!icon) return;
    iconButton.current = icon;
    setPicking({ id, anchor: icon.getBoundingClientRect() });
  };

  const rename = async (machine: OpenMachine, to: string) => {
    setSent((all) => new Map(all).set(machine.id, { from: machine.name, to }));
    if (await actions.rename(machine, to)) return;
    setSent((all) => {
      const next = new Map(all);
      next.delete(machine.id);
      return next;
    });
  };

  /** Null where there is nothing to offer, which also leaves the row without "…". */
  const menuOf = ({ machine, mine }: MachineRow): MenuEntry[] | null => {
    if (!isOpen(machine) || (!mine && machine.access !== 'control-start')) return null;
    const offline = !machine.online;
    const whileOn = {
      disabled: offline,
      title: offline ? MACHINES_STR.isOffline(machine.name) : undefined,
    };
    const start: MenuEntry = {
      label: MACHINES_STR.newAgentHere,
      ...whileOn,
      // The dialog knows this computer as the one without an id.
      onClick: () => newAgent(machine.id === thisMachine ? {} : { machine: machine.id }),
    };
    if (!mine) return [start];
    const update = offline ? null : actions.updateOf(machine.id);
    return [
      start,
      { label: MACHINES_STR.rename, ...whileOn, onClick: () => setRenaming(machine.id) },
      { label: MACHINES_STR.changeIcon, onClick: () => pick(machine.id) },
      {
        label: MACHINES_STR.shareShort,
        onClick: () => share({ kind: 'machine', id: machine.id }),
      },
      { label: MACHINES_STR.settings, ...whileOn, onClick: () => actions.openSettings(machine) },
      ...(update
        ? [
            {
              label: update === 'running' ? MACHINES_STR.updating : MACHINES_STR.update,
              disabled: update === 'running',
              onClick: () => void actions.update(machine),
            },
          ]
        : []),
      {
        label: MACHINES_STR.remove.label,
        danger: true,
        separatorBefore: true,
        onClick: () => actions.askRemove(machine),
      },
    ];
  };
  const openMenu = (row: MachineRow, place: OpenMenu['place'], fromButton = false) => {
    if (!menuOf(row)) return;
    if (!fromButton) moreButton.current = null;
    setMenu({ id: row.key, place, opening: {}, fromButton });
  };

  const menuRow = rowOf(menu?.id);
  const items = menuRow && menuOf(menuRow);
  if (menu && !items) setMenu(null);
  const pickRow = rowOf(picking?.id);
  const picked = pickRow && isOpen(pickRow.machine) && pickRow.mine ? pickRow.machine : null;
  if (picking && !picked) setPicking(null);

  return (
    <div ref={table} className="machine-table">
      <DataTable
        label={DASHBOARD_STR.pages.machines}
        first={NAME}
        columns={columns.flatMap((id) => (id === 'name' ? [] : column(id, WIDTHS[id])))}
        goes={GOES}
        sort={sort}
        onSort={onSort}
        groups={groups}
        tree={false}
        folded={folded}
        onFold={onFold}
        onOpen={(row) => onOpen(row.key)}
        onMenu={(row, at) => openMenu(row, { ...at, keyboard: true })}
        drop={{ takes: () => false, drop: () => {} }}
        renderCell={(row, id) => <Cell column={id} row={row} />}
        renderRow={(row, attributes, { cells, setCursor }) => {
          const { machine, mine } = row;
          const open = isOpen(machine) ? machine : null;
          const offline = open?.online === false;
          const name = nameOf(row);
          const offlineReason = offline ? MACHINES_STR.isOffline(name) : undefined;
          const notUpdated = open && !offline ? actions.notUpdated(open) : null;
          const updating = open && !offline && actions.updateOf(open.id) === 'running';
          const hung = menu?.id === row.key && menu.fromButton;
          const mark = (
            <MachineMark machine={machine.id} form={open?.form} locked={!open} size={17} />
          );
          return (
            <div
              {...attributes}
              key={row.key}
              tabIndex={-1}
              className="machine-row"
              data-name={machine.name}
              data-offline={offline || undefined}
              data-menu={menu?.id === row.key || undefined}
              data-actions={actionsAlwaysShown || undefined}
              onMouseDown={(e) => {
                if (!(e.target instanceof HTMLInputElement)) setCursor(row.key);
              }}
              onClick={() => onOpen(row.key)}
              onContextMenu={(e) => {
                e.preventDefault();
                setCursor(row.key);
                openMenu(row, { x: e.clientX, y: e.clientY });
              }}
            >
              <div role="rowheader" className="machine-row__name">
                {open && mine ? (
                  <button
                    type="button"
                    // The list has one tab stop; from the keyboard this is in the menu.
                    tabIndex={-1}
                    className="machine-row__icon"
                    data-icon-of={machine.id}
                    title={MACHINES_STR.changeIcon}
                    aria-label={MACHINES_STR.changeIconOf(name)}
                    aria-haspopup="menu"
                    aria-expanded={picking?.id === machine.id}
                    onMouseDown={(e) => pressedAfresh(e.currentTarget)}
                    onClick={only(() =>
                      picking?.id === machine.id ? setPicking(null) : pick(machine.id),
                    )}
                  >
                    {mark}
                  </button>
                ) : (
                  <span className="machine-row__icon">{mark}</span>
                )}
                {open && renaming === machine.id ? (
                  <RenameField
                    name={name}
                    onDone={(to) => {
                      setRenaming(null);
                      if (to !== null) void rename(open, to);
                      focus();
                    }}
                  />
                ) : (
                  <>
                    <span className="machine-row__title" title={name}>
                      {name}
                    </span>
                    {open && mine && (
                      <button
                        type="button"
                        tabIndex={-1}
                        className="iconbtn machine-row__pen"
                        title={offlineReason ?? MACHINES_STR.rename}
                        aria-label={MACHINES_STR.renameOf(name)}
                        aria-disabled={offline || undefined}
                        onClick={only(() => {
                          if (!offline) setRenaming(machine.id);
                        })}
                      >
                        <Pencil size={14} aria-hidden />
                      </button>
                    )}
                  </>
                )}
                {updating && (
                  <span
                    className="machine-row__note"
                    role="img"
                    title={MACHINES_STR.updating}
                    aria-label={MACHINES_STR.updating}
                  >
                    <IconWorking size={14} />
                  </span>
                )}
                {notUpdated !== null && (
                  <span
                    className="machine-row__note machine-row__note--warn"
                    role="img"
                    title={notUpdated}
                    aria-label={notUpdated}
                  >
                    <TriangleAlert size={14} aria-hidden />
                  </span>
                )}
                {/* The Processor cell says it in words; without that column the row still must. */}
                {offline && !columns.includes('processor') && (
                  <span
                    className="machine-row__note"
                    role="img"
                    title={offlineReason}
                    aria-label={offlineReason}
                  >
                    <WifiOff size={14} aria-hidden />
                  </span>
                )}
              </div>
              {cells}
              <span role="gridcell" className="machine-row__end">
                {!open ? (
                  <span onClick={only(() => {})} onKeyDown={(e) => e.stopPropagation()}>
                    <AskForAccessIn
                      on={{ kind: 'machine', id: machine.id }}
                      label={MACHINES_STR.ask}
                      requests={requests}
                    />
                  </span>
                ) : (
                  menuOf(row) && (
                    <button
                      type="button"
                      tabIndex={-1}
                      className="iconbtn machine-row__more"
                      title={MACHINES_STR.moreFor(name)}
                      aria-label={MACHINES_STR.moreFor(name)}
                      aria-haspopup="menu"
                      aria-expanded={hung}
                      onMouseDown={(e) => pressedAfresh(e.currentTarget)}
                      onClick={only((button) => {
                        if (hung) return setMenu(null);
                        moreButton.current = button;
                        openMenu(row, triggerMenu(button.getBoundingClientRect()), true);
                      })}
                    >
                      <IconMore size={16} />
                    </button>
                  )
                )}
              </span>
            </div>
          );
        }}
      />
      {menu && items && (
        <ContextMenu
          menu={{ ...menu.place, items, opening: menu.opening }}
          onClose={() => setMenu(null)}
          triggerRef={moreButton}
        />
      )}
      {picking && picked && (
        <MachineIconPicker
          label={MACHINES_STR.changeIconOf(picked.name)}
          chosen={iconOf(picked)}
          anchor={picking.anchor}
          triggerRef={iconButton}
          onClose={() => {
            setPicking(null);
            focus();
          }}
          onPick={(icon) => {
            setPicking(null);
            focus();
            void setIcon(picked.id, icon).then((saved) => {
              if (!saved) pushToast({ message: MACHINES_STR.saveFailed, variant: 'error' });
            });
          }}
        />
      )}
    </div>
  );
}
