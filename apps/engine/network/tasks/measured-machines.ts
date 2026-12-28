import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { MachineEntry } from '@conduit/protocol/network/directory';
import { type Candidate, freestMachine } from '@conduit/protocol/network/freest-machine';
import type {
  MachineCapacity,
  MachineFacts,
  MachineLoad,
} from '@conduit/protocol/network/machine-facts';
import type {
  ListMachinesOutput,
  MachineNumbers,
  MachineView,
} from '@conduit/workspace/contracts/machines';
import { addressableName } from '../../conduit-mcp/remote-routing';

const ASK_AGAIN_MS = 1000;
/** All that a caller waits for numbers. */
const WAIT_MS = 2000;

/** This machine, which needs no Cloud to know itself. */
export interface LocalMachine {
  id(): string;
  /** The programs an agent can start with now. */
  agents(): string[];
  sessions(): number;
  capacity(): MachineCapacity | null;
  load(): Promise<MachineLoad | null>;
}
type Open = Exclude<MachineEntry, { access: 'locked' }>;
interface Deps {
  /** Null while signed out. */
  cloud(): Pick<CloudCaller, 'call'> | null;
  local: LocalMachine;
  selfName(): string;
  machines(): readonly Open[];
  row(machine: Open): MachineView;
}

const gigabytes = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10;
function numbers(capacity: MachineCapacity | null, load: MachineLoad | null): MachineNumbers {
  return {
    arch: capacity?.arch ?? null,
    processors: capacity?.processors ?? null,
    memory_gb: capacity && gigabytes(capacity.memory),
    load: load && {
      processor_percent: load.processor,
      processor_percent_5min: load.processorRecent,
      memory_free_gb: gigabytes(load.memoryTotal - load.memoryUsed),
      agents_starting: load.starting,
    },
  };
}

export async function measuredMachines(
  d: Deps,
  { mayOpen, signal }: { mayOpen: boolean; signal: AbortSignal },
): Promise<ListMachinesOutput> {
  const late = new AbortController();
  const end = AbortSignal.any([signal, late.signal]);
  const timer = setTimeout(
    () => late.abort(new DOMException('No answer in time', 'TimeoutError')),
    WAIT_MS,
  );
  timer.unref();
  /** The Cloud caller may wait for its sign-in without looking at the signal. */
  const over = new Promise<null>((done) => {
    if (end.aborted) done(null);
    end.addEventListener('abort', () => done(null), { once: true });
  });
  let facts = new Map<string, MachineFacts>();
  async function ask() {
    const answer = await d.cloud()?.call('GET machines', { signal: end });
    if (!answer?.ok) return false;
    facts = new Map(answer.value.machines.map((one) => [one.id, one]));
    return true;
  }
  // One with remote access off never says.
  const missing = () =>
    d.machines().some((m) => m.online && m.remoteAccess && !facts.get(m.id)?.load);
  async function askAll() {
    if (!(await ask()) || !missing()) return;
    let again: ReturnType<typeof setTimeout> | undefined;
    const second = new Promise<void>((done) => {
      again = setTimeout(done, ASK_AGAIN_MS);
      again.unref();
    });
    await Promise.race([second, over]);
    clearTimeout(again);
    if (!end.aborted) await ask();
  }
  const unknown = () => null;
  const [load] = await Promise.all([
    Promise.race([d.local.load().catch(unknown), over]),
    Promise.race([askAll().catch(unknown), over]),
  ]);
  clearTimeout(timer);

  const capacity = d.local.capacity();
  const here = {
    machine: d.selfName(),
    machine_id: d.local.id(),
    agents: d.local.agents(),
    sessions: d.local.sessions(),
    ...numbers(capacity, load),
  };
  const machines = d.machines().map((m) => {
    const known = facts.get(m.id);
    // The Cloud lists somebody else's machine to an engine only if it was shared with agents too.
    const mine = m.access === 'owner';
    const starts = mine || (m.access === 'control-start' && known !== undefined);
    const now = m.online ? (known?.load ?? null) : null;
    const row = { ...d.row(m), ...numbers(known?.capacity ?? null, now) };
    const usable = m.online && m.remoteAccess && starts && row.agents.length > 0;
    return { row, usable, capacity: known?.capacity ?? null, load: now };
  });
  const candidates: Candidate[] = machines
    .filter(({ usable }) => usable)
    .map(({ row, ...one }) => ({
      id: row.machine_id,
      name: row.machine,
      capacity: one.capacity,
      load: one.load,
      running: row.sessions,
    }));
  if (here.agents.length > 0)
    candidates.push({ id: null, name: here.machine, capacity, load, running: here.sessions });
  const pick = mayOpen ? freestMachine(candidates) : undefined;
  const rows = machines.map(({ row }) => row);
  /** A name that this machine shares with another would send the agent to the other. */
  function nameOf({ id, name }: Candidate) {
    if (id !== null) return addressableName([...rows, here], { machine: name, machine_id: id });
    return rows.some((row) => row.machine === name) ? here.machine_id : name;
  }
  return { machines: rows, this_machine: here, freest: pick ? nameOf(pick) : null };
}
