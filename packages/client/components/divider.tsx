import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { motionLevel } from '../motion/allowed';
import { inSteps, play } from '../motion/frames';
import { Spring } from '../motion/piece';
import {
  axisOf,
  type DividerBounds,
  draggedTo,
  type Grows,
  keyedTo,
  leanOf,
  spoken,
} from './divider-drag';
import './divider.css';

/** So that crossing a gap does not flash it. */
const HOVER_MS = 80;
/** A press that moves less than this is a click, not a drag. */
const SLOP_PX = 2;
/** How far from either end of the gap the light still has room. */
const INSET_PX = 24;

export interface DividerProps {
  label: string;
  grows: Grows;
  value: number;
  standard: number;
  /** Asked again at every press and key, because the room there is can change unannounced. */
  range: () => { least: number; most: number; unit?: number };
  format?: 'pixels' | 'percent';
  holdAt?: number;
  className?: string;
  /** While it moves. */
  onChange: (value: number) => void;
  /** Once, at the end. */
  onCommit: (value: number) => void;
  onClose?: () => void;
  onClosing?: (closing: boolean) => void;
}

interface Drag {
  pointerId: number;
  start: number;
  from: number;
  value: number;
  bounds: DividerBounds;
  moved: boolean;
  closing: boolean;
  unlisten: () => void;
}

/**
 * The gap between two things, dragged or keyed to size them. The owner keeps the size; this keeps
 * nothing. See docs/plans/2026-12-29-dividers.plan.md.
 */
