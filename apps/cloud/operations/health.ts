import { statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { routes } from '../identity/sessions';
import type { CloudLog } from '../log';
import type { CloudContext, CloudModule } from '../module';

const HEALTH_MS = 5 * 60_000;
const TRAFFIC_MS = 60 * 60_000;
const DELAY_RESOLUTION_MS = 20;
const MiB = 1024 * 1024;

/** A value that can't be read is left out. It never stops the summary. */
function read(value: () => number): number | undefined {
  try {
    return value();
  } catch {
    return undefined;
  }
}

export function createHealthModule(
  ctx: CloudContext,
  options: {
    data: string;
    log: CloudLog;
    requests(): Record<string, unknown>;
    relay(): { connections(): number; takeRefusals(): number; takeSentBytes(): number };
  },
): CloudModule {
  const { data, log } = options;
  const delay = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS });
  let timers: NodeJS.Timeout[] = [];
  let since = 0;

  function health(): void {
    // The monitor records the whole wait between its own ticks.
    const loopDelayP99Ms = Math.max(0, delay.percentile(99) / 1e6 - DELAY_RESOLUTION_MS);
    delay.reset();
    log.event('health.summary', {
      rssMb: read(() => Math.round(process.memoryUsage().rss / MiB)),
      heapMb: read(() => Math.round(process.memoryUsage().heapUsed / MiB)),
      loopDelayP99Ms: Math.round(loopDelayP99Ms),
      ...options.requests(),
      relayConnections: options.relay().connections(),
      relayRefused: options.relay().takeRefusals(),
      databaseMb: read(() => Math.round(statSync(join(data, 'cloud.sqlite')).size / MiB)),
      freeDiskMb: read(() => {
        const disk = statfsSync(data);
        return Math.round((disk.bavail * disk.bsize) / MiB);
      }),
      ...log.counted(),
    });
  }

  function traffic(): void {
    const now = performance.now();
    const seconds = Math.round((now - since) / 1000);
    since = now;
    log.event('traffic.summary', { seconds, relayBytes: options.relay().takeSentBytes() });
  }

  return {
    migrations: [],
    register(app) {
      const route = routes(app, ctx);
      route('GET health', () => {
        ctx.db.prepare('SELECT name FROM migrations LIMIT 1').get();
        return { ok: true };
      });
      delay.enable();
      since = performance.now();
      timers = [setInterval(health, HEALTH_MS).unref(), setInterval(traffic, TRAFFIC_MS).unref()];
    },
    async close() {
      if (!timers.length) return;
      for (const timer of timers) clearInterval(timer);
      timers = [];
      health();
      traffic();
      delay.disable();
    },
  };
}
