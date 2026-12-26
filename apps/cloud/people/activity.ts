import { networkTransaction } from '@conduit/node-support/database';
import { activityEntry } from '@conduit/protocol/network/cloud-api';
import type { FastifyInstance } from 'fastify';
import { check, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
export function registerActivity(app: FastifyInstance, ctx: CloudContext) {
  const route = routes(app, ctx),
    { db } = ctx;
  route('GET networks/:id/activity', ({ params, person }) => {
    check(ctx.permit(person, params.id, 'activity.see'));
    return db
      .prepare('SELECT value FROM activity WHERE network=? ORDER BY rowid DESC LIMIT 200')
      .all(params.id)
      .map((r) => JSON.parse(String(r.value)));
  });
  route('POST engine-activity', ({ body, caller, person }) =>
    networkTransaction(db, () => {
      const machine = caller.device;
      check(machine);
      const { who, id, what, session } = body;
      const on = { kind: 'session', machine, session } as const;
      if (
        db
          .prepare(
            "SELECT 1 FROM activity WHERE json_extract(value,'$.id')=? AND json_extract(value,'$.on.machine')=?",
          )
          .get(id, machine)
      )
        return {};
      const networks =
        what === 'control-ended'
          ? db
              .prepare(
                'DELETE FROM control_history WHERE machine=? AND session=? AND person=? RETURNING network',
              )
              .all(machine, session, who)
          : db
              .prepare(`SELECT network FROM grants WHERE author=? AND recipient=? AND level!='view' AND (json_extract(resource,'$.id')=? OR resource=?)
 UNION SELECT network FROM brought WHERE machine=? AND person=?
 UNION SELECT network FROM homes WHERE person=? AND ?=?`)
              .all(person, who, machine, JSON.stringify(on), machine, who, person, person, who);
      check(networks.length);
      for (const row of networks) {
        const network = String(row.network);
        if (what === 'control-given')
          db.prepare('INSERT OR IGNORE INTO control_history VALUES(?,?,?,?)').run(
            network,
            machine,
            session,
            who,
          );
        const entry = activityEntry.parse({ id, who, what, on, at: ctx.clock() });
        db.prepare('INSERT INTO activity VALUES(?,?)').run(network, JSON.stringify(entry));
      }
      return {};
    }),
  );
}
