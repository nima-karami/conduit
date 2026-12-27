import { useEffect, useSyncExternalStore } from 'react';
import { log } from './log';

/** Code that is downloaded when it is first needed. */
export interface OnDemand<T> {
  /** Null until it is here. */
  now(): T | null;
  load(): Promise<T>;
  subscribe(listener: () => void): () => void;
}

const parts = new Set<OnDemand<unknown>>();

export function onDemand<T>(fetch: () => Promise<T>): OnDemand<T> {
  let value: T | null = null;
  let pending: Promise<T> | null = null;
  const listeners = new Set<() => void>();
  const part: OnDemand<T> = {
    now: () => value,
    load() {
      pending ??= fetch().then(
        (loaded) => {
          value = loaded;
          for (const listener of listeners) listener();
          return loaded;
        },
        (error) => {
          // The next one to need it asks again: the connection may be back.
          pending = null;
          throw error;
        },
      );
      return pending;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  parts.add(part);
  return part;
}

let complete = false;
/** Desktop has all its code on disk, so it takes everything before it first paints. */
export async function loadEverything(): Promise<void> {
  // What is loaded can bring parts of its own.
  for (let known = 0; known < parts.size; ) {
    known = parts.size;
    await Promise.all([...parts].map((part) => part.load()));
  }
  complete = true;
}
export const hasEverything = () => complete;

/** Asks for the part once it is `wanted`; null until it is here. */
export function useOnDemand<T>(part: OnDemand<T>, wanted: boolean): T | null {
  const value = useSyncExternalStore(part.subscribe, part.now, part.now);
  useEffect(() => {
    if (!wanted || part.now()) return;
    part.load().catch((error) => log.error('renderer', 'code failed to load', { error }));
  }, [part, wanted]);
  return value;
}
