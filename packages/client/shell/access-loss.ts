import { split } from '@conduit/workspace/contracts/machine-id';

export interface AccessLossDeps {
  /** Agents this window holds, by qualified id. */
  sessions(): readonly { id: string; name: string }[];
  /** Agents on screen now. */
  shown(): readonly string[];
  machineName(machine: string): string | undefined;
  say(message: string): void;
}

/** Says once why a view closed by itself. The transport takes the agents away on its own. */
export function createAccessLoss({ sessions, shown, machineName, say }: AccessLossDeps) {
  const closing = new Set<string>();
  const said = new Set<string>();
  return {
    /** The person closes this one, so its end is no news. */
    closing(id: string) {
      closing.add(id);
    },
    isClosing: (id: string) => closing.has(id),
    /** It left this window, or it stays because closing was refused. True if the person was closing it. */
    settled: (id: string) => closing.delete(id),
    machine(machine: string, reason: string) {
      const held = sessions().filter(({ id }) => split(id).machine === machine);
      if (held.length === 0) return;
      say(`${machineName(machine) ?? held[0].name}: ${reason}`);
      // One change of access can take a machine and its agents away in the same step.
      for (const { id } of held) said.add(id);
      queueMicrotask(() => said.clear());
    },
    session(id: string, reason: string) {
      if (closing.has(id) || said.has(id) || !shown().includes(id)) return;
      const held = sessions().find((session) => session.id === id);
      if (held) say(`${held.name}: ${reason}`);
    },
  };
}
