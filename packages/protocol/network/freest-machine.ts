import type { MachineCapacity, MachineLoad } from './machine-facts';

export interface Candidate {
  readonly id: string | null; // null is this computer
  readonly name: string;
  readonly capacity: MachineCapacity | null;
  readonly load: MachineLoad | null;
  readonly running: number;
}

/** Above this share of memory in use a machine comes last, and its bar turns amber. */
export const FULL_PERCENT = 85;
/** What an agent that has just started is counted as, until the readings show what it really uses. */
const STARTING = { processors: 1, memory: 1024 ** 3 };

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** What is left on a machine, in processors and bytes, so a big busy machine can beat a small idle one. */
function free({ capacity, load }: Candidate) {
  if (!capacity || !load) return null;
  // The higher of the two: a quiet moment isn't a free machine, and neither is one that just got busy.
  const busy = Math.max(load.processor, load.processorRecent) / 100;
  const memory = load.memoryTotal - load.memoryUsed - load.starting * STARTING.memory;
  return {
    full: memory * 100 < load.memoryTotal * (100 - FULL_PERCENT),
    processors: capacity.processors * (1 - busy) - load.starting * STARTING.processors,
    memory,
  };
}

/** The pick among machines that can start the program now. One with no numbers is out while another has some. */
export function freestMachine(candidates: readonly Candidate[]): Candidate | undefined {
  const all = candidates.map((one) => ({ one, free: free(one) }));
  const measured = all.filter((entry) => entry.free);
  return (measured.length ? measured : all).sort(
    ({ one: a, free: x }, { one: b, free: y }) =>
      (x && y
        ? Number(x.full) - Number(y.full) || y.processors - x.processors || y.memory - x.memory
        : 0) ||
      a.running - b.running ||
      names.compare(a.name, b.name) ||
      (a.id ?? '').localeCompare(b.id ?? ''),
  )[0]?.one;
}
