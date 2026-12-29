import { type CSSProperties, type JSX, useEffect, useLayoutEffect, useRef } from 'react';
import { onDemand, useOnDemand } from '../on-demand';
import { hasScene, type SceneThemeId, stillName } from './scene';
import type { SceneHandle, SceneProps } from './scene-host';

// Only themes with a scene pay for it.
const host = onDemand(() => import('./scene-host'));

const GROUND: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: -1,
  overflow: 'hidden',
  pointerEvents: 'none',
};

export function SceneGround(props: {
  themeId: string;
  options: Record<string, string>;
}): JSX.Element | null {
  const { themeId, options } = props;
  if (!hasScene(themeId)) return null;
  return <Ground key={themeId} themeId={themeId} options={options} />;
}

function Ground({ themeId, options }: SceneProps & { themeId: SceneThemeId }) {
  const loaded = useOnDemand(host, true);
  const ground = useRef<HTMLDivElement>(null);
  const scene = useRef<SceneHandle | null>(null);
  const latest = useRef<SceneProps>({ options });

  useLayoutEffect(() => {
    latest.current = { options };
    scene.current?.update(latest.current);
  }, [options]);

  useEffect(() => {
    if (!loaded || !ground.current) return;
    const handle = loaded.mountScene(ground.current, themeId, latest.current);
    scene.current = handle;
    return () => {
      scene.current = null;
      handle.dispose();
    };
  }, [loaded, themeId]);

  return <div ref={ground} aria-hidden="true" data-still={stillName(options)} style={GROUND} />;
}