export function Divider(props: DividerProps) {
  const { label, grows, value, format = 'pixels', className } = props;
  const axis = axisOf(grows);
  const ref = useRef<HTMLDivElement>(null);
  const grab = useRef<HTMLSpanElement>(null);
  // A drag outlives renders, and every ending must reach the owner's latest callbacks.
  const latest = useRef(props);
  latest.current = props;
  const drag = useRef<Drag | null>(null);
  const hover = useRef(0);
  const [live, setLive] = useState<number | null>(null);
  const light = useEdgeLight(ref, grab, axis);
  const boundsNow = (): DividerBounds => ({ unit: 1, ...latest.current.range() });
  const rounded = (size: number) => (latest.current.format === 'percent' ? size : Math.round(size));

  // An owner's `range` may measure the page, which is not there on the first render.
  const [, measureAgain] = useReducer((times: number) => times + 1, 0);
  useLayoutEffect(measureAgain, []);

  const end = (how: 'release' | 'lost' | 'cancel') => {
    const ended = drag.current;
    if (!ended) return;
    drag.current = null;
    ended.unlisten();
    delete document.documentElement.dataset.dividing;
    const element = ref.current;
    if (element?.hasPointerCapture?.(ended.pointerId))
      element.releasePointerCapture(ended.pointerId);
    light.set({ held: false, over: 0, near: !!element?.matches(':hover') });
    setLive(null);
    if (ended.closing) {
      element?.removeAttribute('data-closing');
      latest.current.onClosing?.(false);
    }
    if (!ended.moved) return;
    const { onChange, onCommit, onClose } = latest.current;
    if (how === 'cancel') onChange(ended.from);
    else if (how === 'release' && ended.closing && onClose) {
      onChange(ended.from);
      onClose();
    } else onCommit(ended.value);
  };
  const endRef = useRef(end);
  endRef.current = end;

  useEffect(
    () => () => {
      clearTimeout(hover.current);
      endRef.current('lost');
    },
    [],
  );

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    // Also keeps the focus where it was, in a terminal or an editor.
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    clearTimeout(hover.current);
    const onBlur = () => endRef.current('lost');
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      endRef.current('cancel');
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey, true);
    drag.current = {
      pointerId: e.pointerId,
      start: axis === 'x' ? e.clientX : e.clientY,
      from: latest.current.value,
      value: latest.current.value,
      bounds: boundsNow(),
      moved: false,
      closing: false,
      unlisten: () => {
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('keydown', onKey, true);
      },
    };
    document.documentElement.dataset.dividing = axis;
    light.point(e);
    light.set({ near: true, held: true });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    light.point(e);
    const current = drag.current;
    if (!current || e.pointerId !== current.pointerId) return;
    // The release happened where it could not reach us.
    if (e.buttons === 0) return end('lost');
    const moved = (axis === 'x' ? e.clientX : e.clientY) - current.start;
    if (!current.moved && Math.abs(moved) < SLOP_PX) return;
    current.moved = true;
    const next = draggedTo({
      from: current.from,
      moved,
      grows,
      bounds: current.bounds,
      holdAt: latest.current.holdAt,
      alt: e.altKey,
      closes: !!latest.current.onClose,
    });
    // The light leans the way the pointer pulls, which is not the way the value grows.
    light.set({ over: leanOf(next.over) * (grows === 'left' || grows === 'up' ? -1 : 1) });
    if (next.closing !== current.closing) {
      current.closing = next.closing;
      e.currentTarget.toggleAttribute('data-closing', next.closing);
      latest.current.onClosing?.(next.closing);
    }
    const size = rounded(next.value);
    if (size === current.value) return;
    current.value = size;
    setLive(size);
    latest.current.onChange(size);
  };

  const commit = (size: number) => {
    latest.current.onChange(size);
    latest.current.onCommit(size);
  };

  /** A second finger's end is not the drag's. */
  const endOf = (e: React.PointerEvent, how: 'release' | 'lost') => {
    if (e.pointerId === drag.current?.pointerId) end(how);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (drag.current || e.altKey || e.ctrlKey || e.metaKey) return;
    const next = keyedTo(e.key, e.shiftKey, {
      value: latest.current.value,
      standard: latest.current.standard,
      grows,
      bounds: boundsNow(),
    });
    if (!next) return;
    e.preventDefault();
    light.set({ focus: true });
    if (next.past !== 0) light.kick(next.past * (grows === 'left' || grows === 'up' ? -1 : 1));
    else commit(rounded(next.value));
  };

  const said = spoken(live ?? value, boundsNow(), format);

  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot be focused or dragged.
    <div
      ref={ref}
      className={`divider divider--${axis}${className ? ` ${className}` : ''}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={said.now}
      aria-valuemin={said.min}
      aria-valuemax={said.max}
      aria-valuetext={said.text}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endOf(e, 'release')}
      onPointerCancel={(e) => endOf(e, 'lost')}
      onLostPointerCapture={(e) => endOf(e, 'lost')}
      onPointerEnter={(e) => {
        light.point(e);
        clearTimeout(hover.current);
        hover.current = window.setTimeout(() => light.set({ near: true }), HOVER_MS);
      }}
      onPointerLeave={() => {
        clearTimeout(hover.current);
        if (!drag.current) light.set({ near: false });
      }}
      onDoubleClick={() => commit(rounded(latest.current.standard))}
      onFocus={(e) => {
        measureAgain();
        light.set({ focus: e.currentTarget.matches(':focus-visible') });
      }}
      onBlur={() => light.set({ focus: false })}
      onKeyDown={onKeyDown}
    >
      <span ref={grab} className="divider__grab" />
      <EdgeLines id={light.id} />
    </div>
  );
}

function EdgeLines({ id }: { id: string }) {
  return (
    <svg className="divider__light" aria-hidden="true">
      <linearGradient id={id} gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="var(--accent)" stopOpacity="0" />
        <stop offset="0.5" stopColor="var(--accent)" />
        <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
      </linearGradient>
      <path stroke={`url(#${id})`} />
      <path stroke={`url(#${id})`} />
    </svg>
  );
}

