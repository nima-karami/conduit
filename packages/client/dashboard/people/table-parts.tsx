import { type MouseEvent, type ReactNode, useEffect, useState } from 'react';
import { ContextMenu, type MenuEntry, type MenuState } from '../../components/context-menu';
import { EmptyState } from '../../components/empty-state';
import { useMenuButton } from '../../components/menu-button';
import { pressControl } from '../../components/surface-origin';
import { IconCheck, IconMore } from '../../icons';
import { triggerMenu } from '../../workbench/menu-position';
import type { RowAttributes } from '../table/data-table';
import { PEOPLE_STR as STR } from './people-strings';
import './people.css';

export const NO_DROP = { takes: () => false, drop: () => {} };

/** The time, told again often enough for ages to the minute. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** A row's entries. `follow` opens a further menu where this one stood. */
export type RowMenu = (follow: (entries: MenuEntry[]) => void) => MenuEntry[];

export function useRowMenus() {
  const [atPoint, setAtPoint] = useState<MenuState | null>(null);
  const [next, setNext] = useState<MenuState | null>(null);
  return {
    /** From a right click or the menu key, which have no button to pour out of. */
    open(items: RowMenu, at: { x: number; y: number }, keyboard: boolean) {
      const entries = items((more) => setNext({ ...at, keyboard, items: more }));
      if (entries.length > 0) setAtPoint({ ...at, keyboard, items: entries });
    },
    button: (label: string, items: RowMenu, done?: string) => (
      <RowMore label={label} items={items} done={done} onFollow={setNext} />
    ),
    menus: (
      <>
        {atPoint && <ContextMenu menu={atPoint} onClose={() => setAtPoint(null)} />}
        {next && <ContextMenu menu={next} onClose={() => setNext(null)} />}
      </>
    ),
  };
}

function RowMore({
  label,
  items,
  done,
  onFollow,
}: {
  label: string;
  items: RowMenu;
  /** What was just done from this menu, shown in its button's place. */
  done?: string;
  onFollow: (menu: MenuState) => void;
}) {
  const { pressed, menu, trigger } = useMenuButton(() =>
    items((entries) => {
      const button = trigger.current;
      if (!button) return;
      // The further menu pours out of this button too, not out of the entry that asked for it.
      pressControl(button);
      onFollow({ ...triggerMenu(button.getBoundingClientRect()), items: entries });
    }),
  );
  return (
    <>
      <button
        {...pressed}
        type="button"
        className="iconbtn ptable__more"
        data-done={done !== undefined || undefined}
        title={done ?? label}
        aria-label={done ?? label}
      >
        {done === undefined ? <IconMore size={16} /> : <IconCheck size={14} />}
      </button>
      {menu}
    </>
  );
}

/** Keeps a press on a control in a row, or in its menu, from also being a press on the row. */
export function OfItsOwn({ children }: { children: ReactNode }) {
  const keep = (e: MouseEvent) => e.stopPropagation();
  return (
    <span className="ptable__own" onClick={keep} onContextMenu={keep}>
      {children}
    </span>
  );
}

/** What ends a row: its "…", or the answers it waits for. */
export function RowEnd({ children }: { children: ReactNode }) {
  return (
    <div role="gridcell" className="ptable__end">
      <OfItsOwn>{children}</OfItsOwn>
    </div>
  );
}

export function TableRowFrame({
  attributes,
  setCursor,
  onOpen,
  onMenu,
  children,
  ...marks
}: {
  attributes: RowAttributes;
  setCursor: (key: string) => void;
  /** Absent for a row that leads nowhere. */
  onOpen?: () => void;
  onMenu?: (at: { x: number; y: number }) => void;
  children: ReactNode;
  'data-selected'?: true;
  'data-waiting'?: true;
}) {
  return (
    <div
      {...attributes}
      {...marks}
      role="row"
      className="ptable__row"
      data-opens={onOpen ? true : undefined}
      onMouseDown={() => setCursor(attributes['data-key'])}
      onClick={onOpen}
      onContextMenu={(e) => {
        if (!onMenu) return;
        e.preventDefault();
        setCursor(attributes['data-key']);
        onMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {children}
    </div>
  );
}

export function NothingMatches({ onClear }: { onClear(): void }) {
  return (
    <EmptyState
      variant="pane"
      title={STR.noMatch}
      action={
        <button type="button" className="btn btn--sm" onClick={onClear}>
          {STR.clear}
        </button>
      }
    />
  );
}
