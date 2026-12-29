import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

const CALM_MS = 60_000;
const FIRST_WAIT_MS = 1_000;

/** How long to wait before the next one: none, unless the last was a moment ago. */
export function nextWait(last: { at: number; wait: number } | null, now: number): number {
  if (!last || now - last.at >= CALM_MS) return 0;
  return Math.min(CALM_MS, Math.max(FIRST_WAIT_MS, last.wait * 2));
}

/**
 * Makes a broken terminal anew, as a reload of the window does. One that breaks again and again, on the same output,
 * is made anew ever more rarely, down to once a minute.
 */
export function useMadeAnew() {
  const [key, setKey] = useState(0);
  const [waits, setWaits] = useState(false);
  const going = useRef(false);
  const goesOn = useCallback(() => going.current, []);
  const started = useRef(false);
  const last = useRef<{ at: number; wait: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onBroken = useCallback(() => {
    const wait = nextWait(last.current, performance.now());
    if (wait > 0) setWaits(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      last.current = { at: performance.now(), wait };
      going.current = true;
      flushSync(() => {
        setKey((made) => made + 1);
        setWaits(false);
      });
      going.current = false;
    }, wait);
  }, []);
  return { key, again: key > 0, waits, onBroken, goesOn, started };
}
