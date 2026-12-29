import type { FileDiffDTO } from '@conduit/workspace/protocol';
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { Segmented } from '../components/segmented';
import { IconCheck, IconClose, IconPencil } from '../icons';
import { Waiting } from '../loading/loading';
import { usePanZoomStage } from '../use-pan-zoom-stage';
import { ImageZoomControls, rotatedNatural } from './image-stage';

type DiffMode = 'side-by-side' | 'swipe' | 'onion';

// See the image diff spec §5 for session-sticky mode selection.
let stickyMode: DiffMode = 'side-by-side';
const listeners = new Set<() => void>();
function setStickyMode(m: DiffMode) {
  stickyMode = m;
  for (const l of listeners) l();
}
function useDiffMode(): [DiffMode, (m: DiffMode) => void] {
  const mode = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => stickyMode,
    () => stickyMode,
  );
  return [mode, setStickyMode];
}

type ComparisonMode = DiffMode | 'ab';

const MODE_LABELS: Record<ComparisonMode, string> = {
  'side-by-side': 'Side by side',
  swipe: 'Swipe',
  onion: 'Onion',
  ab: 'A/B',
};

function StatusBadge({ status }: { status: 'modified' | 'added' | 'deleted' }) {
  const map = {
    added: { label: 'Added', cls: 'imgdiff__badge--added', icon: <IconCheck size={12} /> },
    deleted: { label: 'Deleted', cls: 'imgdiff__badge--deleted', icon: <IconClose size={12} /> },
    modified: {
      label: 'Modified',
      cls: 'imgdiff__badge--modified',
      icon: <IconPencil size={12} />,
    },
  } as const;
  const b = map[status];
  return (
    <span className={`imgdiff__badge ${b.cls}`}>
      {b.icon}
      {b.label}
    </span>
  );
}

type ImageSide = NonNullable<NonNullable<FileDiffDTO['image']>['head']>;
type Side = 'original' | 'changed';

