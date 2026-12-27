import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { MachineMeter } from './machine-meter';

const PERIOD_MS = 5000;
/** As long as the Cloud passes a sample on. */
const SERVED_MS = 20_000;

/** Reports how busy this machine is, only while the Cloud says somebody looks. */
export function createLoadReports(
  cloud: Pick<CloudCaller, 'call'>,
  allowed: () => boolean,
  meter: Pick<MachineMeter, 'load' | 'onAgentStarted'>,
) {
  const stop = new AbortController();
  let running = false;
  let again = false;
  let postedAt = Number.NEGATIVE_INFINITY;
  let wake: (() => void) | undefined;
  async function pause() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((done) => {
      wake = done;
      timer = setTimeout(done, PERIOD_MS);
      timer.unref();
    });
    clearTimeout(timer);
    wake = undefined;
  }
  async function run() {
    running = true;
    try {
      while (!stop.signal.aborted && allowed()) {
        again = false;
        const body = await meter.load();
        // Asked again after the reading, which `close` or turning remote access off may have overtaken.
        // Without numbers it stops: only an answer says that somebody still looks, and the Cloud asks anew.
        if (!body || stop.signal.aborted || !allowed()) return;
        const answer = await cloud.call('POST engine-load', { body, signal: stop.signal });
        if (stop.signal.aborted || !answer.ok) return;
        postedAt = performance.now();
        // An agent that started meanwhile isn't in what was just sent.
        if (again) continue;
        if (!answer.value.wanted) return;
        await pause();
      }
    } catch {
      // The Cloud's next event tries again.
    } finally {
      running = false;
    }
  }
  function wanted() {
    if (!running && !stop.signal.aborted && allowed()) void run();
  }
  const stopHearingStarts = meter.onAgentStarted(() => {
    // Else a lead that looks again before its next start still sees this machine as free.
    if (running) {
      again = true;
      wake?.();
    } else if (performance.now() - postedAt < SERVED_MS) wanted();
  });
  return {
    wanted,
    close() {
      stopHearingStarts();
      stop.abort();
      wake?.();
    },
  };
}

/** Tells the Cloud once what this machine has. */
export function createCapacityReport(
  cloud: Pick<CloudCaller, 'call'>,
  meter: Pick<MachineMeter, 'capacity'>,
) {
  const stop = new AbortController();
  let settled = false;
  async function send() {
    const body = meter.capacity();
    if (!body) return false;
    return (await cloud.call('PUT engine-capacity', { body, signal: stop.signal })).ok;
  }
  return {
    /** A heartbeat arrived. One that failed, or that an older Cloud refused, goes again with the next. */
    async reported() {
      if (settled || stop.signal.aborted) return;
      settled = true;
      settled = await send().catch(() => false);
    },
    close() {
      stop.abort();
    },
  };
}
