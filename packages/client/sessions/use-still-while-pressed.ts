import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Keeps a list as it was while the mouse or a finger is down on it. The browser drops the click of
 * a row that moves between press and release, and agents move rows whenever their state changes.
 */
export function useStillWhilePressed<T>(latest: T): {
  shown: T;
  onPointerDown: () => void;
  pressed: boolean;
} {
  const [held, setHeld] = useState<{ value: T } | null>(null);
  const current = useRef(latest);
  current.current = held ? held.value : latest;
  const pressed = held !== null;

  useEffect(() => {
    if (!pressed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The click comes after `pointerup`, in the same task, and has to find its row in place.
    const release = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setHeld(null));
    };
    // The release itself can be lost, outside the window for one.
    const moved = (e: PointerEvent) => {
      if (e.buttons === 0) release();
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);
    window.addEventListener('pointermove', moved, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', release);
      window.removeEventListener('pointermove', moved, true);
    };
  }, [pressed]);

  const onPointerDown = useCallback(() => setHeld({ value: current.current }), []);
  return { shown: current.current, onPointerDown, pressed };
}
