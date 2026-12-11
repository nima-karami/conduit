import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BUTTON_STEP,
  canPan,
  clampPan,
  clampZoom,
  fitScale,
  maxScaleForEdge,
  panToKeepPointer,
  stepZoom,
  WHEEL_STEP,
  zoomPercent,
} from './image-zoom';

// Arrow-key pan step (CSS px per keypress) when zoomed in.
const PAN_KEY_STEP = 48;

interface Size {
  w: number;
  h: number;
}

/**
 * Shared zoom/pan/fit state machine for a centered, transformable surface — used by
 * both the image viewer (`ImageStage`, over an `<img>`) and the Mermaid zoom overlay
 * (over an SVG). The pure geometry lives in `image-zoom.ts`; this hook is the React
 * orchestration above it (pane measurement, snap-to-fit, wheel/keyboard/pointer-drag),
 * so the interaction layer exists once instead of being copied per surface.
 *
 * `natural` is the content's intrinsic size already adjusted for any rotation by the
 * caller (null until known). `resetKey` resets zoom/pan when it changes (e.g. a new
 * image src); `onReset` runs inside reset-to-fit so a caller can clear extra view
 * state (e.g. rotation). `columns` splits a comparison surface into equal viewports
 * driven by the same state.
 * `allowUpscale` lets "fit" scale content UP (the vector overlay; never raster).
 *
 * Ordering matters: measurement and snap-to-fit are LAYOUT effects so the fitted zoom
 * is in the DOM before the browser paints (spec §3 A1) — a post-paint effect is what
 * made an oversized image paint at natural size and animate down. `ready` then flips a
 * frame later so the correctly-sized content fades in instead of appearing (A2).
 */
