import type { IncomingMessage, ServerResponse } from 'node:http';
import { withTrace } from '@conduit/node-support/trace';
import { networkErrorCode } from '@conduit/protocol/network/result';
import type { FastifyInstance } from 'fastify';
import { type CloudLog, declaredRoutes } from './log';

const SLOW_MS = 2000;
// Fixed upper bounds, so that memory stays the same under any load. The last takes all the rest.
const BOUNDS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000];
const TRACEPARENT = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;

/** The caller's trace id. It only joins records, so a header in another form is just absent. */
export const callerTrace = (req: { headers: IncomingMessage['headers'] }) =>
  TRACEPARENT.exec(String(req.headers.traceparent ?? ''))?.[1];

/** Never the address asked for: it can hold a code or an id. */
const named = (method: string, pattern: string) => `${method} ${pattern.replace(/^\/(v2\/)?/, '')}`;

type Entry = {
  since: number;
  route: string;
  result?: string;
  trace?: string;
  /** A 503 that is meant: a request that comes during a stop or a backup. */
  deliberate: boolean;
};
type Route = { count: number; faults: number; times: number[] };

function percentile({ count, times }: Route, share: number) {
  let left = Math.ceil(count * share);
  const at = times.findIndex((n) => {
    left -= n;
    return left <= 0;
  });
  return BOUNDS[at];
}

/**
 * Writes a record for each request that is refused, fails or is slow, and counts them all. Call it
 * before any other hook or route: a hook that refuses a request stops the ones after it.
 */
export function trackRequests(app: FastifyInstance, log: CloudLog) {
  const open = new WeakMap<ServerResponse, Entry>();
  const zero = () => ({ requests: 0, refused: 0, faults: 0, aborted: 0 });
  let totals = zero();
  const routes = new Map<string, Route>();

  function finish(entry: Entry, res: ServerResponse): void {
    const durationMs = Math.round(performance.now() - entry.since);
    const status = res.statusCode;
    const aborted = !res.writableFinished;
    const fault = !aborted && status >= 500 && !entry.deliberate;
    const refused = !aborted && !fault && status >= 400;
    totals.requests++;
    if (aborted) totals.aborted++;
    if (fault) totals.faults++;
    if (refused) totals.refused++;
    let route = routes.get(entry.route);
    if (!route) {
      route = { count: 0, faults: 0, times: BOUNDS.map(() => 0) };
      routes.set(entry.route, route);
    }
    route.count++;
    if (fault) route.faults++;
    const bucket = BOUNDS.findIndex((bound) => durationMs <= bound);
    route.times[bucket < 0 ? BOUNDS.length - 1 : bucket]++;
    const slow = durationMs > SLOW_MS;
    if (!(fault || refused || slow)) return;
    // Answers that are not a NetworkResult, such as an unknown address, have only their status.
    const fallback = status >= 500 ? 'cloud_unreachable' : status === 404 ? 'not_found' : 'invalid';
    const answered = entry.result ?? (fault || refused ? fallback : 'ok');
    const result = aborted ? 'aborted' : answered;
    const event = fault ? 'request.failed' : slow ? 'request.slow' : 'request.refused';
    withTrace(entry.trace, () =>
      log.event(event, {
        route: entry.route,
        result,
        // Nobody received one.
        status: aborted ? undefined : status,
        durationMs,
      }),
    );
  }

  function track(req: IncomingMessage, res: ServerResponse): Entry {
    let entry = open.get(res);
    if (entry) return entry;
    entry = {
      since: performance.now(),
      route: 'unmatched',
      trace: callerTrace(req),
      // Until a hook runs: Fastify answers 503 ahead of the hooks only while it is closing.
      deliberate: true,
    };
    open.set(res, entry);
    const tracked = entry;
    res.once('close', () => finish(tracked, res));
    return entry;
  }

  // The server's event also covers what never reaches a hook: a bad address, and a request that
  // arrives during a stop. The hook also covers `app.inject`, which skips the server.
  app.server.prependListener('request', track);
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) declaredRoutes.add(named(method, route.url));
  });
  app.addHook('onRequest', async (req, reply) => {
    const entry = track(req.raw, reply.raw);
    entry.deliberate = false;
    const pattern = req.routeOptions.url;
    if (pattern) entry.route = named(req.method, pattern);
  });
  // The one place that reads a refusal's result: every JSON answer passes through here.
  app.addHook('preSerialization', async (_req, reply, payload) => {
    const error = networkErrorCode.safeParse((payload as { error?: unknown } | null)?.error);
    const entry = open.get(reply.raw);
    if (entry && error.success) entry.result = error.data;
    return payload;
  });

  return {
    /** The refusal that follows is meant, whatever its status says. */
    deliberate(res: ServerResponse) {
      const entry = open.get(res);
      if (entry) entry.deliberate = true;
    },
    /** The counts since the last call. */
    counted() {
      const out = {
        ...totals,
        routes: [...routes].map(([route, seen]) => ({
          route,
          count: seen.count,
          faults: seen.faults,
          p50Ms: percentile(seen, 0.5),
          p95Ms: percentile(seen, 0.95),
        })),
      };
      totals = zero();
      routes.clear();
      return out;
    },
  };
}
