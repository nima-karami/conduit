import { type MachineLoad, machineCapacity } from '@conduit/protocol/network/machine-facts';
import type { FastifyInstance } from 'fastify';
import { check, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
import { grants } from '../people/grants';

const WANTED_MS = 15_000;
const ASK_AGAIN_MS = 10_000;
const SERVED_MS = 20_000;
const KEPT_MS = 60_000;

/** Load is held here and nowhere else, so it is in no database and no backup. */
export function createMachineFacts(ctx: CloudContext): {
  register(app: FastifyInstance): void;
  forget(machine: string): void;
  tick(now: number): void;
} {
  const { db, clock } = ctx;
  const samples = new Map<string, { load: MachineLoad; at: number }>();
  const asks = new Map<string, { asked: number; told: number | null }>();

  const wanted = (machine: string, now: number) => {
    const ask = asks.get(machine);
    return ask !== undefined && now - ask.asked < WANTED_MS;
  };

  /** What a later or damaged version wrote must not fail the whole list. */
  function capacityOf(stored: unknown) {
    try {
      return machineCapacity.safeParse(JSON.parse(String(stored))).data ?? null;
    } catch {
      return null;
    }
  }

  function ask(machine: string, now: number) {
    const sample = samples.get(machine);
    const stale = !sample || now - sample.at > ASK_AGAIN_MS;
    let told = asks.get(machine)?.told ?? null;
    if ((!wanted(machine, now) || stale) && (told === null || now - told >= ASK_AGAIN_MS)) {
      told = now;
      ctx.notify(machine, { t: 'load-wanted' });
    }
    asks.set(machine, { asked: now, told });
  }

  return {
    register(app) {
      const route = routes(app, ctx);
      route('GET machines', ({ person, caller }) => {
        const forAgents = caller.kind === 'engine';
        // Only a grant on a machine as a whole: what opens its row in the directory.
        const shared = grants(ctx, person).flatMap((g) =>
          g.to === person && g.on.kind === 'machine' && (!forAgents || g.agentsToo)
            ? [g.on.id]
            : [],
        );
        // Not view(): that reads every session, and this is asked every few seconds.
        const rows = db
          .prepare(
            "SELECT d.id,d.added,d.icon,d.capacity,p.at,p.remote,p.online FROM devices d LEFT JOIN presence p ON p.machine=d.id WHERE d.kind='engine' AND d.revoked=0 AND d.id IS NOT ? AND (d.person=? OR d.id IN (SELECT value FROM json_each(?))) ORDER BY d.rowid LIMIT 1000",
          )
          // A machine asks about the others: it measures itself.
          .all(forAgents ? caller.device : null, person, JSON.stringify(shared));
        const now = clock();
        return {
          machines: rows.map((row) => {
            const id = String(row.id);
            ask(id, now);
            const sample = samples.get(id);
            const served =
              sample &&
              now - sample.at <= SERVED_MS &&
              row.online &&
              now - Number(row.at) < 45_000 &&
              row.remote;
            return {
              id,
              added: row.added,
              icon: row.icon,
              capacity: capacityOf(row.capacity),
              load: served ? sample.load : null,
            };
          }),
        };
      });
      route('PUT machines/:id/icon', ({ person, params, body }) => {
        check(
          db
            .prepare(
              "UPDATE devices SET icon=? WHERE id=? AND person=? AND kind='engine' AND revoked=0",
            )
            .run(body.icon, params.id, person).changes,
        );
        return {};
      });
      route('PUT engine-capacity', ({ caller, body }) => {
        check(
          db
            .prepare("UPDATE devices SET capacity=? WHERE id=? AND kind='engine' AND revoked=0")
            .run(JSON.stringify(body), caller.device ?? null).changes,
        );
        return {};
      });
      route('POST engine-load', ({ caller, body }) => {
        const machine = caller.device;
        check(machine);
        // A machine that never sent a heartbeat has not said that remote access is off.
        if (db.prepare('SELECT remote FROM presence WHERE machine=?').get(machine)?.remote === 0) {
          samples.delete(machine);
          return { wanted: false };
        }
        const now = clock();
        samples.set(machine, { load: body, at: now });
        return { wanted: wanted(machine, now) };
      });
    },
    forget(machine) {
      samples.delete(machine);
    },
    tick(now) {
      for (const [machine, sample] of samples)
        if (sample.at <= now - KEPT_MS) samples.delete(machine);
      for (const [machine, mark] of asks) if (mark.asked <= now - KEPT_MS) asks.delete(machine);
    },
  };
}
