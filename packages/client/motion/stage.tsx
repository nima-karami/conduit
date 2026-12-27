import { type JSX, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { onDemand, useOnDemand } from '../on-demand';
import { isStarting, onStarted } from '../start/start';
import { motionAllowed, onMotionAllowedChange } from './allowed';
import './motion.css';

// The first load has a size limit, and nothing can move before the first page stands.
const code = onDemand(() => import('./engine'));

/** The canvases that draw the panels while they move. At rest it is empty. */
export function MotionStage(): JSX.Element | null {
  const allowed = useSyncExternalStore(onMotionAllowedChange, motionAllowed);
  // The entrance has the panels to itself.
  const starting = useSyncExternalStore(onStarted, isStarting);
  const idle = useIdle() && !starting;
  const engine = useOnDemand(code, allowed && idle);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!engine || !allowed || !idle || !host.current) return;
    return engine.startMotion(host.current);
  }, [engine, allowed, idle]);
  return <div ref={host} data-motion-stage aria-hidden="true" style={{ display: 'contents' }} />;
}

function useIdle(): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const ready = () => setIdle(true);
    if (typeof requestIdleCallback === 'undefined') {
      const timer = setTimeout(ready, 1000);
      return () => clearTimeout(timer);
    }
    const id = requestIdleCallback(ready);
    return () => cancelIdleCallback(id);
  }, []);
  return idle;
}
