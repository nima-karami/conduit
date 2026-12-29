import type { CSSProperties, ReactNode, RefObject } from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { IconCheck, IconChevron } from '../icons';
import { middleClickProps } from '../middle-click';
import { HIGHLIGHT, useSlidingFill } from '../motion/sliding-fill';
import { type SurfaceSpec, useSurface } from '../motion/surfaces';
import { useHoverGate } from '../overlays/hover-gate';
import { BAR_INSET, BarOutline } from '../shell/bar-menu';
import type { Point, PopoverAlign, PopoverSide, Rect } from '../workbench/menu-position';
import { Popover } from './popover';
import { openedFrom, pressControl } from './surface-origin';

/** How a row was activated — its rect, so an item can anchor what it opens beside the row. */
export interface MenuActivation {
  rect: Rect;
  byMouse: boolean;
}

/** Matches `.ctxmenu`'s `min-width` in styles.css — the floor when no anchor supplies a width. */
const MENU_MIN_W = 184;

interface MenuRow {
  label: string;
  /** Dim secondary text after the label (a repo name): kept in its own case under an
   *  uppercasing theme, and the part that ellipsizes when the menu is narrower than the row. */
  detail?: ReactNode;
  /** Select options can use label text from data instead of fixed action names. */
  wrapLabel?: boolean;
  /** Row identity when labels can repeat (two folders of the same name). Defaults to the label. */
  key?: string;
  icon?: ReactNode;
  danger?: boolean;
  separatorBefore?: boolean;
  disabled?: boolean;
  /** Right-aligned accelerator (e.g. "F12"). Presentational only — the key is bound
   *  elsewhere; this just tells the user it exists, the way VS Code's menus do. */
  hint?: string;
  /** Native tooltip, rendered on the row WRAPPER: its main job is saying why a row is greyed
   *  out, and a disabled <button> never shows a title of its own (no hover on a disabled
   *  control). */
  title?: string;
  checked?: boolean;
  /** The present value of the field that opened the menu: it has a check, and stays a plain item. */
  current?: boolean;
  /** With `checked` set, one of a mutually exclusive set (menuitemradio, not checkbox). */
  radio?: boolean;
  /** Names the entries from this one on. */
  heading?: string;
  /** Choosing it leaves the menu open, for ticking several. */
  keepOpen?: boolean;
}

export interface MenuItem extends MenuRow {
  /** The activation is optional because programmatic callers invoke items bare. */
  onClick: (activation?: MenuActivation) => void;
  submenu?: never;
  /** A middle-click on the row (a file list's background open). Absent → the row has no middle
   *  action. Either way the menu's own middle-click default is suppressed. */
  onMiddleClick?: () => void;
}

export type MenuEntry =
  | MenuItem
  | (MenuRow & {
      submenu: () => MenuItem[];
      onClick?: never;
      onMiddleClick?: never;
    });

export interface MenuState {
  x: number;
  y: number;
  items: MenuEntry[];
  /** The same for as long as a menu is open. With it, entries can change while a person is in the
   *  menu; without it every menu object is a newly opened one. */
  opening?: object;
  heading?: { title: string; description?: string };
  /** Opened via the keyboard (Shift+F10) — start the highlight on the first enabled item so arrow
   *  keys and Enter work immediately, instead of pointer mode's -1 (no highlight). */
  keyboard?: boolean;
  /** When set, the menu anchors to this trigger rect (via `Popover`) instead of `{x, y}`. */
  anchor?: Rect;
  side?: PopoverSide;
  align?: PopoverAlign;
  /** The button it hangs from, where whoever shows the menu holds no ref to it. */
  trigger?: RefObject<Element | null>;
  /** Fires once when this menu stops being the open one — picked, dismissed or replaced. */
  onClosed?: () => void;
}

/** A menu of actions is as tall as the window lets it be; the pickers' cap is for long data lists. */
const ACTION_MENU_HEIGHT = { '--ctxmenu-max-h': '100vh' } as CSSProperties;

const LIT = '.ctxmenu__item--active';

