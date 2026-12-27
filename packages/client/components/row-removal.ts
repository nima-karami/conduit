import { useLayoutEffect } from 'react';
import type { Removal } from '../motion/surfaces';

// Where a removal is asked for is not where its row is listed. The motion stays in the list's own
// code (../motion/moving-rows.ts), which loads late: nothing of it is imported here.

type Removes = (key: string) => Removal | undefined;

const lists = new Set<Removes>();

/** As a person removes what a row stands for, before the request. */
export function removingRow(key: string): Removal | undefined {
  let removal: Removal | undefined;
  for (const removes of lists) removal = removes(key) ?? removal;
  return removal;
}

/** The list whose `useMovingRows` returned `removes` hears of the removals. */
export function useRemovable(removes: Removes): void {
  useLayoutEffect(() => {
    lists.add(removes);
    return () => {
      lists.delete(removes);
    };
  }, [removes]);
}
