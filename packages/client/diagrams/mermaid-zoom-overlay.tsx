import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { IconClose, IconDownload, IconZoomIn, IconZoomOut, IconZoomReset } from '../icons';
import { zoomPercent } from '../images/image-zoom';
import { focusWithoutRing } from '../shell/dashboard-pointer-focus';
import { normalizeSvgForZoom } from '../svg-normalize';
import { type Size, svgViewBoxSize } from '../svg-viewbox';
import { usePanZoomStage } from '../use-pan-zoom-stage';
import { diagramFilename, download, svgToBlob, svgToPngBlob } from './mermaid-export';

/** Anything the browser can put keyboard focus on inside the dialog, in DOM order. */
const FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]';

/**
 * Fullscreen zoom/pan viewer for a rendered Mermaid SVG. The SVG string is the same
 * one MermaidDiagram already injects under securityLevel:'strict' — no new injection
 * surface. The zoom/pan interaction is the shared `usePanZoomStage` hook (same one the
 * image viewer uses); this component only adds the modal chrome: backdrop, Esc-to-close,
 * focus + scroll-lock, and the SVG sizing.
 */
export function MermaidZoomOverlay({ svgHtml, onClose }: { svgHtml: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<Size>({ w: 0, h: 0 });
  const zoomableSvg = useMemo(() => normalizeSvgForZoom(svgHtml), [svgHtml]);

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
  } = usePanZoomStage(natural.w > 0 ? natural : null, { allowUpscale: true });

  // Read the diagram's intrinsic size from its viewBox once injected; fall back to the
  // rendered bounding box when the viewBox is absent/malformed.
  useLayoutEffect(() => {
    const svg = contentRef.current?.querySelector('svg');
    if (!svg) return;
    let size = svgViewBoxSize(svg.getAttribute('viewBox'));
    if (size.w === 0) {
      const r = svg.getBoundingClientRect();
      size = { w: r.width || 1, h: r.height || 1 };
    }
    setNatural(size);
  }, []);

  // Lock body scroll while open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Move focus into the dialog on open so keyboard control works immediately.
  useEffect(() => {
    if (stageRef.current) focusWithoutRing(stageRef.current);
  }, [stageRef]);

  // aria-modal="true" only tells AT the rest of the page is inert; Tab still walks out of
  // it, so the dialog wraps focus itself (spec §3 B4). Esc and Close remain the exits.
  const onDialogKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (items.length === 0) return;
    const edge = e.shiftKey ? items[0] : items[items.length - 1];
    if (document.activeElement !== edge) return;
    e.preventDefault();
    (e.shiftKey ? items[items.length - 1] : items[0]).focus();
  };

  const exportSvg = () => download(svgToBlob(svgHtml), diagramFilename('svg'));
  const exportPng = () => {
    // A raster failure (bad SVG, no canvas context) shouldn't crash the overlay — the
    // download simply doesn't happen; the error is logged for diagnosis.
    svgToPngBlob(svgHtml)
      .then((blob) => download(blob, diagramFilename('png')))
      .catch((err) => console.error('mermaid PNG export failed', err));
  };

  return (
    // Backdrop-click close is an enhancement; Esc (via the overlay stack) + the close
    // button are the keyboard paths. (a11y lint group is disabled repo-wide.)
    <ModalLayer pops backdropClass="mermaid-zoom__backdrop" onDismiss={onClose}>
      <div
        ref={dialogRef}
        className="mermaid-zoom"
        role="dialog"
        aria-modal="true"
        aria-label="Diagram viewer"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onDialogKeyDown}
      >
        <div
          ref={stageRef}
          className={`mermaid-zoom__stage${pannable ? ' mermaid-zoom__stage--pannable' : ''}`}
          tabIndex={0}
          onKeyDown={onCoreKeyDown}
          {...pointerHandlers}
        >
          <div
            ref={contentRef}
            className={`mermaid-zoom__content${ready ? ' mermaid-zoom__content--ready' : ''}`}
            style={{
              width: natural.w ? natural.w * zoom : undefined,
              height: natural.h ? natural.h * zoom : undefined,
              transform: `translate(${pan.x}px, ${pan.y}px)`,
            }}
            // Same strict-mode SVG string MermaidDiagram already renders, minus the root
            // tag's own sizing so it can fill the zoomed box (see svg-normalize.ts).
            // biome-ignore lint/security/noDangerouslySetInnerHtml: mermaid SVG under securityLevel:'strict'
            dangerouslySetInnerHTML={{ __html: zoomableSvg }}
          />
        </div>
        <div className="mermaid-zoom__controls" role="toolbar" aria-label="Diagram controls">
          <button
            type="button"
            className="iconbtn mermaid-zoom__btn"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={zoomOut}
          >
            <IconZoomOut size={15} />
          </button>
          <span className="mermaid-zoom__pct" aria-hidden="true">
            {zoomPercent(zoom)}
          </span>
          <button
            type="button"
            className="iconbtn mermaid-zoom__btn"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={zoomIn}
          >
            <IconZoomIn size={15} />
          </button>
          <button
            type="button"
            className="iconbtn mermaid-zoom__btn"
            aria-label="Reset zoom to fit"
            title="Reset zoom to fit"
            onClick={resetView}
          >
            <IconZoomReset size={15} />
          </button>
          <button
            type="button"
            className="iconbtn mermaid-zoom__btn mermaid-zoom__btn--labeled"
            aria-label="Export as SVG"
            title="Export as SVG"
            onClick={exportSvg}
          >
            <IconDownload size={15} />
            <span aria-hidden="true">SVG</span>
          </button>
          <button
            type="button"
            className="iconbtn mermaid-zoom__btn mermaid-zoom__btn--labeled"
            aria-label="Export as PNG"
            title="Export as PNG"
            onClick={exportPng}
          >
            <IconDownload size={15} />
            <span aria-hidden="true">PNG</span>
          </button>
          <button
            type="button"
            className="iconbtn mermaid-zoom__btn"
            aria-label="Close diagram viewer"
            title="Close diagram viewer"
            onClick={onClose}
          >
            <IconClose size={15} />
          </button>
        </div>
        <div className="sr-only" aria-live="polite">
          {announce}
        </div>
      </div>
    </ModalLayer>
  );
}
