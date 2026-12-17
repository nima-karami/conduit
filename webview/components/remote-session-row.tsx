import { useCallback, useRef, useState } from 'react';
import { agentIconKindFromText } from '../../src/agent-icon';
import type { AgentTreeRow } from '../../src/agent-tree';
import type { Rect } from '../../src/menu-position';
import type { ResolvedSessionIcon } from '../../src/session-icon';
import { agentRowStatusText, formatStateAge } from '../../src/sidebar-state';
import type { Project } from '../../src/types';
import { IconChevron, IconLink, SessionGlyph } from '../icons';
import { MACHINES_STR } from '../machines-strings';
import { type RemoteSessionRow as Row, remoteNode } from '../remote-sessions';
import { SIDEBAR_STR } from '../sidebar-strings';
import { Popover } from './popover';
import { AgentMark, RenameInput, type RowGuides } from './session-card';

export function remoteSessionIcon(session: Row['session']): ResolvedSessionIcon {
  if (session.icon?.override) return { type: 'lucide', name: session.icon.override };
  return {
    type: 'kind',
    kind: session.icon?.kind ?? agentIconKindFromText(session.agent) ?? 'terminal',
  };
}

export function RemoteSessionRow({
  row,
  spaces,
  tree,
  now,
  level,
  guides,
  lastChild,
  selected,
  tabbable,
  onSelect,
  onToggleFold,
  onTooltipEscape,
  editing,
  onRenameEnd,
  drag,
  onContextMenu,
  onFocus,
}: {
  row: Row;
  spaces: readonly Project[];
  tree: AgentTreeRow;
  now: number;
  level: number;
  guides: RowGuides;
  lastChild: boolean;
  selected: boolean;
  tabbable: boolean;
  onSelect: () => void;
  onToggleFold: () => void;
  onTooltipEscape: () => void;
  editing?: boolean;
  onRenameEnd: (draft: string | null) => void;
  drag?: { onDragStart: React.DragEventHandler; onDragEnd: React.DragEventHandler };
  onContextMenu: (event: React.MouseEvent) => void;
  onFocus?: () => void;
}) {
  const { session } = row;
  const { depth, state, folded, effectiveState, childState } = tree;
  const descendantNeedsYou = state !== 'blocked' && childState === 'blocked';
  const label = session.label || session.sessionId;
  const node = remoteNode(row, spaces);
  const age = formatStateAge(tree.stateSince, now, true);
  const offline = node.remote?.offline ?? false;
  const status = offline ? MACHINES_STR.offline : agentRowStatusText(node, state, false)?.text;
  const tooltip = offline
    ? MACHINES_STR.onMachineOffline(row.machineName)
    : MACHINES_STR.onMachine(row.machineName);
  const iconRef = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const showTip = () => {
    if (iconRef.current) setAnchor(iconRef.current.getBoundingClientRect());
  };
  const hideTip = useCallback(() => setAnchor(null), []);
  const cls = [
    'remote-session',
    depth > 0 && 'remote-session--child',
    selected && 'remote-session--active',
    offline && 'remote-session--offline',
    effectiveState === 'blocked' && !selected && !offline && 'remote-session--attention',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div
      className={cls}
      role="treeitem"
      data-remote-id={row.id}
      aria-level={level}
      aria-selected={selected}
      aria-expanded={tree.childIds.length > 0 ? !folded : undefined}
      aria-label={MACHINES_STR.remoteRowLabel({
        label,
        state: SIDEBAR_STR.state(state),
        machine: row.machineName,
        offline,
        descendantNeedsYou,
      })}
      tabIndex={tabbable ? 0 : -1}
      draggable={drag !== undefined && !editing}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
      style={{ '--agent-depth': depth } as React.CSSProperties}
      onFocus={(e) => {
        if (e.target !== e.currentTarget) return;
        onFocus?.();
        if (e.currentTarget.matches(':focus-visible')) showTip();
      }}
      onBlur={hideTip}
      onContextMenu={(e) => {
        hideTip();
        onContextMenu(e);
      }}
    >
      {guides.map((on, i) =>
        on ? (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: one guide per ancestor level, fixed by depth
            key={i}
            className="session__guide"
            style={{ '--guide-level': i } as React.CSSProperties}
            aria-hidden
          />
        ) : null,
      )}
      {depth > 0 && (
        <span
          className={`session__elbow${lastChild ? '' : ' session__elbow--through'}`}
          aria-hidden
        />
      )}
      {editing ? (
        <RenameInput
          name={label}
          label={`Rename ${label}`}
          className="proj__rename remote-session__rename"
          onEnd={onRenameEnd}
        />
      ) : (
        <button
          type="button"
          className="session__select"
          data-agent-action="select"
          aria-label={label}
          tabIndex={-1}
          onClick={onSelect}
        >
          <SessionGlyph icon={remoteSessionIcon(session)} size={depth > 0 ? 13 : 15} />
          <span className="session__label">
            <span className="session__name">{label}</span>
            {status && (
              <span className="session__status-text" aria-hidden>
                {' · '}
                <bdi>{status}</bdi>
              </span>
            )}
          </span>
        </button>
      )}
      {tree.childIds.length > 0 && (
        <button
          type="button"
          className="session__fold"
          data-agent-action="fold"
          aria-label={folded ? SIDEBAR_STR.showKids : SIDEBAR_STR.hideKids}
          tabIndex={-1}
          onClick={onToggleFold}
        >
          {folded && (
            <span className={`session__kids session__kids--${childState ?? 'idle'}`}>
              {tree.descendantCount}
            </span>
          )}
          <IconChevron
            size={9}
            className={`session__chev${folded ? '' : ' session__chev--open'}`}
          />
        </button>
      )}
      <span
        ref={iconRef}
        className="remote-machine-icon"
        aria-hidden
        data-tooltip={tooltip}
        onMouseEnter={showTip}
        onMouseLeave={hideTip}
      >
        <IconLink size={12} />
      </span>
      {anchor && (
        <Popover
          anchor={anchor}
          role="tooltip"
          aria-hidden
          className="remote-machine-tooltip"
          onClose={hideTip}
          onEscape={() => {
            hideTip();
            onTooltipEscape();
          }}
        >
          {tooltip}
        </Popover>
      )}
      {age && (
        <span className="session__age" aria-hidden>
          {age}
        </span>
      )}
      <AgentMark state={offline ? 'idle' : state} className="session__mark" />
    </div>
  );
}
