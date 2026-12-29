import {
  nextSnoozeExpiry,
  pruneSnoozed,
  SNOOZE_MS,
  type SnoozeMap,
} from '@conduit/workspace/attention';

/** Snoozes of agents whose machine keeps none: an older one. They last as long as the window. */
let snoozed: SnoozeMap = new Map();
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: SnoozeMap) {
  if (next === snoozed) return;
  snoozed = next;
  clearTimeout(timer);
  const ends = nextSnoozeExpiry(snoozed);
  if (ends !== undefined)
    timer = setTimeout(
      () => set(pruneSnoozed(snoozed, Date.now())),
      Math.max(0, ends - Date.now()) + 50,
    );
  for (const listener of listeners) listener();
}

export const getWindowSnoozes = () => snoozed;
export function subscribeWindowSnoozes(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const snoozeInWindow = (sessionId: string) =>
  set(new Map(snoozed).set(sessionId, Date.now() + SNOOZE_MS));