interface MeasuredImage {
  src: string;
  size: { w: number; h: number } | null;
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function signed(value: number, format: (n: number) => string = String): string {
  const sign = value < 0 ? '−' : value > 0 ? '+' : '';
  return `${sign}${format(Math.abs(value))}`;
}

function inlineReview(stage: HTMLElement) {
  return !!stage.closest('.review__scroll');
}

export function ImageDiff({ doc }: { doc: FileDiffDTO }) {
  const image = doc.image;
  if (!image || (!image.head && !image.work) || image.overCap) {
    return (
      <div className="viewer__notice">
        {image?.overCap
          ? 'Image is larger than 25 MB — no preview.'
          : 'Could not read image — no preview.'}
      </div>
    );
  }
  const name = doc.path.replace(/\\/g, '/').split('/').pop() ?? doc.path;
  return <ImageComparison key={doc.path} image={image} name={name} />;
}

function SwipeDivider({
  position,
  stageRef,
  onChange,
}: {
  position: number;
  stageRef: RefObject<HTMLDivElement | null>;
  onChange: (position: number) => void;
}) {
  const value = Math.round(position);
  let valueText = `${value}%: Original left, Changed right`;
  if (position === 0) valueText = '0%: Showing Changed';
  if (position === 100) valueText = '100%: Showing Original';

  function move(clientX: number) {
    const bounds = stageRef.current?.getBoundingClientRect();
    if (bounds?.width) {
      onChange(Math.min(100, Math.max(0, ((clientX - bounds.left) / bounds.width) * 100)));
    }
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    move(event.clientX);
  }

  function drag(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.stopPropagation();
    move(event.clientX);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 1 : 5;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
        next = value - step;
        break;
      case 'ArrowRight':
        next = value + step;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = 100;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    onChange(Math.min(100, Math.max(0, next)));
  }

  return (
    <div
      className="imgdiff__divider"
      style={{ left: `${position}%` }}
      role="slider"
      tabIndex={0}
      aria-label="Swipe divider position"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-valuetext={valueText}
      onPointerDown={startDrag}
      onPointerMove={drag}
      onKeyDown={keyDown}
    />
  );
}

function ImageComparison({
  image,
  name,
}: {
  image: NonNullable<FileDiffDTO['image']>;
  name: string;
}) {
  const { head, work, status } = image;
  const [mode, setMode] = useDiffMode();
  const [ab, setAb] = useState(false);
  const [selected, setSelected] = useState<Side>('original');
  const [swipe, setSwipe] = useState(50);
  const [blend, setBlend] = useState(50);
  const [original, setOriginal] = useState<MeasuredImage>();
  const [changed, setChanged] = useState<MeasuredImage>();
  const [rotation, setRotation] = useState(0);

  const completeOriginal = original?.src === head?.dataUrl ? original : undefined;
  const completeChanged = changed?.src === work?.dataUrl ? changed : undefined;
  const originalSize = completeOriginal?.size;
  const changedSize = completeChanged?.size;
  const decoded = (!head || !!completeOriginal) && (!work || !!completeChanged);
  const natural = useMemo(
    () =>
      decoded
        ? {
            w: Math.max(originalSize?.w ?? 0, changedSize?.w ?? 0),
            h: Math.max(originalSize?.h ?? 0, changedSize?.h ?? 0),
          }
        : null,
    [decoded, originalSize, changedSize],
  );
  const loadError = decoded && ((head && !originalSize) || (work && !changedSize));
  const pair = !!head && !!work;
  const currentMode = pair && ab ? 'ab' : mode;
  const split = pair && currentMode === 'side-by-side';
  const wiping = pair && currentMode === 'swipe';
  const blending = pair && currentMode === 'onion';
  const flipping = currentMode === 'ab';
  const active = selected === 'original' ? 'Original' : 'Changed';
  const resetKey = useMemo(() => [head?.dataUrl, work?.dataUrl], [head?.dataUrl, work?.dataUrl]);
  const view = usePanZoomStage(natural ? rotatedNatural(natural, rotation) : null, {
    columns: split ? 2 : 1,
    resetKey,
    wheelRequiresModifier: inlineReview,
    onReset: () => setRotation(0),
  });

  function rotate() {
    setRotation((value) => (value + 90) % 360);
    view.setPan({ x: 0, y: 0 });
    view.setAnnounce('Rotated 90°');
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (flipping && event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setSelected((side) => (side === 'original' ? 'changed' : 'original'));
      return;
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      event.stopPropagation();
      rotate();
      return;
    }
    if (view.onCoreKeyDown(event)) event.stopPropagation();
  }

  function layer(side: Side, source: ImageSide, measured: MeasuredImage | undefined) {
    const isOriginal = side === 'original';
    const hidden = flipping
      ? selected !== side
      : blending && (isOriginal ? blend === 100 : blend === 0);
    const clipPath = wiping
      ? isOriginal
        ? `inset(0 ${100 - swipe}% 0 0)`
        : `inset(0 0 0 ${swipe}%)`
      : undefined;

    return (
      <div
        className="imgdiff__layer"
        data-side={side}
        hidden={hidden}
        style={{ clipPath, opacity: blending && !isOriginal ? blend / 100 : undefined }}
      >
        <div
          className="imgdiff__canvas"
          style={{
            width: natural?.w ?? 0,
            height: natural?.h ?? 0,
            transform: `translate(-50%, -50%) translate(${view.pan.x}px, ${view.pan.y}px) scale(${view.zoom}) rotate(${rotation}deg)`,
          }}
        >
          <img
            className={`imgstage__img${view.ready && !loadError ? ' imgstage__img--ready' : ''}`}
            src={source.dataUrl}
            alt=""
            width={measured?.size?.w ?? 0}
            height={measured?.size?.h ?? 0}
            draggable={false}
            style={{ imageRendering: view.zoom > 1 ? 'pixelated' : 'auto' }}
            onLoad={({ currentTarget }) => {
              const { naturalWidth: w, naturalHeight: h } = currentTarget;
              const next = { src: source.dataUrl, size: { w, h } };
              (isOriginal ? setOriginal : setChanged)(next);
            }}
            onError={() =>
              (isOriginal ? setOriginal : setChanged)({ src: source.dataUrl, size: null })
            }
          />
        </div>
        {wiping && (
          <span className={`imgdiff__wipe-${side}`} aria-hidden="true">
            {isOriginal ? 'Original' : 'Changed'}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="imgdiff">
      <div className="imgdiff__bar">
        <StatusBadge status={status} />
        {pair && (
          <Segmented
            size="small"
            label="Image diff mode"
            value={currentMode}
            options={(Object.keys(MODE_LABELS) as ComparisonMode[]).map((id) => ({
              id,
              label: MODE_LABELS[id],
            }))}
            onChange={(value) => {
              setAb(value === 'ab');
              if (value !== 'ab') setMode(value);
            }}
          />
        )}
        <ImageZoomControls
          className="imgdiff__zoom-controls"
          label={name}
          zoom={view.zoom}
          zoomIn={view.zoomIn}
          zoomOut={view.zoomOut}
          resetView={view.resetView}
          rotate={rotate}
          disabled={!view.ready || !!loadError}
        />
      </div>
      <div
        className={`imgdiff__sides${split ? ' imgdiff__sides--split' : ''}${flipping ? ' imgdiff__sides--toggle' : ''}`}
        role="group"
        aria-label={flipping ? 'Choose image version' : 'Image versions'}
      >
        {head && (
          <SideDetails
            name="Original"
            bytes={head.bytes}
            size={originalSize}
            pressed={selected === 'original'}
            select={flipping ? () => setSelected('original') : undefined}
          />
        )}
        {work && (
          <SideDetails
            name="Changed"
            bytes={work.bytes}
            size={changedSize}
            pressed={selected === 'changed'}
            select={flipping ? () => setSelected('changed') : undefined}
          />
        )}
      </div>
      <div
        ref={view.stageRef}
        className={`imgdiff__stage imgstage__stage${split ? ' imgdiff__stage--split' : ''}${view.pannable ? ' imgstage__stage--pannable' : ''}`}
        role={wiping ? 'group' : 'img'}
        aria-label={flipping ? `${active}: ${name}` : name}
        aria-keyshortcuts={flipping ? 'Space' : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        {...view.pointerHandlers}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.focus({ preventScroll: true });
          view.pointerHandlers.onPointerDown(event);
        }}
      >
        {head && layer('original', head, completeOriginal)}
        {work && layer('changed', work, completeChanged)}
        {!view.ready && !loadError && (
          <div className="imgdiff__wait">
            <Waiting kind="picture" label="Loading images" />
          </div>
        )}
        {loadError && <div className="viewer__notice">Could not render image.</div>}
        {wiping && <SwipeDivider position={swipe} stageRef={view.stageRef} onChange={setSwipe} />}
      </div>
      <div className="imgdiff__footer">
        <div className="imgdiff__delta">
          {originalSize && changedSize && head && work && (
            <>
              Change {signed(changedSize.w - originalSize.w)} ×{' '}
              {signed(changedSize.h - originalSize.h)} px ·{' '}
              {signed(work.bytes - head.bytes, fmtBytes)}
            </>
          )}
        </div>
        {blending && (
          <div className="imgdiff__rangerow">
            <span>Original</span>
            <input
              type="range"
              min={0}
              max={100}
              value={blend}
              aria-label="Blend original and changed"
              style={{ '--slider-fill': `${blend}%` } as React.CSSProperties}
              onChange={(event) => setBlend(event.currentTarget.valueAsNumber)}
            />
            <span>Changed</span>
          </div>
        )}
        {flipping && <span>Showing {active}</span>}
      </div>
      <div className="sr-only" aria-live="polite">
        {pair ? `Diff mode: ${MODE_LABELS[currentMode]}` : ''}
        {flipping ? `. Showing ${active}` : ''} {view.announce}
      </div>
    </div>
  );
}

function SideDetails({
  name,
  bytes,
  size,
  pressed,
  select,
}: {
  name: string;
  bytes: number;
  size: MeasuredImage['size'] | undefined;
  pressed: boolean;
  select?: () => void;
}) {
  const content = (
    <>
      <span className="imgdiff__side-name">{name}</span>
      <span>
        {size ? `${size.w} × ${size.h} px · ` : ''}
        {fmtBytes(bytes)}
      </span>
    </>
  );
  if (!select) return <div className="imgdiff__side">{content}</div>;
  return (
    <button
      type="button"
      className="imgdiff__side imgdiff__side--toggle"
      aria-label={name}
      aria-pressed={pressed}
      onClick={select}
    >
      {content}
    </button>
  );
}
