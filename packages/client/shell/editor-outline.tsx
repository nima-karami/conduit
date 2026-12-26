import type { Region } from '@conduit/workspace/layout';
import { useRef } from 'react';
import { groupPanel } from '../editor/group-surfaces';
import { type SurfaceSpec, useSurface } from '../motion/surfaces';

export const sidePanel = (region: Region): SurfaceSpec => ({
  id: region === 'sessions' ? 'left' : 'right',
  layer: 'page',
  home: 'main',
});
export const BOTTOM: SurfaceSpec = { id: 'bottom', layer: 'page', home: 'main' };

function Empty({
  surface,
  className,
  width,
}: {
  surface: SurfaceSpec;
  className: string;
  width?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useSurface(panel, surface);
  return (
    <div
      ref={panel}
      className={`panel editor-outline ${className}`}
      style={width ? { width } : undefined}
    >
      <div className="panel__body" />
    </div>
  );
}

/**
 * The Editor's panels at their places while its code is on its way, so that the page before becomes
 * them and no window is ever without panels.
 */
export function EditorOutline({
  sides,
  agent,
}: {
  /** In their order. The centre takes what the others leave. */
  sides: readonly { region: Region; widthVar: string }[];
  /** One is open: without one the centre has no panel. */
  agent: boolean;
}) {
  return sides.map(({ region, widthVar }) =>
    region === 'center' ? (
      <div key={region} className="centercol">
        {agent && (
          <>
            <Empty surface={groupPanel(1)} className="editor-outline__main" />
            <Empty surface={BOTTOM} className="editor-outline__bottom" />
          </>
        )}
      </div>
    ) : (
      <Empty
        key={region}
        surface={sidePanel(region)}
        className={`panel--${region}`}
        width={`var(${widthVar})`}
      />
    ),
  );
}