const keyOf = (item: MenuEntry) => item.key ?? item.label;
/** Where the entry is among the new ones: itself, or the nearest that can be chosen. */
function follow(index: number, before: readonly MenuEntry[], now: readonly MenuEntry[]): number {
  if (index < 0) return -1;
  const same = now.findIndex((item) => keyOf(item) === keyOf(before[index]));
  if (same !== -1 && !now[same].disabled) return same;
  const from = same === -1 ? index : same;
  const enabled = now.flatMap((item, i) => (item.disabled ? [] : [i]));
  return enabled.reduce(
    (best, i) => (best === -1 || Math.abs(i - from) < Math.abs(best - from) ? i : best),
    -1,
  );
}

/**
 * A pressed entry would take the focus and then be gone. Left where it is, it is with whatever opened the menu, and
 * that is where a dialog opened from here gives it back to.
 */
const keepFocus = (e: { preventDefault(): void }) => e.preventDefault();

/**
 * The app's single floating context menu. Consumers supply only `menu` ({x, y, items})
 * and an idempotent `onClose` (it fires from many listeners: Escape, outside-click,
 * scroll, blur, resize, activation). Built on `Popover` for positioning, clamping, the
 * portal and the dismiss listeners; adds keyboard nav (Up/Down/Home/End/Enter).
 *
 * `triggerRef` — when set, mousedown inside it is NOT an outside-click, preventing the
 * dismiss→reopen double-fire when the open menu's trigger is clicked. Pair with
 * `menuToggleIntent` on the trigger's onClick to complete the toggle contract.
 */
