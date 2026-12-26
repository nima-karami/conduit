import type { SpaceRowModel } from '@conduit/workspace/agent-tree';
import type { AgentGroupKey } from '@conduit/workspace/sidebar-state';
import { CircleAlert } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { Popover } from '../components/popover';
import { IconChevron, IconChevronDown, IconLink } from '../icons';
import type { Rect } from '../workbench/menu-position';
import { RenameInput } from './session-card';
import { SIDEBAR_STR } from './sidebar-strings';

export interface SpaceDropHandlers {
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
}

export type MenuAt = { x: number; y: number } | { anchor: Rect; keyboard: true };

const isMenuKey = (e: React.KeyboardEvent) =>
  e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);

/**
 * One row of the Spaces list (spec §3): a filter button, never a container of other buttons.
 * The count, a member that needs the person and notices are all part of its accessible name.
 */
export function SpaceRow({
  row,
  name,
  heldBy,
  selected,
  renaming,
  dropCue,
  drop,
  onPick,
  onMenu,
  onRenameEnd,
  onStartRename,
}: {
  row: SpaceRowModel;
  /** The display name: All / No space come from the strings module, a Space's is verbatim. */
  name: string;
  heldBy?: string;
  selected: boolean;
  renaming: boolean;
  dropCue: boolean;
  drop: SpaceDropHandlers | undefined;
  onPick: () => void;
  onMenu: (at: MenuAt, returnFocus: HTMLElement | null) => void;
  onRenameEnd: (draft: string | null) => void;
  onStartRename: () => void;
}) {
  const tip = heldBy
    ? SIDEBAR_STR.heldSpaceTip(heldBy)
    : row.machines.length > 0
      ? SIDEBAR_STR.remoteSpaceTip(row.machines)
      : undefined;
  const iconRef = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const showTip = () => {
    if (iconRef.current) setAnchor(iconRef.current.getBoundingClientRect());
  };
  const hideTip = useCallback(() => setAnchor(null), []);
  const attention = row.state === 'blocked';
  const label = [
    name,
    SIDEBAR_STR.agentCount(row.count),
    attention ? SIDEBAR_STR.spaceNeedsYou : '',
    tip ?? '',
  ]
    .filter(Boolean)
    .join(', ');
  const cls = ['space', selected && 'space--on', dropCue && 'space--drop']
    .filter(Boolean)
    .join(' ');
  // Keyboard-opened menus anchor to the row, not to a pointer that isn't there.
  const keyMenu = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!isMenuKey(e)) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    onMenu(
      { anchor: { left: r.left, right: r.right, top: r.top, bottom: r.bottom }, keyboard: true },
      e.currentTarget,
    );
  };
  if (renaming)
    return (
      <div className={cls}>
        <RenameInput name={name} onEnd={onRenameEnd} />
      </div>
    );
  return (
    <button
      type="button"
      className={cls}
      data-space-id={row.key}
      aria-pressed={selected}
      aria-label={label}
      title={tip ? undefined : name}
      onFocus={(event) => {
        if (event.currentTarget.matches(':focus-visible')) showTip();
      }}
      onBlur={hideTip}
      onMouseEnter={showTip}
      onMouseLeave={hideTip}
      onClick={onPick}
      onKeyDown={keyMenu}
      onDoubleClick={row.projectId !== null ? onStartRename : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu({ x: e.clientX, y: e.clientY }, null);
      }}
      onDragOver={drop?.onDragOver}
      onDragLeave={drop?.onDragLeave}
      onDrop={drop?.onDrop}
    >
      <span className="space__label">
        <span className="space__name">{name}</span>
        {tip && (
          <span
            ref={iconRef}
            className={`space__notice${heldBy ? '' : ' space__notice--link'}`}
            aria-hidden
          >
            {heldBy ? <CircleAlert size={12} /> : <IconLink size={12} />}
          </span>
        )}
      </span>
      {anchor && tip && (
        <Popover
          anchor={anchor}
          role="tooltip"
          aria-hidden
          className="remote-machine-tooltip"
          onClose={hideTip}
        >
          {tip}
        </Popover>
      )}
      <span className={`space__count${attention ? ' space__count--attn' : ''}`} aria-hidden>
        {row.count}
      </span>
    </button>
  );
}

/**
 * A status group's header (spec §4): the .proj__label band, a level-1 treeitem of the one flat
 * tree, so moving a row between groups never remounts it. The count is of roots, never
 * descendants.
 */
export function AgentGroupHeader({
  group,
  spaceName,
  machine,
  roots,
  folded,
  tabbable,
  onToggle,
  onFocus,
}: {
  group: AgentGroupKey;
  /** The Space a By space group is for; see SIDEBAR_STR.group. */
  spaceName?: string;
  machine?: { name: string; offline: boolean };
  roots: number;
  folded: boolean;
  tabbable: boolean;
  onToggle: () => void;
  onFocus: () => void;
}) {
  return (
    <button
      type="button"
      className={`proj__label${group === 'blocked' ? ' proj__label--attn' : ''}`}
      role="treeitem"
      aria-level={1}
      data-agent-group={group}
      aria-expanded={!folded}
      aria-label={SIDEBAR_STR.groupLabel(group, roots, { spaceName, machine })}
      tabIndex={tabbable ? 0 : -1}
      onClick={onToggle}
      onFocus={onFocus}
    >
      <span className="proj__chevron" aria-hidden>
        {folded ? <IconChevron size={9} /> : <IconChevronDown size={9} />}
      </span>
      <span className="proj__name">{SIDEBAR_STR.group(group, { spaceName, machine })}</span>
      <span className="proj__count">{roots}</span>
    </button>
  );
}
