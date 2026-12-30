import type { PersonEntry } from '@conduit/protocol/network/directory';
import type { AgentTreeRow } from '@conduit/workspace/agent-tree';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { SessionIconKind } from '@conduit/workspace/session-icon';
import { formatStateAge } from '@conduit/workspace/sidebar-state';
import type { AgentStatusText, Session } from '@conduit/workspace/types';
import { EyeOff as IconEyeOff, CornerDownRight as IconMove, RotateCw, VolumeX } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { LiveMark } from '../agent-marks/live-mark';
import { markState } from '../agent-marks/mark-state';
import { PersonMark } from '../components/person-mark';
import { useLongPress } from '../dashboard/agents/use-long-press';
import { IconChevron, IconClose, IconPin } from '../icons';
import { MachineMark } from '../machines/machine-mark';
import { liftGhost } from '../motion/drag-ghost';
import { agentRow, useTraveller } from '../motion/travellers';
import { RefusalChip, type RefusalChipData } from '../requests/refusal-chip';
import { type RemoteSession, sessionRestrictions } from './session-access';
import { SIDEBAR_STR } from './sidebar-strings';
import { canRelaunch } from './stale-sessions';
import { useRowWash } from './use-row-wash';

interface AgentRowDragProps {
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  dropCue: boolean;
  /** False for a row that others can be dropped on but that stays where it is. */
  movable?: boolean;
}

export type AgentRowModel = Pick<
  AgentTreeRow,
  | 'depth'
  | 'state'
  | 'effectiveState'
  | 'stateSince'
  | 'childIds'
  | 'descendantCount'
  | 'childState'
  | 'folded'
>;

/**
 * One agent row of the tree (spec §6). It is the treeitem itself; the select button and the
 * action buttons are siblings inside it, never nested, and none of them takes a tab stop — the
 * tree's roving focus lands on the row and the menu reaches every action.
 */
