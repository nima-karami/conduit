/**
 * Pure viewport-clamp positioning for the shared context menu.
 *
 * Given the requested open point (cursor), the measured menu box size, and the
 * viewport size, return the menu's top-left so that the whole box stays within
 * the viewport minus `margin` px on every edge whenever it fits. If the menu is
 * larger than the available space, the top-left is pinned to the margin (never
 * negative / off-screen at the top-left).
 *
 * Deterministic and DOM-free so it can be unit-tested in a node environment.
 */
export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

const MENU_VIEWPORT_MARGIN = 8;

export function selectMenuMinWidth(triggerWidth: number, viewportWidth: number): number {
  return Math.min(
    Math.max(triggerWidth, 160),
    Math.max(0, viewportWidth - 2 * MENU_VIEWPORT_MARGIN),
  );
}

export function clampMenuPosition(
  requested: Point,
  menu: Size,
  viewport: Size,
  margin = MENU_VIEWPORT_MARGIN,
): Point {
  const maxX = viewport.width - menu.width - margin;
  const maxY = viewport.height - menu.height - margin;
  const x = Math.max(margin, Math.min(requested.x, maxX));
  const y = Math.max(margin, Math.min(requested.y, maxY));
  return { x, y };
}

/** A trigger element's box in viewport coordinates (i.e. `getBoundingClientRect()`). */
export interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export type PopoverAlign = 'start' | 'end'; // which edges line up: start = left/left, end = right/right
export type PopoverSide = 'below' | 'above';

/**
 * Requested open point for a popover anchored to a trigger element's rect, on either side. The
 * returned point is in the same (viewport) coordinate space as the rect, ready to hand to
 * `clampMenuPosition` which keeps it on-screen.
 */
export function anchorPopover(
  rect: Rect,
  menu: Size,
  opts: { align: PopoverAlign; side: PopoverSide; gap: number },
): Point {
  const x = opts.align === 'end' ? rect.right - menu.width : rect.left;
  const y = opts.side === 'below' ? rect.bottom + opts.gap : rect.top - opts.gap - menu.height;
  return { x, y };
}

/** A list that is one shape with its control (../components/seam.tsx). */
export interface JoinedPlace {
  side: PopoverSide;
  x: number;
  y: number;
  /** What it may be as tall as. */
  room: number;
  /** Both of its sides run on from the control's. */
  straight: boolean;
}
/** Less than this beside the control leaves no place for the curve and the list's own corner. */
const SHOULDER = 24;
/** In less than this a list that does not fit is no use. */
const LEAST_ROOM = 120;

/**
 * Right under the control, or right over it where there is no room below; as wide as it at least,
 * with one side in line. `held` is the side it is already on: a list that changes its size while it
 * is open does not change over. Null where the two cannot be one shape.
 */
export function joinPopover(
  host: Rect,
  menu: Size,
  viewport: Size,
  { align, side, held }: { align: PopoverAlign; side: PopoverSide; held?: PopoverSide | undefined },
  margin = MENU_VIEWPORT_MARGIN,
): JoinedPlace | null {
  const rooms = { below: viewport.height - margin - host.bottom, above: host.top - margin };
  const other = side === 'below' ? 'above' : 'below';
  const fits = [side, other].find((one) => menu.height <= rooms[one as PopoverSide]) as
    | PopoverSide
    | undefined;
  const chosen = held ?? fits ?? (rooms.above > rooms.below ? 'above' : 'below');
  const room = rooms[chosen];
  if (room < Math.min(menu.height, LEAST_ROOM)) return null;

  const width = host.right - host.left;
  const straight = menu.width < width + SHOULDER;
  const starts = { start: host.left, end: host.right - menu.width };
  const isInWindow = (x: number) => x >= 0 && x + menu.width <= viewport.width;
  const x = straight
    ? host.left
    : [starts[align], starts[align === 'end' ? 'start' : 'end']].find(isInWindow);
  if (x === undefined) return null;
  const height = Math.min(menu.height, room);
  const y = chosen === 'below' ? host.bottom : host.top - height;
  return { side: chosen, x, y, room, straight };
}

/** Prefer the right edge, then the left, and use the roomier side when both must overlap. */
export function besidePopover(
  rect: Rect,
  menu: Size,
  viewport: Size,
  gap: number,
  margin = MENU_VIEWPORT_MARGIN,
): Point {
  const roomRight = viewport.width - rect.right - gap - margin;
  const roomLeft = rect.left - gap - margin;
  return {
    x:
      menu.width <= roomRight || (menu.width > roomLeft && roomRight >= roomLeft)
        ? rect.right + gap
        : rect.left - gap - menu.width,
    y: rect.top,
  };
}

/**
 * A menu hung from a trigger button, right edges aligned unless told otherwise. It goes through `anchor` so the Popover
 * aligns it by its MEASURED width: a guessed width misses the button by the difference, which
 * differs per theme. `x`/`y` only satisfy `MenuState`; anchor mode never reads them.
 */
export function triggerMenu(
  rect: Rect,
  side: PopoverSide = 'below',
  align: PopoverAlign = 'end',
): { x: number; y: number; anchor: Rect; side: PopoverSide; align: PopoverAlign } {
  return { x: rect.left, y: rect.bottom, anchor: rect, side, align };
}
