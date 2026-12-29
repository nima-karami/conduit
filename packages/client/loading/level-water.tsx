import { type JSX, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useOnDemand } from '../on-demand';
import type { Share } from './arrival';
import { drawing, useSince } from './loading';
import './level-water.css';

function Surface({ share, onGone }: { share: Share | undefined; onGone: () => void }) {
  const host = useRef<HTMLSpanElement>(null);
  const code = useOnDemand(drawing, true);
  const since = useSince();
  const level = useRef<ReturnType<NonNullable<typeof code>['createLevel']>>(null);
  useLayoutEffect(() => {
    if (!code || !host.current) return;
    level.current = code.createLevel(host.current, since);
    return () => {
      level.current?.remove();
      level.current = null;
    };
  }, [code, since]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `code` arriving is what makes the level
  useLayoutEffect(() => {
    if (share !== undefined) level.current?.set(share);
    else if (level.current) level.current.finish(onGone);
    else onGone();
  }, [code, share, onGone]);
  return <span ref={host} className="level-water" aria-hidden="true" />;
}

/** The water behind a bar or a heading while something of it loads. `share` undefined: nothing
    does, and the water that was there leaves and takes itself out of the page. */
export function LevelWater({ share }: { share: Share | undefined }): JSX.Element | null {
  const waiting = share !== undefined;
  const [held, setHeld] = useState(waiting);
  if (waiting && !held) setHeld(true);
  const gone = useCallback(() => setHeld(false), []);
  return held ? <Surface share={share} onGone={gone} /> : null;
}
