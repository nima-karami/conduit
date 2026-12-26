/**
 * The one loop every live mark shares. It runs on a timer, at a working mark's pace, and only while
 * some mark on screen has a picture that is about to change: a mark at rest costs nothing, and one
 * that only blinks or hops now and then costs nothing in between.
 */

const TICK_MS = 1000 / 24;

interface LoopMark {
  element: Element;
  /** Draws; answers how many seconds the picture now holds: 0 for none, Infinity for good. */
  frame(seconds: number, dt: number): number;
  /** Draws the held pose used when motion is off. */
  still(): void;
}

interface Entry {
  mark: LoopMark;
  onScreen: boolean;
  /** When it next wants to draw, in `performance.now()` time. */
  due: number;
  drawn: number;
}

const entries = new Map<Element, Entry>();
let timer: ReturnType<typeof setTimeout> | undefined;
let timerAt = Number.POSITIVE_INFINITY;
let ticked = Number.NEGATIVE_INFINITY;
let stopListening: (() => void) | null = null;
let onScreen: IntersectionObserver | null = null;

const reducedQuery = () => window.matchMedia?.('(prefers-reduced-motion: reduce)');

export function motionReduced(): boolean {
  return document.documentElement.dataset.reduceMotion === 'true' || !!reducedQuery()?.matches;
}

function stop(): void {
  clearTimeout(timer);
  timer = undefined;
  timerAt = Number.POSITIVE_INFINITY;
}

function schedule(): void {
  let next = Number.POSITIVE_INFINITY;
  for (const entry of entries.values()) if (entry.onScreen) next = Math.min(next, entry.due);
  // A minimised or covered window reads as hidden.
  if (
    next === Number.POSITIVE_INFINITY ||
    motionReduced() ||
    document.visibilityState === 'hidden'
  ) {
    stop();
    return;
  }
  const now = performance.now();
  const at = Math.max(next, ticked + TICK_MS, now);
  if (timer !== undefined && timerAt <= at) return;
  stop();
  timerAt = at;
  timer = setTimeout(tick, at - now);
}

function tick(): void {
  timer = undefined;
  timerAt = Number.POSITIVE_INFINITY;
  const now = performance.now();
  ticked = now;
  for (const entry of entries.values()) {
    if (!entry.onScreen || entry.due > now + TICK_MS / 2) continue;
    const dt = entry.drawn ? Math.min(0.05, (now - entry.drawn) / 1000) : 1 / 60;
    entry.drawn = now;
    entry.due = now + entry.mark.frame(now / 1000, dt) * 1000;
  }
  schedule();
}

function motionChanged(): void {
  stop();
  const reduced = motionReduced();
  for (const entry of entries.values()) {
    if (reduced) entry.mark.still();
    entry.due = performance.now();
  }
  schedule();
}

function listen(): () => void {
  const query = reducedQuery();
  query?.addEventListener('change', motionChanged);
  document.addEventListener('visibilitychange', schedule);
  const setting = new MutationObserver(motionChanged);
  setting.observe(document.documentElement, { attributeFilter: ['data-reduce-motion'] });
  if (typeof IntersectionObserver !== 'undefined') {
    onScreen = new IntersectionObserver((seen) => {
      for (const { target, isIntersecting } of seen) {
        const entry = entries.get(target);
        if (entry) entry.onScreen = isIntersecting;
      }
      schedule();
    });
  }
  return () => {
    query?.removeEventListener('change', motionChanged);
    document.removeEventListener('visibilitychange', schedule);
    setting.disconnect();
    onScreen?.disconnect();
    onScreen = null;
  };
}

/** Puts a mark under the loop. `wake` says it has a new place to go; `leave` takes it out. */
export function joinLoop(mark: LoopMark): { wake(): void; leave(): void } {
  stopListening ??= listen();
  const entry: Entry = { mark, onScreen: true, due: Number.POSITIVE_INFINITY, drawn: 0 };
  entries.set(mark.element, entry);
  onScreen?.observe(mark.element);
  return {
    wake() {
      if (motionReduced()) {
        mark.still();
        return;
      }
      entry.due = performance.now();
      schedule();
    },
    leave() {
      onScreen?.unobserve(mark.element);
      entries.delete(mark.element);
      schedule();
      if (entries.size === 0) {
        stopListening?.();
        stopListening = null;
        ticked = Number.NEGATIVE_INFINITY;
      }
    },
  };
}
