import { subscribe, subscribeLeft } from './bridge';
import { recordLoads } from './load-times';
import { createLoads } from './loads';
import { log } from './log';

/** Between a click and what it renders. */
const PRESS_MS = 500;

/** Writes how long what a person opens takes to be on screen. */
export function installLoads(): void {
  let pressedAt = Number.NEGATIVE_INFINITY;
  const loads = createLoads({
    now: () => performance.now(),
    wall: Date.now,
    hidden: () => document.visibilityState === 'hidden',
    pressed: () => (performance.now() - pressedAt < PRESS_MS ? pressedAt : null),
    painted: (run) => requestAnimationFrame(() => setTimeout(run)),
    write: (level, message, data, trace) =>
      message === 'opened'
        ? log[level]('load', 'opened', data, trace)
        : log.info('load', 'abandoned', data),
    writeSum: (sum) => log.info('load', 'opens summed up', { ...sum, where: 'here' }),
  });
  const press = (event: Event) => {
    pressedAt = event.timeStamp;
  };
  window.addEventListener('click', press, { capture: true, passive: true });
  window.addEventListener('keydown', press, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') loads.drop();
  });
  window.addEventListener('pagehide', loads.close);
  subscribe(loads.answered);
  subscribeLeft(loads.left);
  recordLoads(loads);
}
