import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withTrace } from '@conduit/node-support/trace';
import type { Caller } from '@conduit/protocol/network/cloud-api';
import { LIBRARY_CHANGE_BYTES, libraryRoutes } from '@conduit/protocol/network/library';
import { httpStatus, id, type NetworkResult } from '@conduit/protocol/network/result';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { reportFault } from '../fault';
import { Failure } from '../identity/sessions';
import type { CloudContext, CloudModule } from '../module';
import { callerTrace } from '../requests';
import { approve, pendingApprovals } from './approval';
import { author, getChange, resolveChange, restore, submit } from './changes';
import { access, collectionForFolder, setCollection } from './collections';
import { erase } from './erase';
import { createFriction } from './friction';
import { createVersionGit, type VersionGit } from './git';
import { cleanPayloads, loadChange } from './payloads';
import {
  checkpoint,
  client,
  createStore,
  member,
  publish,
  Refusal,
  refuseUnless,
  type Scope,
  sql,
  version,
} from './versions';

type Route = keyof typeof libraryRoutes;
type Params = { network: string; id?: string; n?: number };
const params = z.strictObject({
  network: id,
  id: z.optional(id),
  n: z.coerce.number().int().nonnegative().optional(),
});
async function dispatch(
  s: Scope,
  key: Exclude<Route, 'GET pending-approvals'>,
  p: Params,
  input: unknown,
  query: unknown,
) {
  const { caller, db, git } = s;
  const { actor, allows, visible, readable, describe } = access(s);
  const target = p.id ?? '';
  const friction = createFriction(
    db,
    () => s.ctx.clock(),
    (id) => {
      const c = db.get('change', id);
      return !!c && readable(c);
    },
  );
  switch (key) {
    case 'GET friction': {
      const { before, session, handled } = libraryRoutes[key].query.parse(query);
      if (caller.kind === 'engine') refuseUnless(session, 'no_access');
      else client(s);
      const page = friction.list(before, handled === undefined ? undefined : handled === 'true');
      return {
        more: page.more,
        entries: page.entries.map((entry) => ({ ...entry, by: actor(entry.by) })),
      };
    }
    case 'POST friction': {
      const data = libraryRoutes[key].body.parse(input);
      refuseUnless(caller.kind === 'client' || !!data.session, 'no_access');
      return friction.add(data, author(s, data.session));
    }
    case 'PATCH friction/:id': {
      client(s);
      const resolution = libraryRoutes[key].body.parse(input);
      if (resolution.change) getChange(s, resolution.change);
      return friction.mark(target, resolution);
    }

    case 'GET current': {
      const head = db.current();
      return head && describe(head);
    }
    case 'GET history': {
      const { before } = libraryRoutes[key].query.parse(query);
      return db
        .list('version')
        .filter((v) => before === undefined || v.n < before)
        .map(describe);
    }
    case 'GET versions/:n/tree':
    case 'GET versions/:n/file': {
      const tree = await git.tree(version(s, Number(p.n))?.commit);
      member(s);
      const accessAfter = access(s);
      if (key === 'GET versions/:n/tree')
        return [...tree.values()].filter((e) => accessAfter.allows(e.path));
      const { path } = libraryRoutes[key].query.parse(query);
      const entry = tree.get(path);
      refuseUnless(entry && allows(path), 'not_found');
      const data = await git.read(entry.oid);
      member(s);
      refuseUnless(access(s).allows(path), 'not_found');
      return data;
    }
    case 'GET collections':
      return visible;
    case 'GET collections/:id/connect':
      return collectionForFolder(s, target);
    case 'PUT collections/:id': {
      const { expected, ...definition } = libraryRoutes[key].body.parse(input);
      return setCollection(s, target, definition, expected);
    }
    case 'DELETE collections/:id':
      return setCollection(s, target, undefined, libraryRoutes[key].body.parse(input).expected);
    case 'GET changes':
      return db
        .list('change')
        .filter(readable)
        .map(({ files, restoreHash: _hash, ...c }) => ({
          ...c,
          names: files.slice(0, 3).map((f) => (f.kind === 'rename' ? f.to : f.path)),
          count: files.length,
          author: actor(c.author),
        }));
    case 'GET changes/:id': {
      const c = await loadChange(s, getChange(s, target));
      member(s);
      getChange(s, target);
      return { ...c, author: access(s).actor(c.author) };
    }
    case 'POST changes':
      return submit(s, libraryRoutes[key].body.parse(input));
    case 'POST changes/:id/approve-options':
      return approve(s, target);
    case 'POST changes/:id/approve':
      return approve(s, target, libraryRoutes[key].body.parse(input).assertion);
    case 'POST changes/:id/withdraw':
      return resolveChange(s, target, 'withdrawn');
    case 'POST changes/:id/decline':
      return resolveChange(s, target, 'declined', libraryRoutes[key].body.parse(input).reason);
    case 'POST restore': {
      const b = libraryRoutes[key].body.parse(input);
      return restore(s, b.version, b.paths, b.id);
    }
    case 'POST erase-options': {
      const b = libraryRoutes[key].body.parse(input);
      return erase(s, b.path, b.paths);
    }
    case 'POST erase': {
      const b = libraryRoutes[key].body.parse(input);
      return erase(s, b.path, b.paths, b.assertion);
    }
    case 'GET applied':
      return db
        .list('applied')
        .flat()
        .filter(
          (a) =>
            s.ctx.permit(caller.person, s.network, 'people.see-all') ||
            s.ctx.devicesOf(caller.person).includes(a.machine),
        );
    case 'PUT applied': {
      refuseUnless(caller.kind === 'engine', 'no_access');
      const machine = caller.device;
      db.save(
        'applied',
        machine,
        libraryRoutes[key].body.parse(input).map((a) => ({ ...a, machine })),
      );
      return {};
    }
  }
}

