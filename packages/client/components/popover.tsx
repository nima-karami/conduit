import type { HTMLAttributes, ReactNode, Ref, RefObject } from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type SurfaceSpec, useSurface } from '../motion/surfaces';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { useVisibleHeight } from '../shell/phone-viewport';
import {
  anchorPopover,
  besidePopover,
  clampMenuPosition,
  type PopoverAlign,
  type PopoverSide,
  type Rect,
} from '../workbench/menu-position';
import type { Origin } from './surface-origin';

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

/**
 * A portaled, anchored (or point-positioned) frame: viewport-clamped, dismissed by outside
 * mousedown/scroll, blur, resize, or Escape via the overlay stack. `ContextMenu` and the
 * combobox popups are built on it.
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
  const scrollArmed = useRef(false);
  const height = useVisibleHeight();
  const id = useId();
  useSurface(
    measureRef,
    surface !== undefined
      ? surface
      : {
          id: `popover:${id}`,
          layer: 'menu',
          // Moved without changing size, it would not be looked at again.
          shows: `${pos.x},${pos.y}`,
          from: () => {
            if (from) return from();
            if (at) return new DOMRect(at.x, at.y, 0, 0);
            if (!anchor) return null;
            const { left, top, right, bottom } = anchor;
            return new DOMRect(left, top, right - left, bottom - top);
          },
        },
  );

  useOverlayEntry('popover', onEscape ?? onClose);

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
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` is destructured to its primitive fields (at?.x, at?.y) so a fresh {x,y} literal each render does not re-run this.
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const size = { width: r.width, height: r.height };
      const viewport = { width: window.innerWidth, height };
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
    return () => ro.disconnect();
  }, [at?.x, at?.y, anchor, width, align, side, gap, beside, height]);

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
    // Capture-phase so a scroll in ANY container (anchor moved) dismisses, not just window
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
  }, [onClose, triggerRef, insideRef, stays]);

  return createPortal(
    <div
      ref={mergedRef}
      className={`popover${className ? ` ${className}` : ''}`}
      style={{ left: pos.x, top: pos.y, minWidth: width, ...style }}
      {...rest}
    >
      {children}
    </div>,
    document.body,
  );
}