export function ContextMenu({
  menu,
  onClose,
  triggerRef,
  minWidth,
  maxWidth,
  hung = null,
}: {
  menu: MenuState;
  onClose: () => void;
  triggerRef?: RefObject<Element | null>;
  /** Floor for the menu's width. A select's menu matches its field so it reads as the field
   *  expanding rather than as a popup that happens to be nearby. */
  minWidth?: number;
  /** Ceiling for the menu's width, below the viewport's (a menu kept inside its pane). */
  maxWidth?: number;
  /** Set where the menu is part of the app bar (../shell/bar-menu.tsx). */
  hung?: SurfaceSpec | null;
}) {
  const baseId = useId();
  const rootFrame = useRef<HTMLDivElement>(null);
  const childFrame = useRef<HTMLDivElement>(null);
  const rootRows = useRef<HTMLDivElement>(null);
  const childRows = useRef<HTMLDivElement>(null);
  useSurface(rootFrame, hung);
  useSlidingFill(rootRows, LIT, HIGHLIGHT);
  useSlidingFill(childRows, LIT, HIGHLIGHT);
  const priorFocus = useRef<HTMLElement | null>(null);
  const path = useRef<{ origin: Point; previous: Point } | null>(null);
  const towardChild = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverTarget = useRef<number | null | undefined>(undefined);
  const [activeIndex, setActive] = useState(-1);
  const [childIndex, setChildIndex] = useState(-1);
  const [child, setChild] = useState<{
    parent: number;
    anchor: Rect;
    items: MenuItem[];
    keyboard: boolean;
  } | null>(null);
  const opening = menu.opening ?? menu;
  const [origin, setOrigin] = useState(() => ({ opening, from: openedFrom() }));
  if (origin.opening !== opening) setOrigin({ opening, from: openedFrom() });
  const { pointer, moved } = useHoverGate(opening);
  const latest = useRef(menu);
  const shown = useRef({ opening, items: menu.items });
  const [held, setHeld] = useState<Point | null>(null);
  /** As tall as one that stands on its control may be from now on. */
  const [most, setMost] = useState<number | null>(null);
  const rootId = (i: number) => `${baseId}-item-${i}`;
  const childId = `${baseId}-submenu`;

  const cancelHover = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hoverTarget.current = undefined;
  }, []);

  const restoreFocus = useCallback(() => {
    if (childFrame.current?.contains(document.activeElement)) priorFocus.current?.focus();
    priorFocus.current = null;
  }, []);

  const closeChild = useCallback(() => {
    cancelHover();
    restoreFocus();
    towardChild.current = false;
    setChild(null);
  }, [cancelHover, restoreFocus]);

  useLayoutEffect(() => {
    latest.current = menu;
  }, [menu]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new opening is the trigger.
  useLayoutEffect(() => {
    const { items, keyboard, x, y } = latest.current;
    setActive(keyboard ? items.findIndex((item) => !item.disabled) : -1);
    setHeld(null);
    setMost(null);
    closeChild();
    path.current = null;
    if (!keyboard && items.some((item) => item.submenu)) moved({ clientX: x, clientY: y });
    return cancelHover;
  }, [opening, closeChild, cancelHover, moved]);

  useLayoutEffect(() => {
    const { opening: before, items } = shown.current;
    shown.current = { opening, items: menu.items };
    if (before !== opening || items === menu.items) return;
    // The timer knows its row by number.
    cancelHover();
    setActive((index) => follow(index, items, menu.items));
    if (child) {
      const key = keyOf(items[child.parent]);
      const parent = menu.items.findIndex((item) => keyOf(item) === key);
      if (parent === -1 || !menu.items[parent].submenu || menu.items[parent].disabled) closeChild();
      else if (parent !== child.parent) setChild({ ...child, parent });
    }
    // Growing at the edge of the window would push every row up under the pointer.
    const frame = rootFrame.current;
    if (!frame || frame.dataset.joined === 'below') return;
    const { left, top, height } = frame.getBoundingClientRect();
    if (frame.dataset.joined) setMost((most) => most ?? height);
    else setHeld((at) => at ?? { x: left, y: top });
  }, [opening, menu.items, child, cancelHover, closeChild]);

  useLayoutEffect(() => {
    if (!child?.keyboard) return;
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== childFrame.current
    ) {
      priorFocus.current = document.activeElement;
    }
    childFrame.current?.focus({ preventScroll: true });
  }, [child]);

  const openChild = useCallback(
    (parent: number, keyboard: boolean) => {
      cancelHover();
      if (child?.parent === parent && !keyboard) return;
      const row = document.getElementById(`${baseId}-item-${parent}`);
      const frame = rootFrame.current;
      const items = menu.items[parent]?.submenu?.();
      if (!row || !frame || !items?.length) return;
      const { left, right } = frame.getBoundingClientRect();
      const { top, bottom } = row.getBoundingClientRect();
      setActive(parent);
      setChildIndex(keyboard ? items.findIndex((item) => !item.disabled) : -1);
      setChild({ parent, anchor: { left, right, top, bottom }, items, keyboard });
    },
    [baseId, cancelHover, child?.parent, menu.items],
  );

  const dismiss = useCallback(() => {
    cancelHover();
    restoreFocus();
    onClose();
  }, [cancelHover, restoreFocus, onClose]);

  const activate = useCallback(
    (item: MenuEntry, index: number, row: HTMLElement | null, keyboard: boolean) => {
      if (item.submenu) {
        openChild(index, keyboard);
      } else if (item.keepOpen) {
        item.onClick();
      } else {
        restoreFocus();
        const rect = row?.getBoundingClientRect();
        // What the entry opens comes from the entry.
        if (row) pressControl(row);
        item.onClick(rect ? { rect, byMouse: !keyboard } : undefined);
        dismiss();
      }
    },
    [openChild, restoreFocus, dismiss],
  );

  const scheduleHover = useCallback(
    (index: number | null) => {
      if (hoverTarget.current === index) return;
      cancelHover();
      hoverTarget.current = index;
      hoverTimer.current = setTimeout(
        () => {
          hoverTarget.current = undefined;
          const item = index === null ? undefined : menu.items[index];
          if (index !== null && item?.submenu && !item.disabled) {
            openChild(index, false);
          } else {
            closeChild();
            if (index !== null) setActive(item?.disabled ? -1 : index);
          }
        },
        child ? 350 : 140,
      );
    },
    [cancelHover, child, closeChild, menu.items, openChild],
  );

  useEffect(() => {
    if (!child) return;
    const trackPointer = (e: PointerEvent) => {
      const transit = path.current;
      const frame = childFrame.current?.getBoundingClientRect();
      if (!transit || !frame) return;
      // A slow diagonal can cross other rows. Keep the submenu open while the pointer advances
      // through the triangle to its near edge, even when the child was flipped or clamped.
      const { origin, previous } = transit;
      const edge = frame.left >= origin.x ? frame.left : frame.right;
      const distance = edge - origin.x;
      const progress = (e.clientX - origin.x) / distance;
      const top = origin.y + (frame.top - origin.y) * progress;
      const bottom = origin.y + (frame.bottom - origin.y) * progress;
      towardChild.current =
        progress > 0 &&
        progress <= 1 &&
        (e.clientX - previous.x) * distance > 0 &&
        e.clientY >= top &&
        e.clientY <= bottom;
      transit.previous = { x: e.clientX, y: e.clientY };
      const target = e.target as Node;
      if (towardChild.current) cancelHover();
      else if (!rootFrame.current?.contains(target) && !childFrame.current?.contains(target)) {
        scheduleHover(null);
      }
    };
    window.addEventListener('pointermove', trackPointer, true);
    return () => window.removeEventListener('pointermove', trackPointer, true);
  }, [child, cancelHover, scheduleHover]);

  useEffect(() => {
    const items = child?.items ?? menu.items;
    const index = child ? childIndex : activeIndex;
    const select = child ? setChildIndex : setActive;
    const enabled = items.flatMap((item, i) => (item.disabled ? [] : [i]));
    const onKey = (e: KeyboardEvent) => {
      // Xterm acts on keydown without reading defaultPrevented.
      const claim = () => {
        e.preventDefault();
        e.stopPropagation();
        cancelHover();
      };
      if (e.key === 'ArrowLeft' && child) {
        claim();
        closeChild();
        return;
      }
      if (enabled.length === 0) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        claim();
        const at = enabled.indexOf(index);
        const down = e.key === 'ArrowDown';
        const next = at === -1 ? (down ? 0 : enabled.length - 1) : at + (down ? 1 : -1);
        select(enabled[(next + enabled.length) % enabled.length]);
      } else if (e.key === 'Home' || e.key === 'End') {
        claim();
        select(e.key === 'Home' ? enabled[0] : enabled[enabled.length - 1]);
      } else if (e.key === 'Enter' || (e.key === 'ArrowRight' && !child)) {
        const item = items[index];
        if (!item || item.disabled || (e.key === 'ArrowRight' && !item.submenu)) return;
        claim();
        const rowId = child ? `${childId}-item-${index}` : `${baseId}-item-${index}`;
        activate(item, index, document.getElementById(rowId), true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [
    menu.items,
    child,
    childIndex,
    activeIndex,
    baseId,
    childId,
    activate,
    closeChild,
    cancelHover,
  ]);

  const rows = (items: readonly MenuEntry[], inChild: boolean) => (
    <div
      ref={inChild ? childRows : rootRows}
      className="ctxmenu__scroll"
      onScroll={inChild ? undefined : closeChild}
    >
      {items.map((it, i) => (
        <div
          key={it.key ?? it.label}
          title={it.title}
          onPointerMove={(e) => {
            if (inChild) {
              cancelHover();
              setChildIndex(it.disabled ? -1 : i);
              return;
            }
            if (!moved(e)) return;
            if (it.submenu && (!child || child.parent === i)) {
              const point = { x: e.clientX, y: e.clientY };
              path.current = { origin: point, previous: point };
            }
            if (child?.parent === i) {
              cancelHover();
              return;
            }
            if (!child) setActive(it.disabled ? -1 : i);
            if (towardChild.current) return;
            if (child || (!it.disabled && it.submenu)) scheduleHover(i);
            else cancelHover();
          }}
        >
          {it.separatorBefore && <div className="ctxmenu__sep" />}
          {it.heading !== undefined && <div className="ctxmenu__group">{it.heading}</div>}
          <button
            id={inChild ? `${childId}-item-${i}` : rootId(i)}
            type="button"
            role={
              it.checked === undefined
                ? 'menuitem'
                : it.radio
                  ? 'menuitemradio'
                  : 'menuitemcheckbox'
            }
            aria-checked={it.checked}
            aria-current={it.current || undefined}
            aria-haspopup={it.submenu ? 'menu' : undefined}
            aria-expanded={it.submenu ? child?.parent === i : undefined}
            aria-controls={it.submenu && child?.parent === i ? childId : undefined}
            className={`ctxmenu__item ${it.danger ? 'ctxmenu__item--danger' : ''} ${
              i === (inChild ? childIndex : activeIndex) ? 'ctxmenu__item--active' : ''
            }`}
            disabled={it.disabled}
            aria-disabled={it.disabled || undefined}
            onClick={(e) => activate(it, i, e.currentTarget, e.detail === 0)}
            {...middleClickProps(
              it.onMiddleClick
                ? () => {
                    it.onMiddleClick?.();
                    dismiss();
                  }
                : null,
            )}
          >
            {it.icon && <span className="ctxmenu__icon">{it.icon}</span>}
            <span className="ctxmenu__label" data-wrap={it.wrapLabel || undefined}>
              {it.label}
            </span>
            {it.detail !== undefined && <span className="ctxmenu__detail">{it.detail}</span>}
            {it.submenu ? (
              <span className="ctxmenu__hint" aria-hidden="true">
                <IconChevron size={13} />
              </span>
            ) : (
              it.hint && <span className="ctxmenu__hint">{it.hint}</span>
            )}
            {(it.checked || it.current) && <IconCheck size={14} className="ctxmenu__check" />}
          </button>
        </div>
      ))}
    </div>
  );

  const style: CSSProperties & { '--ctxmenu-top'?: string; '--ctxmenu-max-h'?: string } = {
    ...ACTION_MENU_HEIGHT,
    ...(menu.anchor ? { maxWidth } : { minWidth, maxWidth }),
  };
  // The stylesheet takes it off the height, so a menu that grew scrolls.
  if (held) style['--ctxmenu-top'] = `${held.y}px`;
  if (most !== null) style['--ctxmenu-max-h'] = `${most}px`;

  return (
    <>
      <Popover
        ref={rootFrame}
        insideRef={childFrame}
        anchor={held ? undefined : menu.anchor}
        at={held ?? (menu.anchor ? undefined : { x: menu.x, y: menu.y })}
        width={menu.anchor ? (minWidth ?? MENU_MIN_W) : undefined}
        side={menu.side}
        align={menu.align}
        onClose={dismiss}
        triggerRef={triggerRef ?? menu.trigger}
        from={origin.from}
        surface={hung ? null : undefined}
        className={hung ? 'ctxmenu ctxmenu--hung bar-hung bar-hung--down' : 'ctxmenu'}
        // A menu with no item in it is a fault.
        role={menu.items.length > 0 ? 'menu' : undefined}
        aria-labelledby={menu.heading ? `${baseId}-heading` : undefined}
        aria-activedescendant={activeIndex >= 0 ? rootId(activeIndex) : undefined}
        data-pointer={pointer}
        onMouseDown={keepFocus}
        style={style}
        onPointerLeave={(e) => {
          if (e.relatedTarget instanceof Node && childFrame.current?.contains(e.relatedTarget))
            return;
          if (child && !towardChild.current) scheduleHover(null);
          else cancelHover();
        }}
      >
        {hung && <BarOutline end={BAR_INSET} />}
        {menu.heading && (
          <div className="ctxmenu__heading" id={`${baseId}-heading`}>
            <strong>{menu.heading.title}</strong>
            {menu.heading.description && <span>{menu.heading.description}</span>}
          </div>
        )}
        {rows(menu.items, false)}
      </Popover>
      {child && (
        <Popover
          ref={childFrame}
          insideRef={rootFrame}
          id={childId}
          anchor={child.anchor}
          beside
          gap={0}
          onClose={closeChild}
          className="ctxmenu"
          style={ACTION_MENU_HEIGHT}
          role="menu"
          tabIndex={-1}
          aria-labelledby={rootId(child.parent)}
          aria-activedescendant={childIndex >= 0 ? `${childId}-item-${childIndex}` : undefined}
          onPointerEnter={cancelHover}
          onMouseDown={keepFocus}
          onPointerLeave={(e) => {
            if (e.relatedTarget instanceof Node && rootFrame.current?.contains(e.relatedTarget))
              return;
            scheduleHover(null);
          }}
        >
          {rows(child.items, true)}
        </Popover>
      )}
    </>
  );
}
