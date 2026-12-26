import { type CSSProperties, type JSX, useEffect, useLayoutEffect, useRef } from 'react';
import { onDemand, useOnDemand } from '../on-demand';
import { hasScene, type SceneThemeId } from './scene';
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
  reduceMotion: boolean;
}): JSX.Element | null {
  const { themeId, options, reduceMotion } = props;
  if (!hasScene(themeId)) return null;
  return <Ground key={themeId} themeId={themeId} options={options} reduceMotion={reduceMotion} />;
}

function Ground({ themeId, options, reduceMotion }: SceneProps & { themeId: SceneThemeId }) {
  const loaded = useOnDemand(host, true);
  const ground = useRef<HTMLDivElement>(null);
  const scene = useRef<SceneHandle | null>(null);
  const latest = useRef<SceneProps>({ options, reduceMotion });

  useLayoutEffect(() => {
    latest.current = { options, reduceMotion };
    scene.current?.update(latest.current);
  }, [options, reduceMotion]);

  useEffect(() => {
    if (!loaded || !ground.current) return;
    const handle = loaded.mountScene(ground.current, themeId, latest.current);
    scene.current = handle;
    return () => {
      scene.current = null;
      handle.dispose();
    };
  }, [loaded, themeId]);

  return <div ref={ground} aria-hidden="true" style={GROUND} />;
}
