import { type PointerEvent, type TouchEvent, useCallback, useEffect, useRef } from 'react';

const HOLD_MS = 500;
const SLOP_PX = 8;

/** iOS sends no `contextmenu` for a long press. `took` is true for the click that ends one. */
export function useLongPress() {
  const pressed = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(
    null,
  );
  const fired = useRef(false);
  const stop = useCallback(() => {
    if (pressed.current) clearTimeout(pressed.current.timer);
    pressed.current = null;
  }, []);
  useEffect(() => stop, [stop]);
  return {
    stop,
    start(e: PointerEvent, held: (at: { x: number; y: number }) => void) {
      stop();
      fired.current = false;
      if (e.pointerType !== 'touch') return;
      const at = { x: e.clientX, y: e.clientY };
      const timer = setTimeout(() => {
        fired.current = true;
        held(at);
      }, HOLD_MS);
      pressed.current = { ...at, timer };
    },
    move(e: PointerEvent) {
      const from = pressed.current;
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLOP_PX) stop();
    },
    /** The browser turns a lifted finger into a mouse press, which would close what `held` opened. */
    lift(e: TouchEvent) {
      if (fired.current) e.preventDefault();
    },
    took() {
      const was = fired.current;
      fired.current = false;
      return was;
    },
  };
}
