import { type DependencyList, useCallback, useInsertionEffect, useRef } from 'react';

const NEVER: DependencyList = [];

/**
 * A callback whose identity never changes and which runs the last committed render's version.
 *
 * For handlers and effects only: called during a render it would still run the previous version.
 *
 * Every closure made in one render shares one scope, and that scope holds all the render's values.
 * Two `useCallback`s in a component whose deps change in different renders therefore keep each
 * other's old renders alive, without end: App held every network and message snapshot it was sent
 * that way. Nothing made here holds a render, so a callback that reads changing values belongs here.
 *
 * `changesWith` is for a callback whose new identity is a signal, such as one that re-runs an
 * effect: it then changes with those values, and an old one still runs the latest version.
 */
export function useStableCallback<A extends unknown[], R>(
  fn: (...args: A) => R,
  changesWith: DependencyList = NEVER,
): (...args: A) => R {
  const latest = useRef(fn);
  // Before any layout effect, so a child that calls it while mounting gets this commit's version.
  useInsertionEffect(() => {
    latest.current = fn;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the caller's signal, not inputs
  return useCallback((...args: A) => latest.current(...args), changesWith);
}
