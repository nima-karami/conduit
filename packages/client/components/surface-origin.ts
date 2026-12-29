// Where the motion's floating panels come from and go back to (../motion/surfaces.ts).

import { type CSSProperties, type RefObject, useLayoutEffect, useRef } from 'react';
import { hostPaint, originPaint } from '../motion/paint';
import type { Paint } from '../motion/shapes';
import { type Popping, type Removal, useSurface } from '../motion/surfaces';
import type { Rect } from '../workbench/menu-position';

/** A place that can still be asked for once what stood there is gone. */
export type Origin = () => DOMRect | null;

const CONTROLS =
  'button, a[href], summary, [role="button"], [role^="menuitem"], [role="option"], [role="tab"]';
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
/** Longer than a dialog takes to load, shorter than the wait for something the app raises. */
const FRESH_MS = 1500;

let press: { control: Element; rect: DOMRect; paint: Paint; at: number } | null = null;

/** For a control activated without a click: a menu row chosen from the keyboard. */
export function pressControl(control: Element): void {
  press = {
    control,
    rect: control.getBoundingClientRect(),
    paint: hostPaint(control),
    at: performance.now(),
  };
}

// A press stands only until something else is done, so that what a shortcut, a right click or the
// app itself opens has no control and grows where it is.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'click',
    ({ target }) => {
      const control = target instanceof Element ? target.closest(CONTROLS) : null;
      if (control) pressControl(control);
      else press = null;
    },
    true,
  );
  window.addEventListener(
    'contextmenu',
    () => {
      press = null;
    },
    true,
  );
  window.addEventListener(
    'keydown',
    ({ key }) => {
      if (!MODIFIERS.has(key)) press = null;
    },
    true,
  );
}

/** The control pressed just now, or null. */
export function openedFrom(): Origin | null {
  if (!press || performance.now() - press.at > FRESH_MS) return null;
  const { control, rect } = press;
  return () => {
    const now = control.isConnected ? control.getBoundingClientRect() : null;
    return now?.width ? now : rect;
  };
}

/** What opens out of a surface has its colours, moving and at rest. */
export const inPaint = ({ fill, edge }: Paint) =>
  ({ '--popover-background': fill, '--popover-border': edge }) as CSSProperties;

const menus = new WeakMap<Element, () => Element | null>();
/** The frame is a menu of this control, which stays when the menu has gone. */
export function useMenuOf(
  frame: RefObject<HTMLElement | null>,
  control: () => Element | null,
): void {
  useLayoutEffect(() => {
    if (frame.current) menus.set(frame.current, control);
  }, [frame, control]);
}

/** The control in the page that a pressed row of a menu belongs to, or the control itself. */
function rootOf(pressed: Element): Element | null {
  let at: Element | null = pressed;
  for (let frame = at.closest('.popover'); frame; frame = at?.closest('.popover') ?? null) {
    at = menus.get(frame)?.() ?? null;
    if (!at) return null;
  }
  return at;
}

/** For a dialog that is about to open: what it leaves, and what it goes back into. */
export function poppedFrom(): Popping {
  const pressed = openedFrom() && press?.control;
  const nothing = { paint: null, from: () => null, leaves: () => null, returns: () => null };
  if (!pressed) return nothing;
  const { paint, joined } = originPaint(pressed);
  const root = rootOf(pressed);
  const isRoot = root === pressed;
  const goesBack = isRoot ? joined : !!root && originPaint(root).joined;
  return {
    paint,
    from: openedFrom() ?? (() => null),
    leaves: () => (isRoot && joined && pressed instanceof HTMLElement ? pressed : null),
    returns: () =>
      root instanceof HTMLElement && root.isConnected && root.getClientRects().length > 0
        ? { control: root, joined: goesBack }
        : null,
  };
}

/** What a menu opens out of. A button already looks open by the time its menu is placed. */
export function restingPaint(control: Element): Paint {
  const isFresh = press?.control === control && performance.now() - press.at <= FRESH_MS;
  return press && isFresh ? press.paint : hostPaint(control);
}

/** The control pressed just now, if it stands at `rect`. */
export function pressedAt(rect: Rect): HTMLElement | null {
  if (!press || performance.now() - press.at > FRESH_MS) return null;
  const { control } = press;
  return control instanceof HTMLElement && standsAt(control, rect) ? control : null;
}

export function standsAt(element: Element, rect: Rect): boolean {
  const now = element.getBoundingClientRect();
  return (['left', 'top', 'right', 'bottom'] as const).every(
    (edge) => Math.abs(now[edge] - rect[edge]) < 1,
  );
}

let toast: { element: Element; at: number } | null = null;

/** The message that has arrived since `since`, for a dialog that ends in it. */
export function toastSince(since: number): DOMRect | null {
  return toast && toast.at >= since && toast.element.isConnected
    ? toast.element.getBoundingClientRect()
    : null;
}

interface ToastSurface {
  /** Changes where one element takes another's content. */
  shows?: string | undefined;
  removal?: Removal | undefined;
}

/** A card of the floating stack. */
export function useToastSurface<T extends HTMLElement>(
  id: string,
  { shows, removal }: ToastSurface = {},
): RefObject<T | null> {
  const ref = useRef<T>(null);
  const element = useRef<T | null>(null);
  useLayoutEffect(() => {
    if (ref.current === element.current) return;
    element.current = ref.current;
    if (ref.current) toast = { element: ref.current, at: performance.now() };
  });
  useSurface(ref, {
    id: `toast:${id}`,
    layer: 'toast',
    removal,
    ...(shows !== undefined && { shows }),
  });
  return ref;
}
