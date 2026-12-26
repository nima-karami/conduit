import { split } from '@conduit/workspace/contracts/machine-id';
import type { WindowsPtyInfo } from '@conduit/workspace/protocol';

/** A terminal wraps and resizes as the pseudoconsole it runs on does, not as the computer that shows it. */
export function createMachinePtys(own: WindowsPtyInfo | undefined) {
  /** Null: that machine has none. */
  const told = new Map<string, WindowsPtyInfo | null>();
  return {
    learn(machine: string, info: WindowsPtyInfo | null | undefined) {
      // An older engine says nothing, and its terminals stay as this computer draws its own.
      if (info !== undefined) told.set(machine, info);
    },
    of(sessionId: string): WindowsPtyInfo | undefined {
      const { machine } = split(sessionId);
      const theirs = machine ? told.get(machine) : undefined;
      return theirs === undefined ? own : (theirs ?? undefined);
    },
  };
}