export function usePanZoomStage(
  natural: Size | null,
  opts: {
    resetKey?: unknown;
    onReset?: () => void;
    columns?: 1 | 2;
    fitColumns?: 1 | 2;
    wheelRequiresModifier?: (stage: HTMLElement) => boolean;
    allowUpscale?: boolean;
  } = {},
) {
  const {
    resetKey,
    onReset,
    columns = 1,
    fitColumns = columns,
    wheelRequiresModifier,
    allowUpscale = false,
  } = opts;
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const pane = useMemo(() => ({ w: stageSize.w / columns, h: stageSize.h }), [stageSize, columns]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [userZoomed, setUserZoomed] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [ready, setReady] = useState(false);

  const hasSize = !!natural && natural.w > 0 && natural.h > 0 && pane.w > 0 && pane.h > 0;
  const fit = hasSize
    ? fitScale(natural, { w: stageSize.w / fitColumns, h: stageSize.h }, { allowUpscale })
    : 1;
  // A requested zoom whose box would blow past the browser's surface limit is reduced
  // here, so `zoom` is always the APPLIED scale — the readout can never claim a size the
  // box did not take (spec §3 B5), and pan bounds stay keyed to the rendered box.
  const edgeCap = natural ? maxScaleForEdge(natural) : Number.POSITIVE_INFINITY;

  // Reset the view when the content identity changes (image src; the overlay mounts
  // fresh per open and omits this).
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the reset trigger
  useLayoutEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setUserZoomed(false);
    setReady(false);
  }, [resetKey]);

  // Track the stage size for fit + pan bounds.
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Snap to fit until the user manually zooms (and re-snap on resize/rotate). `resetKey`
  // is a dependency for the same reason `ready` needs it below: the reset above writes
  // zoom 1, and content that survives the reset moves none of the other dependencies, so
  // without it the stage would sit at 100% with no path back to fit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey re-arms the snap
  useLayoutEffect(() => {
    if (userZoomed || !hasSize) return;
    setZoom(Math.min(fit, edgeCap));
    setPan({ x: 0, y: 0 });
  }, [fit, edgeCap, userZoomed, hasSize, resetKey]);

  // Passive on purpose: it runs after the fitted frame is on screen, so the fade starts
  // from a painted, correctly-sized-but-transparent element rather than being skipped.
  // `resetKey` is a dependency because the reset above clears `ready`: keyed on `hasSize`
  // alone this is a one-way latch, and a consumer whose content survives the reset (same
  // `natural`, or a same-sized replacement) would never see it set again — controls and
  // caption over a permanently `opacity: 0` stage.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey re-arms the gate
  useEffect(() => {
    setReady(hasSize);
  }, [hasSize, resetKey]);

  const applyZoom = useCallback(
    (next: number, keepPointer?: { x: number; y: number }) => {
      if (!hasSize || !natural) return;
      const clamped = Math.min(clampZoom(next, fit, { allowUpscale }), edgeCap);
      setUserZoomed(true);
      setZoom(clamped);
      setPan((p) => {
        const repositioned = keepPointer ? panToKeepPointer(p, keepPointer, zoom, clamped) : p;
        return clampPan(repositioned, natural, pane, clamped);
      });
      setAnnounce(`Zoom ${zoomPercent(clamped)}`);
    },
    [hasSize, natural, fit, edgeCap, allowUpscale, pane, zoom],
  );

  const resetView = useCallback(() => {
    onReset?.();
    setUserZoomed(false);
    setPan({ x: 0, y: 0 });
    if (hasSize) {
      const fitted = Math.min(fit, edgeCap);
      setZoom(fitted);
      setAnnounce(`Zoom ${zoomPercent(fitted)} (fit)`);
    }
  }, [hasSize, fit, edgeCap, onReset]);

  const panBy = useCallback(
    (dx: number, dy: number) => {
      if (!hasSize || !natural) return;
      setPan((p) => clampPan({ x: p.x + dx, y: p.y + dy }, natural, pane, zoom));
    },
    [hasSize, natural, pane, zoom],
  );

  // Button-step zoom (coarse) — convenience so callers don't re-derive stepZoom/fit.
  const zoomIn = useCallback(
    () => applyZoom(stepZoom(zoom, 1, BUTTON_STEP, fit, { allowUpscale })),
    [applyZoom, zoom, fit, allowUpscale],
  );
  const zoomOut = useCallback(
    () => applyZoom(stepZoom(zoom, -1, BUTTON_STEP, fit, { allowUpscale })),
    [applyZoom, zoom, fit, allowUpscale],
  );

  // Bound natively rather than through React's `onWheel` prop: React registers `wheel`
  // as a PASSIVE listener, so the preventDefault() below would be discarded and the
  // gesture would also scroll an ancestor (spec §3 A5).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!hasSize || (wheelRequiresModifier?.(el) && !e.ctrlKey && !e.metaKey)) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const rect = el.getBoundingClientRect();
      const width = rect.width / columns;
      const x = Math.min(Math.max(e.clientX - rect.left, 0), rect.width);
      const column = Math.min(Math.floor(x / width), columns - 1);
      const pointer = {
        x: x - (column + 0.5) * width,
        y: e.clientY - rect.top - rect.height / 2,
      };
      applyZoom(stepZoom(zoom, dir, WHEEL_STEP, fit, { allowUpscale }), pointer);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyZoom, zoom, fit, hasSize, allowUpscale, columns, wheelRequiresModifier]);

  /** Handle the shared keys (Ctrl/Cmd +/-/0, arrow-pan). Returns true if it consumed
   *  the event so a caller can add its own keys (rotate, Esc) around it. */
  const onCoreKeyDown = useCallback(
    (e: React.KeyboardEvent): boolean => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        applyZoom(stepZoom(zoom, 1, BUTTON_STEP, fit, { allowUpscale }));
        return true;
      }
      if (mod && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        applyZoom(stepZoom(zoom, -1, BUTTON_STEP, fit, { allowUpscale }));
        return true;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        resetView();
        return true;
      }
      if (!hasSize || !natural || !canPan(natural, pane, zoom)) return false;
      const arrows: Record<string, [number, number]> = {
        ArrowLeft: [PAN_KEY_STEP, 0],
        ArrowRight: [-PAN_KEY_STEP, 0],
        ArrowUp: [0, PAN_KEY_STEP],
        ArrowDown: [0, -PAN_KEY_STEP],
      };
      const delta = arrows[e.key];
      if (delta) {
        e.preventDefault();
        panBy(delta[0], delta[1]);
        return true;
      }
      return false;
    },
    [applyZoom, resetView, panBy, zoom, fit, allowUpscale, hasSize, natural, pane],
  );

  const dragRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const pannable = hasSize && natural ? canPan(natural, pane, zoom) : false;
  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!pannable) return;
      dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [pannable],
  );
  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d || d.id !== e.pointerId) return;
      panBy(e.clientX - d.x, e.clientY - d.y);
      dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    [panBy],
  );
  const endDrag = useCallback((e: React.PointerEvent) => {
    if (dragRef.current?.id === e.pointerId) dragRef.current = null;
  }, []);

  return {
    ready,
    stageRef,
    zoom,
    pan,
    pannable,
    zoomIn,
    zoomOut,
    resetView,
    onCoreKeyDown,
    pointerHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
    },
    announce,
    setAnnounce,
    setPan,
  };
}
