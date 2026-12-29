import { type CSSProperties, useEffect, useState } from 'react';
import { motionAllowed } from '../motion/allowed';
import './arriving-rows.css';

/** A wait shorter than this showed no water, so what comes just stands there. */
const SEEN_MS = 180;
/** Each row sets off this much after the one above it, up to the last of them. */
const STEP_MS = 30;
const LAST_MS = 300;
/** By now the last row is at rest (arriving-rows.css). */
const ARRIVED_MS = LAST_MS + 340;

export interface RowArrival {
  className: string;
  style: CSSProperties;
}
const AT_REST: RowArrival = { className: '', style: {} };

interface State {
  key: string;
  /** When each list that waits began to. */
  since: ReadonlyMap<string, number>;
  arriving: ReadonlySet<string>;
}
const NONE: ReadonlySet<string> = new Set();

/**
 * The rows of a list that was waited for pour out from under its heading. `waiting` names the lists
 * that have no rows yet. Returns what a row of a list wears; `index` counts the rows of its list.
 */
export function useArrivingRows(
  waiting: readonly string[],
): (list: string, index: number) => RowArrival {
  const key = waiting.join('\n');
  const [state, setState] = useState<State>(() => ({
    key,
    since: new Map(waiting.map((list) => [list, performance.now()])),
    arriving: NONE,
  }));
  // While rendering, so that no row is painted at rest before it arrives.
  if (state.key !== key) {
    const now = performance.now();
    const since = new Map(waiting.map((list) => [list, state.since.get(list) ?? now]));
    const arriving = new Set([...state.arriving].filter((list) => !since.has(list)));
    for (const [list, began] of state.since)
      if (!since.has(list) && now - began >= SEEN_MS && motionAllowed()) arriving.add(list);
    setState({ key, since, arriving });
  }
  const { arriving } = state;
  useEffect(() => {
    if (!arriving.size) return;
    const timer = setTimeout(() => setState((now) => ({ ...now, arriving: NONE })), ARRIVED_MS);
    return () => clearTimeout(timer);
  }, [arriving]);
  return (list, index) =>
    arriving.has(list)
      ? {
          className: 'arriving-row',
          style: {
            '--arrive-index': index,
            '--arrive-delay': `${Math.min(index * STEP_MS, LAST_MS)}ms`,
          } as CSSProperties,
        }
      : AT_REST;
}
