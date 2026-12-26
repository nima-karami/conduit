import { networkTransaction } from '@conduit/node-support/database';
import type { CloudBody } from '@conduit/protocol/network/cloud-api';
import { check } from '../identity/sessions';
import type { CloudContext } from '../module';
import { agreedTo } from '../people/agreed';

type Report = CloudBody<'POST heartbeat'>;
type Kept = Report['sessions'][number] & { agreed?: string[] };
export function heartbeat(ctx: CloudContext, machine: string, owner: string, page: Report) {
  const { db, clock } = ctx;
  networkTransaction(db, () => {
    const prev = db
      .prepare('SELECT * FROM reports WHERE machine=? AND report=?')
      .get(machine, page.report);
    const sessions: Kept[] = prev ? JSON.parse(String(prev.sessions)) : [];
    let connections: Report['connections'] = prev ? JSON.parse(String(prev.connections)) : [];
    const agreed = new Map(
      (page.agreed ?? []).flatMap((group) =>
        group.sessions.map((session) => [session, group.people] as const),
      ),
    );
    sessions.push(...page.sessions.map((s) => ({ ...s, agreed: agreed.get(s.session) })));
    connections.push(...page.connections);
    check(sessions.length <= 1000 && connections.length <= 20000, 'limit');
    check(new Set(sessions.map((s) => s.session)).size === sessions.length, 'invalid');
    check(
      page.connections.every(
        (c) => c.to.machine === machine || (c.kind === 'messages' && c.from.machine === machine),
      ),
      'invalid',
    );
    db.prepare('DELETE FROM reports WHERE machine=?').run(machine);
    if (!page.last) {
      db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(
        machine,
        page.report,
        JSON.stringify(sessions),
        JSON.stringify(connections),
        clock(),
      );
      return;
    }
    const reported = new Set(sessions.map((s) => s.session));
    connections = connections.filter((c) => {
      const local = c.kind === 'messages' ? c.from : c.to;
      return local.machine === machine && reported.has(local.session);
    });
    const controls = db.prepare(
      "SELECT 1 FROM grants WHERE recipient=? AND level IN ('control','control-start') AND resource IN (?,?)",
    );
    for (const s of sessions) {
      if (
        s.controller &&
        s.controller !== owner &&
        !controls.get(
          s.controller,
          JSON.stringify({ kind: 'machine', id: machine }),
          JSON.stringify({ kind: 'session', machine, session: s.session }),
        )
      )
        s.controller = null;
    }
    const old = db.prepare('SELECT * FROM presence WHERE machine=?').get(machine);
    let changed =
      !old?.online ||
      old.info !== JSON.stringify(page.machine) ||
      old.connections !== JSON.stringify(connections);
    const remote = Number(page.machine.remoteAccess);
    db.prepare('INSERT OR REPLACE INTO presence VALUES(?,?,?,?,?,1)').run(
      machine,
      clock(),
      remote,
      JSON.stringify(page.machine),
      JSON.stringify(connections),
    );
    db.prepare('UPDATE devices SET name=? WHERE id=?').run(page.machine.name, machine);
    if ((old?.remote ?? 1) !== remote) db.exec('UPDATE revisions SET access=access+1');
    const previous = new Map(
      db
        .prepare('SELECT session,value FROM live_sessions WHERE machine=?')
        .all(machine)
        .map((r) => [String(r.session), String(r.value)]),
    );
    const save = db.prepare('INSERT OR REPLACE INTO live_sessions VALUES(?,?,?)');
    const assigned = db.prepare('SELECT space FROM assigned WHERE machine=? AND session=?');
    const unassign = db.prepare('DELETE FROM assigned WHERE machine=? AND session=?');
    const withdrawn = db.prepare('SELECT space FROM withdrawn WHERE machine=? AND session=?');
    const forget = db.prepare('DELETE FROM withdrawn WHERE machine=? AND session=?');
    for (const { agreed = [], ...entry } of sessions) {
      const { session, space } = entry;
      const prior = previous.get(session),
        value = JSON.stringify(entry);
      previous.delete(session);
      if (prior !== value) {
        changed = true;
        save.run(machine, session, value);
      }
      let at = assigned.get(machine, session)?.space;
      // Moved on its machine. Otherwise a different space here is a move this engine hasn't heard of.
      if (at && at !== space && prior && JSON.parse(prior).space !== space) {
        unassign.run(machine, session);
        at = undefined;
      }
      const out = withdrawn.get(machine, session)?.space;
      if (out && out !== space) forget.run(machine, session);
      if (
        !space ||
        at ||
        out === space ||
        !ctx.spaceMembers(space).includes(owner) ||
        !agreedTo(ctx, space, owner, agreed)
      )
        continue;
      check(
        Number(db.prepare('SELECT count(*) AS n FROM assigned WHERE space=?').get(space)?.n) < 1500,
        'limit',
      );
      db.prepare('INSERT INTO assigned VALUES(?,?,?)').run(machine, session, space);
    }
    // While remote access is off nothing is reported, and a session taken out must still be out afterwards.
    if (page.machine.remoteAccess)
      db.prepare(
        'DELETE FROM withdrawn WHERE machine=? AND session NOT IN (SELECT session FROM live_sessions WHERE machine=?)',
      ).run(machine, machine);
    for (const session of previous.keys()) {
      db.prepare('DELETE FROM live_sessions WHERE machine=? AND session=?').run(machine, session);
      unassign.run(machine, session);
      db.prepare('DELETE FROM grants WHERE resource=?').run(
        JSON.stringify({ kind: 'session', machine, session }),
      );
    }
    if (changed || previous.size) {
      db.prepare('INSERT OR IGNORE INTO directory_dirty VALUES(?)').run(machine);
      db.exec('UPDATE directory_revision SET value=value+1');
    }
  });
}
