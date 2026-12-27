import { chmod, mkdir, readFile } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { networkTransaction } from '@conduit/node-support/database';
import { isCloudOrigin } from '@conduit/protocol/network/cloud-caller';
import { parseStrictJson } from '@conduit/protocol/strict-json';
import fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createDirectoryModule } from './directory/module';
import { createRouting } from './directory/snapshots';
import { reportFault } from './fault';
import { createContext, type Mailer } from './identity/accounts';
import { createSigner } from './identity/devices';
import { createIdentityModule } from './identity/module';
import type { Providers } from './identity/providers';
import {
  check,
  cookie,
  createLimiter,
  errors,
  Failure,
  hash,
  setCookie,
} from './identity/sessions';
import { createLibraryModule } from './library/module';
import { cloudLog, recordCrashes } from './log';
import { createMailer } from './mail/email';
import { createMailModule } from './mail/module';
import type { CloudContext, CloudModule } from './module';
import { createBackup } from './operations/backup';
import { listenForBackup } from './operations/control';
import { createHealthModule } from './operations/health';
import { registerInstallers } from './operations/installers';
import { RecoveryDatabase, trackRemovals } from './operations/removals';
import { createPeopleModule } from './people/module';
import { createNetworkRelay } from './relay';
import { type RequestLimits, requestSlots } from './request-slots';
import { trackRequests } from './requests';

export function startProductionCloud(options: Omit<Parameters<typeof startCloud>[0], 'modules'>) {
  return startCloud({ ...options, modules: [createLibraryModule] });
}