export function AgentRow({
  session,
  row,
  icon,
  label,
  tooltip,
  parentNote,
  move,
  statusText,
  now,
  selected,
  multiSelected = false,
  selectionExplicit = false,
  tabbable,
  pinned,
  muted,
  editing,
  onEditStart,
  onEditEnd,
  onRename,
  onSelect,
  onPin,
  onClose,
  remote,
  remoteOffline = false,
  machine,
  person,
  onRelaunch,
  onFold,
  onContextMenu,
  onFocus,
  drag,
  refusal,
  onRefusal,
  waiting,
}: {
  session: Pick<Session, 'id' | 'name' | 'status' | 'homeMissing'>;
  row: AgentRowModel;
  icon: SessionIconKind;
  label: string;
  tooltip: string;
  parentNote?: string;
  /** A change of parent that waits, or that didn't happen. */
  move?: string;
  statusText?: AgentStatusText;
  now: number;
  selected: boolean;
  /** Part of the Ctrl/Shift multi-selection (CON-167); independent of the active row. */
  multiSelected?: boolean;
  selectionExplicit?: boolean;
  tabbable: boolean;
  pinned?: boolean;
  muted?: boolean;
  editing?: boolean;
  onEditStart?: () => void;
  onEditEnd?: () => void;
  onRename?: (name: string) => void;
  onSelect: (e: React.MouseEvent) => void;
  onPin?: () => void;
  onClose?: () => void;
  remote?: RemoteSession;
  /** Its machine cannot be reached. */
  remoteOffline?: boolean;
  /** Absent for an agent of this computer. */
  machine?: { name: string; form?: 'full' | 'lite' };
  /** Set only when the agent belongs to somebody else. */
  person?: Pick<PersonEntry, 'id' | 'name'>;
  onRelaunch?: () => void;
  onFold: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onFocus?: () => void;
  drag?: AgentRowDragProps;
  refusal?: RefusalChipData;
  onRefusal?: (latest: RefusalChipData['latest']) => void;
  /** Something about it waits for its owner's word. */
  waiting?: { label: string; onAsk(): void };
}) {
  const statusId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const press = useLongPress();
  const openMenuAt = ({ x, y }: { x: number; y: number }) =>
    rowRef.current?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
    );
  useTraveller(rowRef, agentRow(session.id));
  useRowWash(rowRef, row.state);
  const machineName = machine?.name ?? remote?.machine;
  const description = [
    person?.name,
    machineName,
    statusText && SIDEBAR_STR.agentSays(statusText),
    parentNote,
    move,
  ]
    .filter(Boolean)
    .join(' · ');
  const { start, control } = sessionRestrictions(remote);
  const endRename = (draft: string | null) => {
    const next = draft?.trim();
    if (next && next !== session.name) onRename?.(next);
    onEditEnd?.();
  };

  const glyph = (
    <span className="session__mark" data-state={row.state}>
      {/* The row's name says the state, so the mark stays silent. */}
      <LiveMark icon={icon} state={markState(row.state, remoteOffline)} size={18} label="" />
    </span>
  );

  const hasKids = row.childIds.length > 0;
  const child = row.depth > 0;
  const attention = row.effectiveState === 'blocked';
  const relaunchable = session.status !== 'running' && canRelaunch(session);
  const cls = [
    'session',
    drag?.dropCue && 'agent-tree-drop--active',
    child ? 'session--child' : 'session--root',
    selected && 'session--active',
    multiSelected && !selected && 'session--picked',
    // Kept on a selected row too: the wash is the only thing at rest that says it needs the person.
    attention && 'session--attention',
    row.state === 'stopped' && 'session--stopped',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div
      ref={rowRef}
      className={cls}
      role="treeitem"
      data-sessionid={session.id}
      // Level 1 is the status group header: the tree is one flat list (see Sidebar).
      aria-level={row.depth + 2}
      aria-current={selected || undefined}
      aria-selected={selectionExplicit ? multiSelected : selected || multiSelected}
      aria-expanded={hasKids ? !row.folded : undefined}
      aria-label={label}
      aria-describedby={description ? statusId : undefined}
      title={description ? `${tooltip}\n${description}` : tooltip}
      tabIndex={tabbable ? 0 : -1}
      style={{ '--agent-depth': row.depth } as React.CSSProperties}
      onFocus={(e) => {
        if (e.target === e.currentTarget) onFocus?.();
      }}
      // The row's gaps and marks select it too: the actions a hover draws narrow the button
      // under the pointer, which would otherwise leave dead space in the middle of the row.
      onClick={(e) => {
        if (!editing && !(e.target as Element).closest('button, input')) onSelect(e);
      }}
      onContextMenu={(e) => {
        press.stop();
        onContextMenu?.(e);
      }}
      onPointerDown={(e) => press.start(e, openMenuAt)}
      onPointerMove={press.move}
      onPointerUp={press.stop}
      onPointerCancel={press.stop}
      onTouchEnd={press.lift}
      draggable={!!drag && drag.movable !== false && !editing}
      onDragStart={
        drag &&
        ((e) => {
          drag.onDragStart(e);
          liftGhost(e, e.currentTarget);
        })
      }
      onDragEnd={drag?.onDragEnd}
      onDragOver={drag?.onDragOver}
      onDragLeave={drag?.onDragLeave}
      onDrop={drag?.onDrop}
    >
      {editing ? (
        <span className="session__select">
          {glyph}
          <RenameInput
            name={session.name}
            label={SIDEBAR_STR.menu.rename}
            className="session__edit"
            onEnd={endRename}
          />
        </span>
      ) : (
        <button
          type="button"
          className="session__select"
          data-agent-action="select"
          aria-label={SIDEBAR_STR.goTo(session.name)}
          tabIndex={-1}
          onClick={onSelect}
        >
          {glyph}
          <span className="session__label">
            <span
              className="session__name"
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (!control) onEditStart?.();
              }}
            >
              {session.name}
            </span>
            {muted && <VolumeX size={12} aria-label="Muted" />}
          </span>
        </button>
      )}
      {description && (
        <span id={statusId} hidden>
          {description}
        </span>
      )}
      {!editing && (
        <RefusalChip data={refusal} sessionName={session.name} compact onClick={onRefusal} />
      )}
      {!editing && waiting && (
        <button
          type="button"
          className="session__waiting"
          data-agent-action="ask"
          aria-label={waiting.label}
          title={waiting.label}
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            waiting.onAsk();
          }}
        >
          <IconEyeOff size={12} aria-hidden />
        </button>
      )}
      {hasKids && (
        <button
          type="button"
          className="session__fold"
          data-agent-action="fold"
          aria-expanded={!row.folded}
          aria-label={row.folded ? SIDEBAR_STR.showKids : SIDEBAR_STR.hideKids}
          title={row.folded ? SIDEBAR_STR.hiddenKids(row.descendantCount) : SIDEBAR_STR.hideKids}
          tabIndex={-1}
          onClick={onFold}
        >
          {row.folded && (
            <span className={`session__kids session__kids--${row.childState ?? 'idle'}`}>
              {row.descendantCount}
            </span>
          )}
          <IconChevron
            size={9}
            className={`session__chev${row.folded ? '' : ' session__chev--open'}`}
          />
        </button>
      )}
      {!editing && move && (
        <span className="session__moving" title={move} aria-hidden>
          <IconMove size={12} />
        </span>
      )}
      {!editing && person && (
        <span className="session__person" title={person.name}>
          <PersonMark person={person} decorative />
        </span>
      )}
      {!editing && (
        <span
          className="session__machine"
          title={machineName ?? SIDEBAR_STR.viewMenu.thisComputer}
          aria-hidden
        >
          <MachineMark machine={split(session.id).machine} form={machine?.form} size={14} />
        </span>
      )}
      {!editing && (
        <span className="session__trail">
          <span className="session__age" aria-hidden>
            {formatStateAge(row.stateSince, now)}
          </span>
          <span className="session__acts">
            {relaunchable && onRelaunch && (
              <button
                type="button"
                className="session__relaunch"
                data-agent-action="relaunch"
                aria-label={SIDEBAR_STR.relaunch(session.name)}
                disabled={!!start}
                title={start ?? SIDEBAR_STR.relaunch(session.name)}
                tabIndex={-1}
                onClick={onRelaunch}
              >
                <RotateCw size={12} aria-hidden />
              </button>
            )}
            {onPin && (
              <button
                type="button"
                className={`session__pin${pinned ? ' session__pin--on' : ''}`}
                data-agent-action="pin"
                aria-label={pinned ? SIDEBAR_STR.unpin : SIDEBAR_STR.pin}
                title={pinned ? SIDEBAR_STR.unpin : SIDEBAR_STR.pin}
                tabIndex={-1}
                onClick={onPin}
              >
                <IconPin size={12} />
              </button>
            )}
            {onClose && (
              <button
                type="button"
                className="session__kill"
                data-agent-action="close"
                aria-label={SIDEBAR_STR.close(session.name)}
                disabled={!!control}
                title={control ?? SIDEBAR_STR.close(session.name)}
                tabIndex={-1}
                onClick={onClose}
              >
                <IconClose size={12} />
              </button>
            )}
          </span>
        </span>
      )}
    </div>
  );
}

