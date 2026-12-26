import type { Box } from './piece';
import type { Removal } from './surfaces';

/** A row as it stood when it was removed. */
export interface Removing {
  removal: Removal;
  element: HTMLElement;
  box: Box;
  radius: number;
  /** Where in the window the row was pressed. */
  x: number;
}
interface Taker {
  drain(row: Removing): boolean;
  restore(id: string, box: Box, radius: number): boolean;
}

let taker: Taker | null = null;
export function takeRemovals(next: Taker): () => void {
  taker = next;
  return () => {
    if (taker === next) taker = null;
  };
}

/** False where nothing can move: then the row has just gone. */
export const drain = (row: Removing): boolean => taker?.drain(row) ?? false;
/** The row is back in its list. False if its drop is no longer there to become it. */
export const restore = (id: string, box: Box, radius: number): boolean =>
  taker?.restore(id, box, radius) ?? false;
