import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusTargetRef } from '../editor/focus-targets';
import { IconRotate, IconZoomIn, IconZoomOut, IconZoomReset } from '../icons';
import { Loading } from '../loading/loading';
import { focusWithoutRing } from '../shell/dashboard-pointer-focus';
import { usePanZoomStage } from '../use-pan-zoom-stage';
import { zoomPercent } from './image-zoom';

export interface ImageMenuTrigger {
  image: HTMLImageElement;
  stage: HTMLDivElement;
  x: number;
  y: number;
  keyboard: boolean;
}

interface Natural {
  w: number;
  h: number;
}

/** Swap w/h for 90°/270° so pan/fit reason about the on-screen (rotated) bounds. */
export function rotatedNatural(n: Natural, rotation: number): Natural {
  return rotation % 180 === 0 ? n : { w: n.h, h: n.w };
}

/**
 * A zoomable / pannable / rotatable image surface. The zoom/pan/keyboard/pointer interaction is the
 * shared `usePanZoomStage` hook (also used by the Mermaid zoom overlay); this component
 * adds the image-specific parts: rotation, natural-size capture, and load errors. All
 * pointer actions have a keyboard pathway (Ctrl/Cmd +/-/0, arrows, R) per spec §7.
 */
export function ImageStage({
  src,
  label,
  caption,
  showControls = true,
  className,
  onNatural,
  onFailed,
  onImageMenu,
  focusKey,
}: {
  src: string;
  /** Accessible name for the image region (filename / "Original" / "Changed"). */
  label: string;
  /** Right-aligned footer text (dimensions · size). Zoom % is appended by the stage. */
  caption?: string;
  showControls?: boolean;
  className?: string;
  /** Fired once the image decodes with its natural pixel dimensions. */
  onNatural?: (dims: { w: number; h: number }) => void;
  /** Fired when it can't be decoded. */
  onFailed?: () => void;
  onImageMenu?: (trigger: ImageMenuTrigger) => void;
  focusKey?: string;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState<Natural | null>(null);
  const [rotation, setRotation] = useState(0);
  const [loadError, setLoadError] = useState(false);

  const rotNatural = natural ? rotatedNatural(natural, rotation) : null;

  const {
    ready,
    stageRef,
    zoom,
    pan,
    pannable,
    zoomIn,
    zoomOut,
    resetView,
    onCoreKeyDown,
    pointerHandlers,
    announce,
    setAnnounce,
    setPan,
  } = usePanZoomStage(rotNatural, { resetKey: src, onReset: () => setRotation(0) });
  const stageFocusRef = useFocusTargetRef(focusKey, stageRef);

  // Held in a ref so the decode below depends on `src` alone, as it claims to: an inline
  // lambda for onNatural would otherwise re-run it on every parent render, blanking
  // `natural` and making the image drop out and re-decode.
  const onNaturalRef = useRef(onNatural);
  const onFailedRef = useRef(onFailed);
  useEffect(() => {
    onNaturalRef.current = onNatural;
    onFailedRef.current = onFailed;
  });

  // Decode off-DOM first so the rendered <img> can carry its natural size from its very
  // first layout (spec §3 A4). Reading naturalWidth off the mounted element instead means
  // the browser lays the image out at whatever the source implies — full natural size for
  // a big raster, the container width for an intrinsic-size-less SVG — and paints that
  // before React can fit it (D7/D8).
  useEffect(() => {
    setRotation(0);
    setLoadError(false);
    setNatural(null);
    let alive = true;
    const probe = new Image();
    probe.onload = () => {
      if (!alive) return;
      const dims = { w: probe.naturalWidth, h: probe.naturalHeight };
      setNatural(dims);
      onNaturalRef.current?.(dims);
    };
    probe.onerror = () => {
      if (!alive) return;
      setLoadError(true);
      onFailedRef.current?.();
    };
    probe.src = src;
    return () => {
      alive = false;
    };
  }, [src]);

  const rotate = useCallback(() => {
    setRotation((r) => (r + 90) % 360);
    setPan({ x: 0, y: 0 });
    setAnnounce('Rotated 90°');
  }, [setPan, setAnnounce]);

  const menuAvailable = !!onImageMenu && ready && !!natural && !loadError;

  const openImageMenu = (stage: HTMLDivElement, x: number, y: number, keyboard: boolean) => {
    const image = imageRef.current;
    if (!onImageMenu || !menuAvailable || !image?.complete || !image.naturalWidth) return false;
    focusWithoutRing(stage, { preventScroll: true });
    onImageMenu({ image, stage, x, y, keyboard });
    return true;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      onImageMenu &&
      (e.key === 'ContextMenu' ||
        (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'F10'))
    ) {
      const { left, top } = e.currentTarget.getBoundingClientRect();
      if (openImageMenu(e.currentTarget, left, top, true)) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      rotate();
      return;
    }
    onCoreKeyDown(e);
  };

  // pixelated above 1× natural — pixel inspection is the point of zooming in (spec §5).
  const pixelated = zoom > 1;
  const footer = `${caption ? `${caption} · ` : ''}${zoomPercent(zoom)}`;

  return (
    <div className={`imgstage${className ? ` ${className}` : ''}`}>
      <div
        ref={stageFocusRef}
        className={`imgstage__stage${pannable ? ' imgstage__stage--pannable' : ''}`}
        role="img"
        aria-label={label}
        aria-keyshortcuts={menuAvailable ? 'Shift+F10 ContextMenu' : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        {...pointerHandlers}
        onPointerDown={(e) => {
          // Pointer capture would retarget a secondary click away from the image.
          if (!onImageMenu || e.button === 0) pointerHandlers.onPointerDown(e);
        }}
        onContextMenu={(e) => {
          // Windows can follow the keyboard shortcut with a contextmenu on the focused stage.
          const stageContext = menuAvailable && e.target === e.currentTarget;
          if (
            stageContext ||
            (e.target === imageRef.current &&
              openImageMenu(e.currentTarget, e.clientX, e.clientY, false))
          ) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {loadError ? (
          <div className="viewer__notice">Could not render image.</div>
        ) : (
          <Loading ready={natural !== null} kind="picture" label="Loading image">
            {natural && (
              <img
                ref={imageRef}
                src={src}
                alt=""
                width={natural.w}
                height={natural.h}
                draggable={false}
                className={`imgstage__img${ready ? ' imgstage__img--ready' : ''}`}
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
                  imageRendering: pixelated ? 'pixelated' : 'auto',
                }}
                onError={() => setLoadError(true)}
              />
            )}
          </Loading>
        )}
      </div>
      {showControls && !loadError && (
        <ImageZoomControls
          className="imgstage__controls"
          label={label}
          zoom={zoom}
          zoomIn={zoomIn}
          zoomOut={zoomOut}
          resetView={resetView}
          rotate={rotate}
        />
      )}
      {caption !== undefined && !loadError && <div className="imgstage__caption">{footer}</div>}
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>
    </div>
  );
}

export function ImageZoomControls({
  className,
  label,
  zoom,
  zoomIn,
  zoomOut,
  resetView,
  rotate,
  disabled,
}: {
  className: string;
  label: string;
  zoom: number;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  rotate: () => void;
  disabled?: boolean;
}) {
  return (
    <div className={className} role="toolbar" aria-label={`Image controls: ${label}`}>
      <button
        type="button"
        className="iconbtn iconbtn--sm imgstage__btn"
        disabled={disabled}
        aria-label="Zoom out"
        title="Zoom out"
        onClick={zoomOut}
      >
        <IconZoomOut size={14} />
      </button>
      <span className="imgstage__zoom" aria-hidden="true">
        {zoomPercent(zoom)}
      </span>
      <button
        type="button"
        className="iconbtn iconbtn--sm imgstage__btn"
        disabled={disabled}
        aria-label="Zoom in"
        title="Zoom in"
        onClick={zoomIn}
      >
        <IconZoomIn size={14} />
      </button>
      <button
        type="button"
        className="iconbtn iconbtn--sm imgstage__btn"
        disabled={disabled}
        aria-label="Reset zoom to fit"
        title="Reset zoom to fit"
        onClick={resetView}
      >
        <IconZoomReset size={14} />
      </button>
      <button
        type="button"
        className="iconbtn iconbtn--sm imgstage__btn"
        disabled={disabled}
        aria-label="Rotate 90 degrees"
        title="Rotate 90 degrees"
        onClick={rotate}
      >
        <IconRotate size={14} />
      </button>
    </div>
  );
}
