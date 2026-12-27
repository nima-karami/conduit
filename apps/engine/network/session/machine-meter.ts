import type { MachineCapacity, MachineLoad } from '@conduit/protocol/network/machine-facts';
import { readCapacity, readMemory, readProcessors } from './machine-load';
import { createProcessorHistory } from './processor-history';

const ACTIVE_MS = 10_000;
const IDLE_MS = 60_000;
/** A reading this young answers for now. */
const FRESH_MS = 2000;
/** How far apart two readings must be to say something. */
const FIRST_MS = 1000;
/** By then the readings show what an agent uses. */
const STARTING_MS = 2 * 60_000;

export type MachineMeter = ReturnType<typeof createMachineMeter>;

/** How busy this machine is, measured for itself all the time. It sends nothing. */
export function createMachineMeter(
  /** The agent sessions that run here now. */
  running: () => readonly string[],
  probe = { processors: readProcessors, memory: readMemory, capacity: readCapacity },
  /** The computer's own clock, because the others stand still while it sleeps. */
  now: () => number = Date.now,
) {
  const history = createProcessorHistory();
  const started = new Map<string, number>();
  const listeners = new Set<() => void>();
  let closed = false;
  let wake: (() => void) | undefined;
  let pending: Promise<MachineLoad | null> | undefined;

  function read() {
    try {
      history.add(probe.processors(), now());
    } catch {
      // A system that can't be read has no numbers; the engine goes on without.
    }
  }
  read();
  const timer = setInterval(() => {
    const age = history.age(now());
    // Half an interval less, so a timer that fires a little early doesn't skip a whole one.
    if (age === null || age >= IDLE_MS - ACTIVE_MS / 2 || running().length > 0) read();
  }, ACTIVE_MS);
  timer.unref();

  async function pause(ms: number) {
    let waiting: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((done) => {
      wake = done;
      waiting = setTimeout(done, ms);
      waiting.unref();
    });
    clearTimeout(waiting);
  }
  function starting() {
    const live = new Set(running());
    const at = now();
    for (const [session, since] of started)
      if (at - since >= STARTING_MS || at < since || !live.has(session)) started.delete(session);
    return started.size;
  }
  async function measure(): Promise<MachineLoad | null> {
    const age = history.age(now());
    if (age === null || age > FRESH_MS || (age >= FIRST_MS && !history.busy())) read();
    if (!history.busy()) {
      await pause(FIRST_MS - (history.age(now()) ?? 0));
      if (closed) return null;
      read();
    }
    const busy = history.busy();
    const memory = busy && (await probe.memory());
    if (!memory || closed) return null;
    return {
      processor: busy.latest,
      processorRecent: busy.recent,
      memoryUsed: memory.used,
      memoryTotal: memory.total,
      starting: starting(),
    };
  }
  return {
    /** Null when this machine can't be measured. Never rejects. */
    load(): Promise<MachineLoad | null> {
      if (closed) return Promise.resolve(null);
      pending ??= measure()
        .catch(() => null)
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
    capacity(): MachineCapacity | null {
      try {
        return probe.capacity();
      } catch {
        return null;
      }
    },
    agentStarted(session: string) {
      if (closed) return;
      started.set(session, now());
      for (const listener of listeners) listener();
    },
    onAgentStarted(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      closed = true;
      clearInterval(timer);
      wake?.();
      listeners.clear();
    },
  };
}
