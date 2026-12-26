import type {
  CSSProperties,
  HTMLAttributes,
  KeyboardEvent,
  ReactNode,
  Ref,
  RefObject,
} from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isWhole, wearOpen } from '../motion/host';
import { hostRadius, onPixel } from '../motion/joint';
import { hostPaint, paintOf } from '../motion/paint';
import type { Paint } from '../motion/shapes';
import { type SurfaceSpec, useSurface } from '../motion/surfaces';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { useVisibleHeight } from '../shell/phone-viewport';
import {
  anchorPopover,
  besidePopover,
  clampMenuPosition,
  joinPopover,
  type PopoverAlign,
  type PopoverSide,
  type Rect,
} from '../workbench/menu-position';
import { controlRadius, frameStyle, type Joint, Seam } from './seam';
import { type Origin, pressedAt, standsAt } from './surface-origin';

export interface PopoverProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** Exactly one of `at` (a raw viewport point) or `anchor` (a trigger's rect) is given. */
  at?: { x: number; y: number };
  anchor?: Rect;
  /** Min-width; the frame grows with its content and aligns by its measured width (a caller
   *  wanting an exact width passes `style={{ width }}`). */
  width?: number;
  align?: PopoverAlign;
  /** A PREFERENCE, no flip: a box that does not fit is pinned to the viewport margin and may
   *  overlap its anchor. */
  side?: PopoverSide;
  gap?: number;
  /** Horizontal placement for a menu anchored to another menu. */
  beside?: boolean;
  /** Other frames in the same menu tree count as inside for dismissal. */
  insideRef?: RefObject<Element | null>;
  /** Idempotent; fired from outside-mousedown / outside-scroll / blur / resize / Escape (stack). */
  onClose: () => void;
  /** Escape from the overlay stack, in place of `onClose` — for a popover whose Escape steps back
   *  rather than closes. The stack binds keydown in the capture phase, so no inner handler can. */
  onEscape?: () => void;
  triggerRef?: RefObject<Element | null>;
  /** Something to read while the app goes on behind it: scrolling elsewhere and another window
   *  leave it open. */
  stays?: boolean;
  /** What it grows out of, where that is not its anchor or point. */
  from?: Origin | null;
  /** For a frame that takes part in the motion as something else than a menu, or not at all. */
  surface?: SurfaceSpec | null | undefined;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

/** One shape is known by its control, so that it can open again while it is still closing. */
const shapeIds = new WeakMap<Element, string>();
let shapes = 0;
function shapeOf(control: Element): string {
  const id = shapeIds.get(control) ?? `pour:${++shapes}`;
  shapeIds.set(control, id);
  return id;
}

const placeOf = ({ left, top, right, bottom }: Rect) => `${left},${top},${right},${bottom}`;
const isSame = (a: Joint, b: Joint) =>
  (['x', 'y', 'width', 'height', 'room', 'side', 'straight', 'radius', 'control'] as const).every(
    (key) => a[key] === b[key],
  ) && placeOf(a.host) === placeOf(b.host);

function controlAt(anchor: Rect, trigger: Element | null | undefined): HTMLElement | null {
  const known = trigger instanceof HTMLElement && standsAt(trigger, anchor) ? trigger : null;
  const control = known ?? pressedAt(anchor);
  return control && isWhole(control, anchor) ? control : null;
}

const snapped = ({ left, top, right, bottom }: Rect): Rect => ({
  left: onPixel(left),
  top: onPixel(top),
  right: onPixel(right),
  bottom: onPixel(bottom),
});

const inPaint = ({ fill, edge }: Paint) =>
  ({ '--popover-background': fill, '--popover-border': edge }) as CSSProperties;

type Host = Pick<Joint, 'control' | 'host' | 'hostRadius' | 'paint'>;
function hostAt(anchor: Rect, trigger: Element | null | undefined): Host | null {
  const control = controlAt(anchor, trigger);
  if (!control) return null;
  const paint = hostPaint(control);
  return { control, host: snapped(anchor), hostRadius: hostRadius(control), paint };
}

/**
 * A portaled, anchored (or point-positioned) frame: viewport-clamped, dismissed by outside
 * mousedown/scroll, blur, resize, or Escape via the overlay stack. `ContextMenu` and the
 * combobox popups are built on it. Under a control in the page it is one shape with that control
 * (./seam.tsx).
 */
export function Popover({
  at,
  anchor,
  width,
  align = 'end',
  side = 'below',
  gap = 4,
  beside = false,
  insideRef,
  onClose,
  onEscape,
  triggerRef,
  stays = false,
  from,
  surface,
  ref,
  className,
  style,
  children,
  ...rest
}: PopoverProps) {
  const measureRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [joint, setJoint] = useState<Joint | null>(null);
  /** The colours of the menu that this one comes out of the side of. */
  const [parentPaint, setParentPaint] = useState<Paint | null>(null);
  /** Looked for once an opening: while it is open its control has other colours. */
  const placed = useRef<Joint | null>(null);
  const found = useRef<{ anchor: Rect; host: Host | null } | null>(null);
  const scrollArmed = useRef(false);
  const height = useVisibleHeight();
  const id = useId();
  const floats = surface === undefined;
  useSurface(measureRef, floats ? ownSurface() : surface);

  useOverlayEntry('popover', onEscape ?? onClose);

  /** The control it was opened with. */
  const controlOf = useCallback(
    () => triggerRef?.current ?? found.current?.host?.control ?? null,
    [triggerRef],
  );

  /** It is at the end of the page, and the next stop is the one after its control. */
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    rest.onKeyDown?.(e);
    if (e.key !== 'Tab' || e.defaultPrevented || !(e.target instanceof Element)) return;
    const list = e.target.closest('[role="menu"], [role="listbox"]');
    const control = controlOf();
    if (!list || !measureRef.current?.contains(e.target) || !(control instanceof HTMLElement))
      return;
    // Before the browser looks for the next stop.
    control.focus();
    onClose();
  }

  function join(
    frame: HTMLElement,
    to: Rect,
    size: { width: number; height: number },
    viewport: { width: number; height: number },
  ): Joint | null {
    const isNew = found.current?.anchor !== to;
    if (isNew) found.current = { anchor: to, host: hostAt(to, triggerRef?.current) };
    const host = found.current?.host;
    if (!host) return null;
    // Its label or what is in it can change while its list is open.
    const now = host.control.getBoundingClientRect();
    if (!isNew && now.width > 0) host.host = snapped(now);
    const held = isNew ? undefined : placed.current?.side;
    const place = joinPopover(host.host, size, viewport, { align, side, held });
    const { borderTopLeftRadius, borderBottomRightRadius } = getComputedStyle(frame);
    const radius = Math.max(
      Number.parseFloat(borderTopLeftRadius) || 0,
      Number.parseFloat(borderBottomRightRadius) || 0,
    );
    const joined = place && { ...host, ...place, ...size, radius };
    placed.current = joined;
    return joined;
  }

  function ownSurface(): SurfaceSpec {
    if (joint) {
      const { control, side: at, paint } = joint;
      const toward = at === 'below' ? 'down' : 'up';
      const pours = { toward, paint, joined: () => control } as const;
      return {
        id: shapeOf(control),
        layer: 'pour',
        pours,
        stands: `${joint.y},${placeOf(joint.host)}`,
      };
    }
    const spec = {
      id: `popover:${id}`,
      layer: 'pour',
      // Moved without changing size, it would not be looked at again.
      shows: `${pos.x},${pos.y}`,
      from: () => {
        if (from) return from();
        if (at) return new DOMRect(at.x, at.y, 0, 0);
        if (!anchor) return null;
        const { left, top, right, bottom } = anchor;
        return new DOMRect(left, top, right - left, bottom - top);
      },
    } as const;
    if (!beside || !anchor || !parentPaint) return spec;
    const toward = pos.x >= anchor.right - 1 ? 'right' : 'left';
    const under = () => (insideRef?.current instanceof HTMLElement ? insideRef.current : null);
    return { ...spec, pours: { toward, paint: parentPaint, under } };
  }

  const mergedRef = useCallback(
    (node: HTMLDivElement | null) => {
      measureRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  // Deps read only the frame's WIDTH and HEIGHT — never its left/top — so setPos(prev => same
  // x/y ? prev : next) converges instead of oscillating against its own last position.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refs are read when it is placed; `at` is destructured to its primitive fields (at?.x, at?.y) so a fresh {x,y} literal each render does not re-run this.
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const size = { width: r.width, height: r.height };
      const viewport = { width: window.innerWidth, height };
      const joined =
        anchor && !at && !beside && floats && rest.role !== 'tooltip'
          ? join(el, anchor, size, viewport)
          : null;
      setJoint((prev) => (prev && joined && isSame(prev, joined) ? prev : joined));
      if (joined) return;
      const requested =
        at ??
        (beside
          ? besidePopover(anchor as Rect, size, viewport, gap)
          : anchorPopover(anchor as Rect, size, { align, side, gap }));
      const next = clampMenuPosition(requested, size, viewport);
      setPos((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
    };
    measure();
    // Re-run when the content's size changes (loading → list, font swap) without waiting for a
    // prop change.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (found.current?.host) ro.observe(found.current.host.control);
    return () => ro.disconnect();
  }, [at?.x, at?.y, anchor, width, align, side, gap, beside, height]);

  useLayoutEffect(() => {
    if (beside && insideRef?.current) setParentPaint(paintOf(insideRef.current));
  }, [beside, insideRef]);

  const worn = joint && controlRadius(joint);
  const { control, paint } = joint ?? {};
  useLayoutEffect(() => {
    if (control && paint && worn) return wearOpen(control, paint, worn);
  }, [control, paint, worn]);

  // A scroll event is delivered in the NEXT frame's scroll steps, which run before that frame's
  // rAF callbacks. So one whose scroll ended before this popover opened (the trigger scrolled into
  // view on the way to its click) still arrives after mount, and must not read as the anchor moving.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      scrollArmed.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    // A field's menu opened from in here is portaled after this frame, not inside it.
    const openedOver = (target: Node) => {
      const layer = target instanceof Element ? target.closest('.popover') : null;
      return Boolean(
        layer &&
          measureRef.current &&
          measureRef.current.compareDocumentPosition(layer) === Node.DOCUMENT_POSITION_FOLLOWING,
      );
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (measureRef.current?.contains(target) || insideRef?.current?.contains(target)) return;
      if (openedOver(target)) return;
      // Ignore mousedown on the registered trigger so its onClick can toggle correctly;
      // otherwise the dismiss here + the onClick reopen (close → open, not stay-closed).
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    // Capture-phase so a scroll in any container that moves the anchor dismisses, not just window
    // scroll — EXCEPT a scroll inside the frame's own overflow (tall popovers scroll
    // themselves), or it would dismiss the instant you drag its scrollbar. A scroll inside the
    // trigger doesn't move the trigger either: a text field scrolls its own text once it overflows.
    const onScroll = (e: Event) => {
      const target = e.target as Node;
      if (
        !scrollArmed.current ||
        measureRef.current?.contains(target) ||
        insideRef?.current?.contains(target) ||
        triggerRef?.current?.contains(target) ||
        openedOver(target)
      )
        return;
      // The app scrolls lists and terminals by itself: only what holds the control moves it.
      const control = controlOf() ?? (beside ? insideRef?.current : null);
      if (control && !target.contains(control)) return;
      onClose();
    };
    if (!stays) {
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('blur', onClose);
    }
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, triggerRef, insideRef, stays, beside, controlOf]);

  return createPortal(
    <div
      ref={mergedRef}
      className={`popover${className ? ` ${className}` : ''}`}
      data-joined={joint?.side}
      data-straight={joint?.straight || undefined}
      style={{
        left: (joint ?? pos).x,
        top: (joint ?? pos).y,
        minWidth: width,
        ...(parentPaint && inPaint(parentPaint)),
        ...style,
        ...(joint && frameStyle(joint)),
      }}
      {...rest}
      onKeyDown={onKeyDown}
    >
      {joint && <Seam joint={joint} />}
      {children}
    </div>,
    document.body,
  );
}
