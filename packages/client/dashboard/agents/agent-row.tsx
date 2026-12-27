import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { MessageSquare, WifiOff } from 'lucide-react';
import {
  type DragEvent,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useRef,
  useState,
} from 'react';
import { LiveMark } from '../../agent-marks/live-mark';
import { directoryMarkState } from '../../agent-marks/mark-state';
import type { MenuState } from '../../components/context-menu';
import { hangOn } from '../../components/menu-button';
import { IconMore } from '../../icons';
import { liftGhost } from '../../motion/drag-ghost';
import { useNetworkStore } from '../../shell/seams';
import type { AgentRow as Row } from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import { agentId, TravellingRow } from './travelling-row';
import type { useLongPress } from './use-long-press';

export interface AgentListActions {
  open(row: Row): void;
  /** At a point, or on the row's "…", where a second press closes it. */
  menu(row: Row, at: Pick<MenuState, 'x' | 'y' | 'anchor' | 'trigger'>, keyboard: boolean): void;
  /** The row whose "…" has its menu open, by key. */
  menuOn: string | null;
  canMove(row: Row): boolean;
  drag(row: Row | null): void;
  /** Whether the dragged agent can become this one's subagent. */
  canDrop(row: Row): boolean;
  drop(row: Row): void;
  /** The row being renamed, by key. */
  renaming: string | null;
  renamed(row: Row, name: string | null): void;
}

/** What a person can do to the row of an agent, whichever list it stands in. */
export function AgentRow({
  row,
  actions,
  press,
  onCursor,
  menuButton = false,
  children,
  ...rest
}: {
  row: Row;
  actions: AgentListActions;
  press: ReturnType<typeof useLongPress>;
  onCursor: (key: string) => void;
  /** A phone opens the menu with a long press instead. */
  menuButton?: boolean;
  children: ReactNode;
} & HTMLAttributes<HTMLElement>) {
  const { thisMachine } = useNetworkStore();
  const [over, setOver] = useState(false);
  return (
    <TravellingRow
      {...rest}
      agent={agentId(row.session, thisMachine)}
      tabIndex={-1}
      className="agent-row"
      data-offline={row.machine.online === false || undefined}
      data-needs-you={
        directoryMarkState(row.session.state, row.machine.online === false) === 'needs_you' ||
        undefined
      }
      data-drop={over || undefined}
      draggable={actions.canMove(row) && actions.renaming !== row.key}
      onDragStart={(e: DragEvent) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', row.session.title);
        if (e.currentTarget instanceof HTMLElement) liftGhost(e, e.currentTarget);
        actions.drag(row);
      }}
      onDragEnd={() => actions.drag(null)}
      onDragOver={(e: DragEvent) => {
        if (!actions.canDrop(row)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e: DragEvent) => {
        setOver(false);
        if (!actions.canDrop(row)) return;
        e.preventDefault();
        actions.drop(row);
      }}
      onMouseDown={(e: MouseEvent) => {
        // The list holds the focus; the row under the pointer only becomes its cursor.
        if (e.target instanceof HTMLInputElement) return;
        onCursor(row.key);
      }}
      onPointerDown={(e) => press.start(e, (at) => actions.menu(row, at, false))}
      onPointerMove={press.move}
      onPointerUp={press.stop}
      onPointerCancel={press.stop}
      onTouchEnd={press.lift}
      onClick={() => {
        if (!press.took()) actions.open(row);
      }}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        press.stop();
        onCursor(row.key);
        actions.menu(row, { x: e.clientX, y: e.clientY }, false);
      }}
    >
      {children}
      {menuButton &&
        // A grid's row may hold only cells.
        (rest.role === 'row' ? (
          <span role="gridcell" className="agent-row__end">
            <RowMore row={row} actions={actions} />
          </span>
        ) : (
          <RowMore row={row} actions={actions} />
        ))}
    </TravellingRow>
  );
}

function AgentMark({ row, size }: { row: Row; size: number }) {
  const offline = row.machine.online === false;
  return (
    <LiveMark
      icon={{ type: 'kind', kind: agentIconKindFromText(row.session.harness) ?? 'terminal' }}
      state={directoryMarkState(row.session.state, offline)}
      size={size}
      label={offline ? AGENTS_STR.offline(row.machine.name) : AGENTS_STR.states[row.session.state]}
    />
  );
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
      className="agent-row__rename"
      aria-label={AGENTS_STR.renameAgent(name)}
      defaultValue={name}
      maxLength={80}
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

/** The agent's title, or the field that renames it. */
function AgentName({
  row,
  actions,
  onRenamed,
  children,
}: {
  row: Row;
  actions: AgentListActions;
  /** The list takes the focus back. */
  onRenamed: () => void;
  children?: ReactNode;
}) {
  const { title } = row.session;
  if (actions.renaming === row.key)
    return (
      <RenameField
        name={title}
        onDone={(name) => {
          actions.renamed(row, name);
          onRenamed();
        }}
      />
    );
  return (
    <span className="agent-row__name">
      <span className="agent-row__title" title={title}>
        {title}
      </span>
      {children}
    </span>
  );
}

/** Who an agent is: its mark, its name and what the row says beside them. */
export function AgentIdentity({
  row,
  actions,
  onRenamed,
  markSize = 24,
  connected = true,
  person,
  children,
}: {
  row: Row;
  actions: AgentListActions;
  /** The list takes the focus back. */
  onRenamed: () => void;
  markSize?: number;
  connected?: boolean;
  person?: ReactNode;
  /** Under the name, or beside it. */
  children?: ReactNode;
}) {
  return (
    <>
      <AgentMark row={row} size={markSize} />
      <AgentName row={row} actions={actions} onRenamed={onRenamed}>
        {children}
      </AgentName>
      {connected && <Connected count={row.connected} />}
      {person}
      <Offline row={row} />
    </>
  );
}

function Connected({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span
      className="agent-row__connected"
      role="img"
      title={AGENTS_STR.connected(count)}
      aria-label={AGENTS_STR.connected(count)}
    >
      <MessageSquare size={13} aria-hidden />
      {count}
    </span>
  );
}

function Offline({ row }: { row: Row }) {
  if (row.machine.online !== false) return null;
  return (
    <span className="agent-row__offline" title={AGENTS_STR.offline(row.machine.name)} aria-hidden>
      <WifiOff size={13} />
    </span>
  );
}

function RowMore({ row, actions }: { row: Row; actions: AgentListActions }) {
  const label = AGENTS_STR.menu.more(row.session.title);
  return (
    <button
      type="button"
      // The list has one tab stop; from the keyboard this is the menu key.
      tabIndex={-1}
      className="iconbtn agent-row__more"
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={actions.menuOn === row.key}
      onClick={(e) => {
        e.stopPropagation();
        actions.menu(row, hangOn(e.currentTarget), e.detail === 0);
      }}
    >
      <IconMore size={16} />
    </button>
  );
}