const PREVIEW_ROW: AgentRowModel = {
  depth: 0,
  state: 'working',
  effectiveState: 'working',
  stateSince: 0,
  childIds: [],
  descendantCount: 0,
  childState: null,
  folded: false,
};

/** The Settings preview: a real AgentRow over a fixed sample session (spec §6). */
export function AgentRowPreview() {
  const [sample] = useState(() => {
    const now = Date.now();
    const session: Session = {
      id: 'preview',
      name: 'Portfolio Redesign',
      agentId: 'preview',
      home: '/demo/projects/nextjs-portfolio',
      roots: [],
      status: 'running',
      busy: true,
      createdAt: now - 4 * 60_000,
      lastActiveAt: now - 2 * 60_000,
    };
    return { session, now, row: { ...PREVIEW_ROW, stateSince: now - 2 * 60_000 } };
  });
  const noop = () => {};
  return (
    <div className="cardcfg__card" inert>
      <AgentRow
        session={sample.session}
        row={sample.row}
        icon="claude"
        label={SIDEBAR_STR.rowLabel({
          name: sample.session.name,
          state: 'working',
          descendantNeedsYou: false,
        })}
        tooltip=""
        now={sample.now}
        selected
        tabbable={false}
        pinned={false}
        editing={false}
        onEditStart={noop}
        onEditEnd={noop}
        onRename={noop}
        onSelect={noop}
        onPin={noop}
        onClose={noop}
        onRelaunch={noop}
        onFold={noop}
      />
    </div>
  );
}

/** Rename in place: a Space, a new Space's name, or an agent row (spec §3, §6). */
export function RenameInput({
  name,
  label,
  className = 'proj__rename',
  onEnd,
}: {
  name: string;
  label?: string;
  className?: string;
  onEnd: (draft: string | null) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // Enter unmounts the input, and a blur may follow; the first end wins.
  const ended = useRef(false);
  const end = (draft: string | null) => {
    if (ended.current) return;
    ended.current = true;
    onEnd(draft);
  };
  useEffect(() => {
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      className={className}
      aria-label={label ?? SIDEBAR_STR.renameSpaceLabel(name)}
      defaultValue={name}
      autoFocus
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => end(e.currentTarget.value)}
      onKeyDown={(e) => {
        // The tree's own keys must not see typing.
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          end(e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          end(null);
        }
      }}
    />
  );
}
