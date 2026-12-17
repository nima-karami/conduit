import { CircleAlert, LayoutGrid } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import type { SpaceRowModel } from '../../src/agent-tree';
import type { Rect } from '../../src/menu-position';
import type { AgentGroupKey } from '../../src/sidebar-state';
import { IconChevron, IconChevronDown, IconLink } from '../icons';
import { SIDEBAR_STR } from '../sidebar-strings';
import { Popover } from './popover';
import { AgentMark, RenameInput } from './session-card';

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
 * The count describes the row. Notices are part of its accessible name.
 */
export function SpaceRow({
  row,
  name,
  detail,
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
  /** Branch for a Space, "N agents" for All; null when unknown. */
  detail: string | null;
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
  const descId = `space-desc-${row.key}`;
  const cls = ['space', `space--${row.hue}`, selected && 'space--on', dropCue && 'space--drop']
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
  const tile =
    row.key === 'all' ? (
      <span className="space__tile" aria-hidden>
        <LayoutGrid size={12} />
      </span>
    ) : (
      <span className="space__tile" aria-hidden>
        {row.letter}
      </span>
    );
  if (renaming)
    return (
      <div className={cls}>
        {tile}
        <RenameInput name={name} onEnd={onRenameEnd} />
      </div>
    );
  return (
    <button
      type="button"
      className={cls}
      data-space-id={row.key}
      aria-pressed={selected}
      aria-label={tip ? `${name}, ${tip}` : name}
      aria-describedby={detail ? descId : undefined}
      title={tip ? undefined : detail ? `${name}\n${detail}` : name}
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
      {tile}
      <span className="space__label">
        <span className="space__name">{name}</span>
        {tip && (
          <span ref={iconRef} className="space__notice" aria-hidden>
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
      {detail && (
        <span className="space__detail" id={descId} dir="auto">
          {detail}
        </span>
      )}
      {row.state !== null && <AgentMark state={row.state} className="space__mark" still />}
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
