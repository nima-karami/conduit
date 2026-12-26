import type { MachineLoad } from '@conduit/protocol/network/machine-facts';

export interface Candidate {
  readonly id: string | null; // null is this computer
  readonly name: string;
  readonly load: MachineLoad | null;
  readonly running: number;
}

/** Above this share of memory in use a machine comes last, and its bar turns amber. */
export const FULL_PERCENT = 85;

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const byLoad = (a: MachineLoad, b: MachineLoad) => {
  const full = (load: MachineLoad) =>
    Number(load.memoryUsed * 100 > load.memoryTotal * FULL_PERCENT);
  return (
    full(a) - full(b) ||
    a.processor - b.processor ||
    b.memoryTotal - b.memoryUsed - (a.memoryTotal - a.memoryUsed)
  );
};

/** The pick among machines that can start the program now. One with no numbers is out while another has some. */
export function freestMachine(candidates: readonly Candidate[]): Candidate | undefined {
  const measured = candidates.filter((one) => one.load);
  return [...(measured.length ? measured : candidates)].sort(
    (a, b) =>
      (a.load && b.load ? byLoad(a.load, b.load) : 0) ||
      a.running - b.running ||
      names.compare(a.name, b.name) ||
      (a.id ?? '').localeCompare(b.id ?? ''),
  )[0];
}