/** The two facing borders, lit near the pointer and leaning together. Draws only while it moves. */
function useEdgeLight(
  ref: React.RefObject<HTMLDivElement | null>,
  grab: React.RefObject<HTMLSpanElement | null>,
  axis: 'x' | 'y',
) {
  const id = `divider${useId().replace(/\W/g, '')}`;
  const [light] = useState(() => {
    const show = new Spring(0, 520, 40);
    const held = new Spring(0, 520, 34);
    const along = new Spring(0, 320, 30);
    const give = new Spring(0, 380, 18);
    const on = { near: false, held: false, focus: false };
    let at: number | null = null;
    let element: HTMLElement | null = null;
    let area: HTMLElement | null = null;
    let lies: 'x' | 'y' = 'x';
    let stop: (() => void) | null = null;

    const length = () => {
      const box = area?.getBoundingClientRect();
      return box ? (lies === 'x' ? box.height : box.width) : 0;
    };

    function draw() {
      if (!element || !area) return;
      const slot = element.getBoundingClientRect();
      const wide = area.getBoundingClientRect();
      const gap = lies === 'x' ? slot.width : slot.height;
      const pad = ((lies === 'x' ? wide.width : wide.height) - gap) / 2;
      const amount = Math.min(1, Math.max(0, show.value));
      const press = Math.min(1, Math.max(0, held.value));
      const reach = 60 + 70 * press;
      const pinch = (1.4 + 1.4 * held.value) * amount;
      const mid = along.value;
      const point = (u: number, v: number) =>
        lies === 'x' ? `${v - pad} ${u}` : `${u} ${v - pad}`;
      element.style.setProperty('--show', amount.toFixed(3));
      element.querySelectorAll('path').forEach((path, i) => {
        const side = i === 0 ? 1 : -1;
        // The borders belong to what they edge, so past a limit they give only a little.
        const base = (i === 0 ? pad - 0.5 : gap + pad + 0.5) + give.value * 0.25;
        const peak = base + side * pinch;
        path.setAttribute(
          'd',
          `M${point(mid - reach, base)}C${point(mid - reach / 2, base)} ${point(mid - reach / 3, peak)} ${point(mid, peak)}S${point(mid + reach / 2, base)} ${point(mid + reach, base)}`,
        );
      });
      const gradient = element.querySelector('linearGradient');
      gradient?.setAttribute('x1', String(lies === 'x' ? 0 : mid - reach));
      gradient?.setAttribute('y1', String(lies === 'x' ? mid - reach : 0));
      gradient?.setAttribute('x2', String(lies === 'x' ? 0 : mid + reach));
      gradient?.setAttribute('y2', String(lies === 'x' ? mid + reach : 0));
    }

    function aim() {
      const lit = on.near || on.held || on.focus;
      show.target = lit ? 1 : 0;
      held.target = on.held ? 1 : 0;
      if (!lit) return;
      const size = length();
      const spot = (on.held || on.near) && at !== null ? at : size / 2;
      along.target = Math.min(Math.max(INSET_PX, size - INSET_PX), Math.max(INSET_PX, spot));
      // Unseen, it has nowhere to come from.
      if (show.value === 0) along.set(along.target);
    }

    /** Reduced motion keeps the fades and drops the movement; motion off drops both. */
    function still() {
      const level = motionLevel();
      if (level === 'full') return;
      along.set(along.target);
      give.set(0);
      held.set(held.target);
      if (level === 'off') show.set(show.target);
    }

    function step(seconds: number) {
      still();
      let moving = false;
      for (const [spring, rest] of [
        [show, 0.02],
        [held, 0.02],
        [along, 0.5],
        [give, 0.5],
      ] as const) {
        if (spring.unrest < rest) spring.set(spring.target);
        else {
          inSteps(seconds, (part) => spring.step(part));
          moving = true;
        }
      }
      draw();
      return moving;
    }

    function wake() {
      aim();
      still();
      draw();
      const resting = [show, held, along, give].every((spring) => spring.unrest < 0.02);
      if (stop || resting) return;
      stop = play(step, () => {
        stop = null;
      });
    }

    return {
      attach(own: HTMLElement | null, wide: HTMLElement | null, direction: 'x' | 'y') {
        element = own;
        area = wide;
        lies = direction;
      },
      point(e: { clientX: number; clientY: number }) {
        const box = area?.getBoundingClientRect();
        if (!box) return;
        at = lies === 'x' ? e.clientY - box.top : e.clientX - box.left;
        if (on.near || on.held) wake();
      },
      set(change: Partial<typeof on> & { over?: number }) {
        const { over, ...flags } = change;
        Object.assign(on, flags);
        if (over !== undefined) give.target = over;
        for (const flag of ['near', 'held', 'focus'] as const)
          element?.toggleAttribute(`data-${flag}`, on[flag]);
        wake();
      },
      kick(direction: number) {
        give.velocity += direction * 260;
        wake();
      },
      stop: () => stop?.(),
    };
  });

  useLayoutEffect(() => {
    light.attach(ref.current, grab.current, axis);
    return () => light.stop();
  }, [light, ref, grab, axis]);

  return { ...light, id };
}
