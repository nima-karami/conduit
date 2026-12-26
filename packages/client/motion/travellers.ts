import { type RefObject, useLayoutEffect } from 'react';

/** The rows that go along when the page changes, by element: ./travel.ts moves them. */
export const travellers = new Map<HTMLElement, string>();

/** Every page knows an agent by the Editor's id for it. */
export const agentRow = (id: string): string => `agent-${id}`;

/**
 * This row stands for the same thing as the row of the same `key` on another page. When the page
 * changes it goes from the one place to the other, instead of being covered and uncovered.
 */
export function useTraveller(ref: RefObject<HTMLElement | null>, key: string | null): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || key === null) return;
    travellers.set(element, key);
    // A copy of its page is all that is left to measure once the page is gone.
    element.dataset.traveller = key;
    return () => {
      travellers.delete(element);
      delete element.dataset.traveller;
    };
  }, [ref, key]);
}

/** What `useTraveller` knows the mark of a row by, where that goes a way of its own. */
const MARK = ' mark';
export const markOf = (row: string): string => row + MARK;
export const isMark = (key: string): boolean => key.endsWith(MARK);

let opened: string | null = null;
/** This row is being opened: on the next page its mark goes to wherever that shows it alone. */
export function openFrom(row: string): void {
  opened = row;
}
export function takeOpened(): string | null {
  const row = opened;
  opened = null;
  return row;
}