export function createLibraryModule(ctx: CloudContext): CloudModule {
  const repos = new Map<string, VersionGit>(),
    queues = new Map<string, Promise<void>>();
  async function serial<T>(network: string, fn: () => Promise<T>) {
    const before = queues.get(network);
    let release: () => void = () => {};
    const tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    queues.set(network, tail);
    try {
      await before;
      return await fn();
    } finally {
      release();
      if (queues.get(network) === tail) queues.delete(network);
    }
  }
  ctx.onLifecycle((event) => {
    const db = createStore(ctx, event.network);
    if (event.t === 'network-deleted') {
      ctx.db.prepare('DELETE FROM library_records WHERE network=?').run(event.network);
      db.save('deleted', 'network', true);
      return;
    }
    for (const c of db.list('collection')) {
      if (event.t === 'person-removed') c.people = c.people.filter((p) => p.id !== event.person);
      else c.spaces = c.spaces.filter((space) => space !== event.space);
      db.save('collection', c.id, c);
    }
    if (event.t === 'person-removed')
      for (const device of ctx.devicesOf(event.person)) db.remove('applied', device);
  });

  const callers = new WeakMap<FastifyRequest, Caller>();
  async function repository(network: string) {
    const git = repos.get(network) ?? (await createVersionGit(join(ctx.libraryRoot, network)));
    repos.set(network, git);
    return git;
  }
  function fault(where: { route: string } | { task: string }, error: unknown) {
    // Only a failed git step has these, and its exit code.
    const { code, operation, diagnostic } = (error ?? {}) as Record<string, unknown>;
    const git = operation
      ? { exit: typeof code === 'number' ? code : undefined, step: operation, reason: diagnostic }
      : {};
    return reportFault('library', error, { ...where, ...git });
  }
  async function sweep(startup = false) {
    const ids = new Set(
      ctx.db
        .prepare(
          "SELECT DISTINCT network FROM library_records WHERE category IN ('deleted','publish')",
        )
        .all()
        .map((row) => String(row.network)),
    );
    if (startup) {
      try {
        for (const name of await readdir(ctx.libraryRoot))
          if (id.safeParse(name).success) ids.add(name);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') fault({ task: 'startup' }, e);
      }
    }
    for (const network of ids) {
      try {
        id.parse(network);
        await serial(network, async () => {
          const db = createStore(ctx, network);
          if (db.get('deleted', 'network')) {
            repos.delete(network);
            await rm(join(ctx.libraryRoot, network), { recursive: true, force: true });
            checkpoint(ctx);
            db.remove('deleted', 'network');
            checkpoint(ctx);
            return;
          }
          const git = await repository(network);
          cleanPayloads({ ctx, network, db });
          await publish({ ctx, db, git });
        });
      } catch (e) {
        fault({ task: 'maintenance' }, e);
      }
    }
  }
  let cleanup: Promise<void> | undefined;
  return {
    migrations: [{ name: 'library-v2', sql }],
    register(app) {
      app.addHook('onReady', async () => {
        cleanup = sweep(true)
          .catch((e) => {
            fault({ task: 'startup' }, e);
          })
          .finally(() => {
            cleanup = undefined;
          });
      });
      for (const key of Object.keys(libraryRoutes) as Route[]) {
        const [method, path] = key.split(' ');
        const route = libraryRoutes[key];
        app.route({
          method: method as 'POST' | 'GET' | 'DELETE' | 'PUT' | 'PATCH',
          url: `/v2/library/:network/${path}`,
          ...(key === 'POST changes' ? { bodyLimit: LIBRARY_CHANGE_BYTES * 7 } : {}),
          async onRequest(req, reply) {
            const auth = ctx.authenticate(req);
            if (!auth.ok) return reply.code(httpStatus(auth)).send(auth);
            callers.set(req, auth.value);
          },
          async handler(req, reply) {
            const answer = (r: NetworkResult<unknown>) => reply.code(httpStatus(r)).send(r);
            try {
              const parsed = params.safeParse(req.params);
              const body = route.body.safeParse(req.body === undefined ? {} : req.body);
              const query = ('query' in route ? route.query : z.strictObject({})).safeParse(
                req.query,
              );
              refuseUnless(parsed.success && body.success && query.success);
              const p = parsed.data,
                network = p.network,
                input = body.data;
              const caller = callers.get(req);
              refuseUnless(caller, 'signed_out');
              const value = await serial(network, async () => {
                refuseUnless(ctx.members(network).includes(caller.person), 'no_access');
                const base = {
                  ctx,
                  network,
                  caller,
                  db: createStore(ctx, network),
                };
                if (key === 'GET pending-approvals')
                  return libraryRoutes[key].result.parse(pendingApprovals(base));
                const scope = { ...base, git: await repository(network) };
                if (key === 'POST changes/:id/approve' || key === 'POST erase')
                  await publish(scope);
                member(scope);
                return route.result.parse(await dispatch(scope, key, p, input, req.query));
              });
              return answer({ ok: true, value });
            } catch (e) {
              if (e instanceof Failure) throw e;
              if (e instanceof Refusal)
                return answer({ ok: false, error: e.code, current: e.current });
              const where = { route: `${method} library/:network/${path}` };
              return answer(withTrace(callerTrace(req), () => fault(where, e)));
            }
          },
        });
      }
    },
    tick() {
      cleanup ??= sweep()
        .catch((e) => {
          fault({ task: 'maintenance' }, e);
        })
        .finally(() => {
          cleanup = undefined;
        });
    },
    async close() {
      await Promise.all(queues.values());
      await cleanup;
      await sweep();
    },
  };
}
