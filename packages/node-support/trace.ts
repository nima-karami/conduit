import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

type Trace = { id: string; over: boolean };
const storage = new AsyncLocalStorage<Trace | undefined>();
const TRACE_ID = /^(?!0{32})[0-9a-f]{32}$/;

export function currentTrace(): string | undefined {
  const trace = storage.getStore();
  return trace && !trace.over ? trace.id : undefined;
}

/** `id` can come from another program: anything but a trace id runs outside any trace. */
export function withTrace<T>(id: string | undefined, run: () => T): T {
  const trace = id && TRACE_ID.test(id) ? { id, over: false } : undefined;
  return storage.run(trace, () => {
    if (!trace) return run();
    // Timers, sockets and watchers keep the context for as long as they live, so the id ends with
    // the work instead. Then no place that starts one has to remember to leave it.
    const end = () => {
      trace.over = true;
    };
    let result: T;
    try {
      result = run();
    } catch (error) {
      end();
      throw error;
    }
    if (result instanceof Promise) return result.finally(end) as T;
    end();
    return result;
  });
}

export const newTraceId = () => randomBytes(16).toString('hex');

/** The current trace, or a new one. */
export function ensureTrace<T>(run: () => T): T {
  return currentTrace() ? run() : withTrace(newTraceId(), run);
}

export function traceparent(): string | undefined {
  const id = currentTrace();
  return id && `00-${id}-${randomBytes(8).toString('hex')}-01`;
}

/** The caller stopped wanting the answer. One that waited too long aborts with a `TimeoutError`. */
const gaveUp = (signal?: AbortSignal) =>
  !!signal?.aborted && (signal.reason as Error | undefined)?.name !== 'TimeoutError';

/** Sends Conduit Cloud the trace id, and records the calls that fail. */
export function cloudTrace(
  record: (
    level: 'warn' | 'debug',
    data: { route: string; result: string; durationMs: number },
  ) => void,
) {
  // By route: a Cloud out of reach is written once, not once for every retry.
  const failing = new Map<string, string>();
  return {
    headers(): Record<string, string> {
      const value = traceparent();
      return value ? { traceparent: value } : {};
    },
    around: <T extends { ok: boolean }>(
      route: string,
      call: () => Promise<T>,
      signal?: AbortSignal,
    ) =>
      ensureTrace(async () => {
        const since = Date.now();
        const answer = await call();
        if (answer.ok) failing.delete(route);
        else {
          const result = 'error' in answer ? String(answer.error) : 'failed';
          // An answer that did arrive still counts.
          if (result === 'cloud_unreachable' && gaveUp(signal)) return answer;
          const level = failing.get(route) === result ? 'debug' : 'warn';
          failing.set(route, result);
          record(level, { route, result, durationMs: Date.now() - since });
        }
        return answer;
      }),
  };
}
