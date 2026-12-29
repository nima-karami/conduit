import type { Region } from '@conduit/workspace/layout';
import type { ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Divider } from '../components/divider';
import { isPanelDragTarget } from '../drag-drop/drag-guard';
import { IconClose } from '../icons';
import { useSurface } from '../motion/surfaces';
import { sidePanel } from './editor-outline';

const LIMITS = { least: 180, most: 640 };
const range = () => LIMITS;

export interface DockHandlers {
  isOver: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}

/**
 * Frame around a movable side panel: a top bar that is itself the re-dock drag surface,
 * a divider on the center-facing edge, and drop-target behaviour. Width is driven
 * by `widthVar` (live on resize, committed at the end of a drag). A panel-move drag starts only
 * from the bar's empty background (see `isPanelDragTarget`), never from a control in it.
 */
export function PanelFrame({
  region,
  title,
  widthVar,
  width,
  standardWidth,
  edge,
  onWidthCommit,
  onClose,
  dock,
  reorderEdge,
  onPanelContextMenu,
  barless = false,
  compact = false,
  hidden,
  drawer,
  children,
  tabPanel,
}: {
  region: Region;
  title: string;
  widthVar: string; // e.g. '--left-w'
  /** The saved width `widthVar` holds, and the one a double click goes back to. */
  width: number;
  standardWidth: number;
  edge: 'left' | 'right'; // center-facing edge
  onWidthCommit: (width: number) => void;
  onClose?: () => void;
  dock: DockHandlers;
  reorderEdge?: 'before' | 'after';
  // Opens the panel show/hide menu. Bound at the panel root, so it must check
  // `e.defaultPrevented` to no-op when a child item menu already handled the event (B1).
  onPanelContextMenu?: (e: React.MouseEvent) => void;
  // No top drag-bar — the child owns its header band and is the panel-move drag surface
  // (via `moveGrip`, like DocTabs), so the header aligns with the center tab strip.
  barless?: boolean;
  compact?: boolean;
  hidden?: boolean;
  drawer?: 'sessions';
  children: ReactNode;
  tabPanel?: { id: string; labelledBy: string };
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSurface(ref, sidePanel(region));
  const [closing, setClosing] = useState(false);
  // Live through the CSS var alone, so a drag re-renders nothing but the divider.
  const show = (px: number) => document.documentElement.style.setProperty(widthVar, `${px}px`);
  const divider = !compact && (
    <Divider
      className="panel__divider"
      label={region === 'sessions' ? 'Resize the agents panel' : 'Resize the side panel'}
      grows={edge}
      value={width}
      standard={standardWidth}
      range={range}
      onChange={show}
      onCommit={onWidthCommit}
      onClose={onClose}
      onClosing={setClosing}
    />
  );

  const panel = (
    <div
      className={`panel panel--${region} ${dock.isOver ? 'panel--droptarget' : ''}`}
      ref={ref}
      style={{ width: `var(${widthVar})` }}
      onContextMenu={onPanelContextMenu}
      id={tabPanel?.id ?? (region === 'sessions' ? 'editor-agents' : undefined)}
      role={tabPanel && 'tabpanel'}
      aria-labelledby={tabPanel?.labelledBy}
      data-dock-region={region}
      data-edge={edge}
      data-compact-drawer={drawer}
      hidden={hidden}
      inert={hidden}
      data-reorder-edge={reorderEdge}
      data-shutting={closing || undefined}
    >
      {!barless && !compact && (
        <div
          className="panel__bar"
          role="group"
          draggable
          aria-label={`Move ${title} panel`}
          onDragStart={(e) => {
            if (!isPanelDragTarget(e.target as Element, e.currentTarget)) {
              e.preventDefault();
              return;
            }
            e.dataTransfer.effectAllowed = 'move';
            dock.onDragStart();
          }}
          onDragEnd={dock.onDragEnd}
        />
      )}
      <div className="panel__body">{children}</div>
      {closing && (
        <div className="panel__closing" role="status">
          <IconClose size={12} />
          Close
        </div>
      )}
    </div>
  );

  // Three places in every case, so that docking to the other side does not remount the panel.
  return (
    <>
      {edge === 'left' && divider}
      {panel}
      {edge === 'right' && divider}
    </>
  );
}
