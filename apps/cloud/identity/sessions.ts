import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { withTrace } from '@conduit/node-support/trace';
import {
  type Caller,
  type CloudBody,
  type CloudRoute,
  cloudRoutes,
} from '@conduit/protocol/network/cloud-api';
import { MAIL_BATCH_BYTES, MAIL_BATCH_CONCURRENT } from '@conduit/protocol/network/mail-batch';
import {
  httpStatus,
  type NetworkErrorCode,
  type NetworkResult,
  networkFailure,
} from '@conduit/protocol/network/result';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { reportFault } from '../fault';
import type { CloudContext } from '../module';
import { callerTrace } from '../requests';
export const secret = () => randomBytes(32).toString('base64url');
export const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
export const cookie = (r: FastifyRequest, key: string) =>
  r.headers.cookie
    ?.split(/; */)
    .find((s) => s.startsWith(`__Host-${key}=`))
    ?.slice(key.length + 8) ?? '';
export function setCookie(reply: FastifyReply, key: string, value: string, age = 600) {
  reply.header(
    'set-cookie',
    `__Host-${key}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}`,
  );
}
export class Failure extends Error {
  constructor(
    readonly error: NetworkErrorCode,
    readonly current?: unknown,
  ) {
    super(error);
  }
}
export function check(
  condition: unknown,
  error: NetworkErrorCode = 'no_access',
): asserts condition {
  if (!condition) throw new Failure(error);
}
export function routes(app: FastifyInstance, ctx: CloudContext) {
  const incoming = new Map<string, number>();
  const batchSender = new WeakMap<FastifyRequest, readonly string[]>();
  function release(req: FastifyRequest) {
    const keys = batchSender.get(req);
    if (!keys) return;
    batchSender.delete(req);
    for (const key of keys) {
      const count = incoming.get(key) ?? 0;
      if (count > 1) incoming.set(key, count - 1);
      else incoming.delete(key);
    }
  }
  return function route<K extends CloudRoute>(
    key: K,
    handler: (args: {
      body: CloudBody<K>;
      params: Record<string, string>;
      caller: Caller;
      person: string;
      req: FastifyRequest;
      reply: FastifyReply;
    }) => unknown,
  ) {
    const [method, path] = key.split(' ');
    const spec = cloudRoutes[key];
    app.route<{ Params: Record<string, string> }>({
      method: method as 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
      url: `/v2/${path}`,
      ...(key === 'POST mail' ? { bodyLimit: 4 * 1024 * 1024 } : {}),
      ...(key === 'POST mail/batch'
        ? {
            bodyLimit: MAIL_BATCH_BYTES,
            async onRequest(req: FastifyRequest, reply: FastifyReply) {
              check(Number(req.headers['content-length'] ?? 0) <= MAIL_BATCH_BYTES, 'limit');
              const auth = ctx.authenticate(req);
              if (!auth.ok) return reply.code(httpStatus(auth)).send(auth);
              check(auth.value.device);
              const keys = [`device:${auth.value.device}`];
              if (auth.value.kind === 'client') keys.push(`person:${auth.value.person}`);
              check(
                keys.every((key) => (incoming.get(key) ?? 0) < MAIL_BATCH_CONCURRENT),
                'limit',
              );
              for (const key of keys) incoming.set(key, (incoming.get(key) ?? 0) + 1);
              batchSender.set(req, keys);
            },
            async onResponse(req: FastifyRequest) {
              release(req);
            },
            async onRequestAbort(req: FastifyRequest) {
              release(req);
            },
          }
        : {}),
      async handler(req, reply) {
        const auth = ctx.authenticate(req);
        if (spec.by !== 'anyone') {
          if (!auth.ok) return reply.code(httpStatus(auth)).send(auth);
          check(spec.by === 'device' || auth.value.kind === spec.by);
        }
        const parsed = spec.body.safeParse(req.body === undefined ? {} : req.body);
        check(parsed.success, 'invalid');
        const args = { body: parsed.data, params: req.params, req, reply };
        const value = await handler({
          ...args,
          ...(auth.ok ? { person: auth.value.person, caller: auth.value } : {}),
        } as Parameters<typeof handler>[0]);
        return { ok: true, value: spec.result.parse(value) };
      },
    });
  };
}
export function errors(app: FastifyInstance) {
  app.setErrorHandler((err, req, reply) => {
    const result = networkFailure.parse(
      err instanceof Failure
        ? { ok: false, error: err.error, current: err.current }
        : err instanceof Error && 'statusCode' in err && Number(err.statusCode) < 500
          ? { ok: false, error: 'invalid' }
          : withTrace(callerTrace(req), () => reportFault('handler', err)),
    );
    return reply.code(httpStatus(result)).send(result);
  });
}
export function authenticate(
  { db, clock }: Pick<CloudContext, 'db' | 'clock'>,
  req: FastifyRequest,
): NetworkResult<Caller> {
  const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
  const raw = token ?? cookie(req, 'session');
  if (!raw || (!token && req.headers.authorization)) return { ok: false, error: 'signed_out' };
  const row = db
    .prepare(
      'SELECT s.*,d.kind FROM sessions s JOIN devices d ON s.device=d.id WHERE token=? AND expires>? AND browser=? AND revoked=0',
    )
    .get(hash(raw), clock(), Number(!token));
  if (!row) return { ok: false, error: 'signed_out' };
  db.prepare('UPDATE devices SET seen=? WHERE id=?').run(clock(), row.device);
  return {
    ok: true,
    value: {
      kind: row.kind === 'engine' ? 'engine' : 'client',
      person: String(row.person),
      device: String(row.device),
    },
  };
}

const warned = new WeakSet<FastifyInstance>();
export function address(req: FastifyRequest, warn = true) {
  const direct = req.raw.socket.remoteAddress ?? req.ip;
  const forwarded = req.headers['x-forwarded-for'];
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(direct)) return direct;
  if (typeof forwarded === 'string' && isIP(forwarded)) return forwarded;
  if (warn && !warned.has(req.server)) {
    warned.add(req.server);
    reportFault('proxy', Object.assign(new Error(), { code: 'MISSING_PROXY_ADDRESS' }));
  }
  return 'unknown';
}
export function source(req: FastifyRequest, warn = true) {
  return networkPrefix(address(req, warn));
}
export function networkPrefix(ip: string) {
  if (isIP(ip) !== 6 || ip.includes('%')) return ip;
  const first = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const [left, right] = first.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  return `${[...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].slice(0, 4).join(':')}::/64`;
}
export function createLimiter(clock: () => number) {
  const limits = new Map<string, { until: number; count: number }>();
  const rules = new Map([
    ['/v2/auth/google/start', 'oauth'],
    ['/v2/auth/github/start', 'oauth'],
    ['/v2/auth/passkey/options', 'passkey'],
    ['/v2/join', 'join'],
    ['/v2/desktop/start', 'desktop'],
    ['/v2/challenges', 'challenge'],
    ['/v2/engine-removals', 'removal'],
  ]);
  return (req: FastifyRequest) => {
    const rule = rules.get(req.routeOptions.url ?? '');
    if (!rule) return;
    const key = rule + source(req),
      now = clock();

    const prev = limits.get(key);
    if (!prev || prev.until <= now) {
      limits.delete(key);
      const oldest = limits.keys().next();
      if (limits.size >= 10000 && !oldest.done) limits.delete(oldest.value);
      limits.set(key, { until: now + 60000, count: 1 });
    } else
      check(++prev.count <= (['challenge', 'oauth', 'passkey'].includes(rule) ? 300 : 60), 'limit');
  };
}
