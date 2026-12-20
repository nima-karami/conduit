/** Runs inside the child, from its source text: it can use nothing from this module. */
function stopClock(): void {
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; fire: () => void }>();
  Object.assign(globalThis, {
    setTimeout: (fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
      nextId += 1;
      timers.set(nextId, { at: now + ms, fire: () => fn(...args) });
      return nextId;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
  });
  Object.defineProperty(performance, 'now', { value: () => now });
  process.on('message', (ms) => {
    now += Number(ms);
    for (const [id, timer] of [...timers].sort(([, a], [, b]) => a.at - b.at)) {
      if (timer.at <= now && timers.delete(id)) timer.fire();
    }
  });
}

/**
 * Node arguments that stop a child's `setTimeout` and `performance.now` until its parent sends the
 * ms to move on by. A budget is then checked exactly, however long the machine takes to start the
 * process. The child needs an `ipc` stdio slot.
 */
export const MANUAL_CLOCK_ARGS = [
  '--import',
  `data:text/javascript,${encodeURIComponent(`(${stopClock})()`)}`,
];
