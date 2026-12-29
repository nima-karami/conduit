import { useSyncExternalStore } from 'react';

/** How much of a file that is on its way is here. Only a file that comes in parts says. */
export interface FileBytes {
  loaded: number;
  size: number;
}

const files = new Map<string, FileBytes>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** `path` names the machine too. Null: nothing is known any more. */
export function reportFileBytes(path: string, bytes: FileBytes | null): void {
  if (bytes) files.set(path, bytes);
  else if (!files.delete(path)) return;
  for (const listener of listeners) listener();
}

export function useFileBytes(path: string): FileBytes | undefined {
  return useSyncExternalStore(subscribe, () => files.get(path));
}
