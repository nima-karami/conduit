import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import { busyPercent, readMemory, readProcessors } from './machine-load';

/** Short, so a page that was just opened shows numbers. */
const FIRST_MS = 1000;
const PERIOD_MS = 5000;

/** Measures and reports how busy this machine is, only while the Cloud says somebody looks. */
export function createLoadReports(
  cloud: Pick<CloudCaller, 'call'>,
  allowed: () => boolean,
  probe: { processors: typeof readProcessors; memory: typeof readMemory } = {
    processors: readProcessors,
    memory: readMemory,
  },
) {
  const stop = new AbortController();
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function pause(ms: number) {
    return new Promise<void>((done) => {
      timer = setTimeout(done, ms);
      timer.unref();
    });
  }
  async function run() {
    let before = probe.processors();
    await pause(FIRST_MS);
    while (!stop.signal.aborted && allowed()) {
      const memory = await probe.memory();
      // Asked again after the reading, which `close` or turning remote access off may have overtaken.
      if (!memory || stop.signal.aborted || !allowed()) return;
      const after = probe.processors();
      const processor = busyPercent(before, after);
      before = after;
      if (processor !== null) {
        const answer = await cloud.call('POST engine-load', {
          body: { processor, memoryUsed: memory.used, memoryTotal: memory.total },
          signal: stop.signal,
        });
        if (stop.signal.aborted || !answer.ok || !answer.value.wanted) return;
      }
      await pause(PERIOD_MS);
    }
  }
  return {
    wanted() {
      if (running || stop.signal.aborted || !allowed()) return;
      running = true;
      void run()
        // A machine that can't be read says nothing, and the Cloud's next event tries again.
        .catch(() => {})
        .finally(() => {
          running = false;
        });
    },
    close() {
      stop.abort();
      clearTimeout(timer);
    },
  };
}
