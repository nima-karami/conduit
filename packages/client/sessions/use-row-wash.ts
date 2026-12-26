import type { AgentState } from '@conduit/workspace/sidebar-state';
import { type RefObject, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from '../motion/allowed';
import { inSteps, play } from '../motion/frames';
import { Spring } from '../motion/piece';

const STRENGTH = 0.17;
/** Seconds after which the light goes: a needing row keeps its own tint from there on. */
const HOLD_S = 1.25;
const FADE_PER_S = 1.6;

/** A light crosses the row once, as its agent starts to need the person or finishes. */
export function useRowWash(row: RefObject<HTMLElement | null>, state: AgentState): void {
  const last = useRef(state);
  const stop = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (last.current === state) return;
    last.current = state;
    stop.current?.();
    const element = row.current;
    if (!element || (state !== 'blocked' && state !== 'done')) return;
    if (typeof matchMedia !== 'function' || !motionAllowed()) return;
    const width = element.clientWidth;
    const light = document.createElement('span');
    light.className = 'session__wash';
    light.setAttribute('aria-hidden', 'true');
    light.style.color = state === 'blocked' ? 'var(--amber)' : 'var(--green)';
    element.append(light);
    const reach = state === 'blocked' ? new Spring(24, 120, 15) : new Spring(24, 90, 17);
    reach.target = width;
    let age = 0;
    let strength = 0;
    stop.current = play(
      (seconds) => {
        age += seconds;
        inSteps(seconds, (part) => reach.step(part));
        const left = Math.min(1, Math.max(0, 1 - (age - HOLD_S) * FADE_PER_S));
        strength += (STRENGTH * left - strength) * (1 - Math.exp(-seconds * 12));
        light.style.width = `${Math.min(width, Math.max(0, reach.value)).toFixed(1)}px`;
        light.style.opacity = strength.toFixed(3);
        return left > 0 || strength > 0.005;
      },
      () => {
        light.remove();
        stop.current = null;
      },
    );
  }, [row, state]);
  useLayoutEffect(() => () => stop.current?.(), []);
}