export async function runServer(args: string[]) {
  recordCrashes();
  if (args.length !== 2 || args[0] !== '--config') throw Error('Expected --config <file>');
  const provider = z.strictObject({
    issuer: z.string().optional(),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
  });
  const config = z
    .strictObject({
      origin: z.string().refine(isCloudOrigin),
      data: z.string().min(1),
      port: z.int().min(0).max(65535),
      providers: z.strictObject({ github: provider.optional(), google: provider.optional() }),
      removalLog: z.string().min(1).optional(),
      smtpUrl: z.string().optional(),
      mailFrom: z.email().optional(),
    })
    .parse(parseStrictJson(await readFile(args[1], 'utf8')));
  const server = await startProductionCloud({
    ...config,
    installerDir: join(dirname(resolve(process.argv[1])), 'installer'),
  });
  let stopControl: (() => void) | undefined;
  if (process.platform !== 'win32') {
    try {
      stopControl = await listenForBackup(config.data, server.backup, server.forget);
    } catch (error) {
      await server.close();
      throw error;
    }
  }
  cloudLog.event('cloud.ready', { port: Number(new URL(server.url).port) });
  const stop = () => {
    if (stopping) return;
    stopping = true;
    stopControl?.();
    void server
      .close()
      .catch((error: unknown) => {
        reportFault('stop', error);
        process.exitCode = 1;
      })
      .finally(() => {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
      });
  };
  let stopping = false;
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

export async function startCloud(options: {
  data: string;
  origin: string;
  port: number;
  clock?: () => number;
  providers: Providers;
  mailer?: Mailer;
  removalLog?: string;
  smtpUrl?: string;
  mailFrom?: string;
  notify?: CloudContext['notify'];
  installerDir?: string;
  modules?: ((ctx: CloudContext) => CloudModule)[];
  requestLimits?: Partial<RequestLimits>;
}) {
  const { data, origin } = options;
  await mkdir(data, { recursive: true, mode: 0o700 });
  await chmod(data, 0o700);
  const file = join(data, 'cloud.sqlite');
  const db = new RecoveryDatabase(file);
  await chmod(file, 0o600);
  db.exec(
    'PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;',
  );
  const app = fastify({
    logger: false,
    bodyLimit: 1024 * 1024,
    routerOptions: { maxParamLength: 2048 },
    connectionTimeout: 30000,
    requestTimeout: 30000,
    http: { headersTimeout: 10000, connectionsCheckingInterval: 1000 },
  });
  app.server.maxConnections = 2000;
  // Ahead of every hook and route, so that no refusal goes uncounted.
  const requests = trackRequests(app, cloudLog);
  // Browsers connect ahead of need. Node counts such a connection as busy, so a stop would wait for it.
  const unused = new Set<Socket>();
  let stopping = false;
  app.server.on('connection', (socket) => {
    if (stopping) {
      socket.destroy();
      return;
    }
    unused.add(socket);
    socket.once('close', () => unused.delete(socket));
  });
  app.server.on('request', ({ socket }) => unused.delete(socket));
  app.server.on('upgrade', ({ socket }) => unused.delete(socket));
  app.addHook('preClose', async () => {
    stopping = true;
    for (const socket of unused) socket.destroy();
  });
  const limit = createLimiter(options.clock ?? Date.now);
  let pinning = false;
  function refuseWhilePinned(req: FastifyRequest, reply: FastifyReply) {
    if (!pinning || req.routeOptions.url === '/v2/heartbeat') return;
    if (req.method === 'GET' && !req.url.startsWith('/v2/auth/')) return;
    requests.deliberate(reply.raw);
    throw new Failure('cloud_unreachable');
  }
  let backingUp: Promise<void> | undefined;
  const running = new Set<Promise<unknown>>();
  app.addHook('onRoute', (route) => {
    const handler = route.handler;
    route.handler = async function (req, reply) {
      refuseWhilePinned(req, reply);
      const task = Promise.resolve().then(() => handler.call(this, req, reply));
      running.add(task);
      try {
        return await task;
      } finally {
        running.delete(task);
      }
    };
  });
  app.addHook('onRequest', async (req, reply) => {
    refuseWhilePinned(req, reply);
    limit(req);
  });
  requestSlots(app, options.requestLimits);
  errors(app);
  // Readers of one body must agree on what it says: a repeated name is refused, not resolved.
  const json = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(body));
      parseStrictJson(text, text.length);
    } catch {
      done(Object.assign(Error('Invalid JSON'), { statusCode: 400 }));
      return;
    }
    json(req, text, done);
  });
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    check(req.host === new URL(origin).host);
    check(req.headers.origin === undefined || req.headers.origin === origin);
    if (req.method !== 'GET' && req.headers.cookie) check(req.headers.origin === origin);
  });

  const clock = options.clock ?? Date.now,
    libraryRoot = join(data, 'library');
  let relay: Awaited<ReturnType<typeof createNetworkRelay>>;
  const { ctx, emit } = createContext(db, clock, libraryRoot, origin, (device, event) => {
    options.notify?.(device, event);
    relay.notify(device, event);
  });
  const canRoute = createRouting(ctx);
  const modules: CloudModule[] = [];
  let journal: ReturnType<typeof trackRemovals> | undefined;
  let timer: NodeJS.Timeout | undefined;
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await Promise.allSettled([...running, ...(backingUp ? [backingUp] : [])]);
    try {
      for (const m of modules.reverse()) await m.close();
    } finally {
      try {
        journal?.close();
      } finally {
        db.close();
        cloudLog.close();
      }
    }
  });
  try {
    await mkdir(libraryRoot, { recursive: true, mode: 0o700 });
    const signer = await createSigner(data);
    const mailer =
      options.mailer ??
      (options.smtpUrl
        ? createMailer(options.smtpUrl, options.mailFrom ?? `conduit@${new URL(origin).hostname}`)
        : undefined);
    modules.push(createIdentityModule(ctx, { ...options, signer, emit, mailer }));
    modules.push(createPeopleModule(ctx, { ...options, emit, mailer }));
    modules.push(createDirectoryModule(ctx, { signer, origin, canRoute, relay: () => relay }));
    modules.push(createMailModule(ctx, createRouting(ctx, true)));
    modules.push(
      createHealthModule(ctx, {
        data,
        log: cloudLog,
        requests: requests.counted,
        relay: () => relay,
      }),
    );
    for (const create of options.modules ?? []) modules.push(create(ctx));
    networkTransaction(db, () => {
      db.exec('CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)');
      for (const m of modules)
        for (const migration of m.migrations) {
          if (db.prepare('INSERT OR IGNORE INTO migrations VALUES(?)').run(migration.name).changes)
            db.exec(migration.sql);
        }
    });
    app.addHook('onRequest', async (req, reply) => {
      const session = cookie(req, 'session');
      if (
        session &&
        !req.headers.authorization &&
        db
          .prepare('UPDATE sessions SET expires=? WHERE token=? AND browser=1 AND expires>?')
          .run(clock() + 2592000000, hash(session), clock()).changes
      )
        setCookie(reply, 'session', session, 2592000);
    });
    await registerInstallers(app, origin, options.installerDir);
    journal = trackRemovals(db, options.removalLog ?? join(data, 'removals.sqlite'));
    relay = await createNetworkRelay(app.server, ctx, origin, canRoute);
    app.addHook('preClose', async () => relay.close());
    for (const m of modules) m.register(app);
    const tick = () => {
      if (pinning) return;
      for (const m of modules)
        try {
          m.tick?.(clock());
        } catch (error) {
          reportFault('tick', error);
        }
    };
    tick();
    timer = setInterval(tick, 1000);
    const url = await app.listen({ host: '127.0.0.1', port: options.port });
    async function backup(destination: string) {
      check(!backingUp, 'conflict');
      pinning = true;
      backingUp = Promise.allSettled([...running]).then(() => {
        if (!journal) throw Error('Recovery journal unavailable');
        const id = journal.mark();
        return createBackup(ctx, destination, () => {
          pinning = false;
        })
          .then(() => journal?.publish(id))
          .catch((error) => {
            journal?.forget(id);
            throw error;
          });
      });
      try {
        await backingUp;
      } finally {
        pinning = false;
        backingUp = undefined;
      }
    }
    function forget(source: string) {
      check(!backingUp, 'conflict');
      if (!journal) throw Error('Recovery journal unavailable');
      journal.forgetBackup(source);
    }
    return { app, url, ctx, tick, backup, forget, close: () => app.close() };
  } catch (error) {
    await app.close();
    throw error;
  }
}
