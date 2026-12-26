import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from './allowed';
import { inSteps, play } from './frames';
import { Spring } from './piece';

const KICK = 380;
const MOST_DEG = 32;
const STILL = 1;

/** The element swings from its top, and dies down, whenever `count` rises. */
export function useSwing(element: RefObject<HTMLElement | null>, count: number): void {
  const before = useRef(count);
  const running = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const rose = count > before.current;
    before.current = count;
    const swung = element.current;
    if (!rose || !swung || !motionAllowed()) return;
    running.current?.();
    const spring = new Spring(0, 130, 4.4);
    spring.velocity = KICK;
    running.current = play(
      (seconds) => {
        inSteps(seconds, (part) => spring.step(part));
        const turn = Math.max(-MOST_DEG, Math.min(MOST_DEG, spring.value));
        swung.style.setProperty('rotate', `${turn.toFixed(2)}deg`);
        return spring.unrest > STILL;
      },
      () => swung.style.removeProperty('rotate'),
    );
  }, [element, count]);
  useLayoutEffect(() => () => running.current?.(), []);
}
