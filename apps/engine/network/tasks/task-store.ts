import type { DatabaseSync } from 'node:sqlite';
import { networkTransaction } from '@conduit/node-support/database';
import type { Connection, SessionAddress } from '@conduit/protocol/network/directory';
import { type NetworkResult, id as networkId } from '@conduit/protocol/network/result';
import { TASK_CHAIN_MAX, type Task, task } from '@conduit/protocol/network/tasks';
import { delegate, same } from './chain';

const retention = 30 * 86400000;
const sender = "json_extract(chain,'$[#-2].machine')";
const denied = { ok: false, error: 'no_access' } as const;
const ok = <T>(value: T) => ({ ok: true, value }) as const;
const conflict = { ok: false, error: 'conflict' } as const;
type Grant = { person: string; action: 'session.start' | 'message' };
function sameChain(a: SessionAddress[], b: SessionAddress[]) {
  return a.length === b.length && a.every((s, i) => same(s, b[i]));
}
function parse(row: Record<string, unknown>): Task {
  return task.parse({ id: row.id, chain: JSON.parse(String(row.chain)), state: row.state });
}
export function createTaskStore(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS engine_tasks(
 id TEXT PRIMARY KEY, chain TEXT NOT NULL, state TEXT NOT NULL, activity INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS engine_task_grants(
 task TEXT PRIMARY KEY REFERENCES engine_tasks(id) ON DELETE CASCADE,
 person TEXT NOT NULL, action TEXT NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS engine_task_reports(
 task TEXT PRIMARY KEY REFERENCES engine_tasks(id) ON DELETE CASCADE,
 digest TEXT NOT NULL, delivery TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0
 ) STRICT;
 CREATE TABLE IF NOT EXISTS engine_task_agents(
 machine TEXT NOT NULL, session TEXT NOT NULL, task TEXT NOT NULL REFERENCES engine_tasks(id),
 PRIMARY KEY(machine,session,task)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS engine_ended_tasks(
 id TEXT PRIMARY KEY, sender TEXT NOT NULL, activity INTEGER NOT NULL
 ) STRICT;
 CREATE TABLE IF NOT EXISTS engine_asked(
 id TEXT PRIMARY KEY, machine TEXT NOT NULL, chain TEXT NOT NULL, at INTEGER NOT NULL
 ) STRICT;
 CREATE INDEX IF NOT EXISTS ended_age ON engine_ended_tasks(activity);
 CREATE INDEX IF NOT EXISTS ended_sender ON engine_ended_tasks(sender,activity);
 CREATE INDEX IF NOT EXISTS by_task ON engine_task_agents(task);
 CREATE INDEX IF NOT EXISTS by_state ON engine_tasks(state,activity);
 CREATE INDEX IF NOT EXISTS active_sender ON engine_tasks(${sender}) WHERE state='active';
 CREATE INDEX IF NOT EXISTS finished_sender ON engine_tasks(${sender},activity) WHERE state!='active';
 CREATE INDEX IF NOT EXISTS finished_age ON engine_tasks(activity) WHERE state!='active'`);
  const expired = [
    db.prepare("DELETE FROM engine_tasks WHERE state!='active' AND activity<=?"),
    db.prepare('DELETE FROM engine_ended_tasks WHERE activity<=?'),
    db.prepare('DELETE FROM engine_asked WHERE at<=?'),
  ];
  function expire() {
    const before = Date.now() - retention;
    for (const statement of expired) statement.run(before);
  }
  const surplus = `FROM engine_tasks WHERE state!='active' AND ${sender}=?
    ORDER BY activity DESC,rowid DESC LIMIT -1 OFFSET 1000`;
  // The id outlives the details, or a replay could bring the task back.
  const keep = db.prepare(
    `INSERT OR IGNORE INTO engine_ended_tasks SELECT id,${sender},activity ${surplus}`,
  );
  const drop = db.prepare(`DELETE FROM engine_tasks WHERE rowid IN (SELECT rowid ${surplus})`);
  const forget = db.prepare(`DELETE FROM engine_ended_tasks WHERE rowid IN (
    SELECT rowid FROM engine_ended_tasks WHERE sender=? ORDER BY activity DESC,rowid DESC LIMIT -1 OFFSET 10000)`);
  const wasEnded = db.prepare('SELECT 1 FROM engine_ended_tasks WHERE id=?');
  function trim(machine: string) {
    keep.run(machine);
    drop.run(machine);
    forget.run(machine);
  }
  const count = db.prepare(
    `SELECT count(*) AS n FROM engine_tasks WHERE state='active' AND ${sender}=?`,
  );
  networkTransaction(db, () => {
    expire();
    for (const row of db
      .prepare(`SELECT DISTINCT ${sender} AS machine FROM engine_tasks WHERE state!='active'`)
      .all())
      trim(String(row.machine));
  });
  const get = db.prepare('SELECT * FROM engine_tasks WHERE id=?');
  const grant = db.prepare('SELECT person,action FROM engine_task_grants WHERE task=?');
  const rememberGrant = db.prepare('INSERT OR IGNORE INTO engine_task_grants VALUES(?,?,?)');
  const report = db.prepare('SELECT digest,delivery,done FROM engine_task_reports WHERE task=?');
  const reserveReport = db.prepare(
    'INSERT OR IGNORE INTO engine_task_reports(task,digest,delivery) VALUES(?,?,?)',
  );
  const confirmReport = db.prepare('UPDATE engine_task_reports SET done=1 WHERE task=?');
  const live = db.prepare("SELECT * FROM engine_tasks WHERE state='active' ORDER BY activity");
  const ended = db.prepare(
    "SELECT * FROM engine_tasks WHERE state!='active' AND activity>? ORDER BY activity",
  );
  const involved = db.prepare(
    "SELECT t.* FROM engine_task_agents a JOIN engine_tasks t ON a.task=t.id WHERE a.machine=? AND a.session=? AND t.state='active' ORDER BY t.activity",
  );
  const insert = db.prepare("INSERT INTO engine_tasks VALUES (?,?,'active',?)");
  const add = db.prepare('INSERT INTO engine_task_agents VALUES (?,?,?)');
  const update = db.prepare(
    "UPDATE engine_tasks SET state=?,activity=? WHERE id=? AND state='active'",
  );
  const ask = db.prepare('INSERT OR IGNORE INTO engine_asked VALUES(?,?,?,?)');
  const asked = db.prepare('SELECT * FROM engine_asked WHERE id=?');
  const unasked = db.prepare('DELETE FROM engine_asked WHERE id=?');
  const leadEnded = db.prepare(
    "DELETE FROM engine_asked WHERE json_extract(chain,'$[#-1].machine')=? AND json_extract(chain,'$[#-1].session')=?",
  );
  const detach = db.prepare('DELETE FROM engine_task_agents WHERE task=?');
  function active(s: SessionAddress) {
    // Older indexes also include ancestors. Only the direct pair has authority.
    return involved
      .all(s.machine, s.session)
      .map(parse)
      .filter((t) => t.chain.slice(-2).some((member) => same(member, s)));
  }
  function remember(value: Task): NetworkResult<Task> {
    const row = get.get(value.id);
    if (row) {
      const old = parse(row);
      if (old.state !== 'active' || !sameChain(old.chain, value.chain)) return conflict;
      return { ok: true, value: old };
    }
    if (wasEnded.get(value.id)) return conflict;
    insert.run(value.id, JSON.stringify(value.chain), Date.now());
    for (const s of value.chain.slice(-2)) add.run(s.machine, s.session, value.id);
    return { ok: true, value };
  }
  function end(task: Task, state: 'done' | 'cancelled') {
    update.run(state, Date.now(), task.id);
    detach.run(task.id);
    expire();
    trim(task.chain[task.chain.length - 2].machine);
  }
  function settle(
    id: string,
    by: SessionAddress,
    state: 'done' | 'cancelled',
  ): NetworkResult<void> {
    return networkTransaction(db, () => {
      const row = get.get(id);
      if (!row) return denied;
      const t = parse(row);
      const index = t.chain.length - (state === 'done' ? 1 : 2);
      if (!same(t.chain[index], by)) return denied;
      if (t.state !== 'active' && t.state !== state) return conflict;
      end(t, state);
      return { ok: true, value: undefined };
    });
  }
  /** Null when the task may come in: what is above it is known here, and its sender has not too many. */
  function refusal(chain: SessionAddress[], from: SessionAddress, machine: string) {
    // The last delegation made here vouches for the chain up to it: it was checked the same way when stored.
    const last = chain.slice(0, -2).findLastIndex((s) => s.machine === machine);
    const prefix = chain.slice(0, last + 2);
    if (last >= 0 && !active(chain[last]).some((t) => sameChain(t.chain, prefix))) return denied;
    if (Number(count.get(from.machine)?.n) >= 200) return { ok: false, error: 'limit' } as const;
    return null;
  }
  function find(id: string) {
    const row = get.get(id);
    return row ? parse(row) : null;
  }
  return {
    active,
    get: find,
    exact(input: Task) {
      const known = find(input.id);
      return known && sameChain(known.chain, input.chain) ? known : null;
    },
    grant(task: string): Grant | undefined {
      const row = grant.get(task);
      if (row?.action !== 'session.start' && row?.action !== 'message') return;
      const person = networkId.safeParse(row.person);
      if (person.success) return { person: person.data, action: row.action };
    },
    report: (task: string) => report.get(task),
    reserveReport(task: string, digest: string, delivery: string) {
      reserveReport.run(task, digest, delivery);
    },
    reported(task: string) {
      confirmReport.run(task);
    },
    /** What `keep` would store. For a session that has yet to start, `to` stands in for it. */
    plan(from: SessionAddress, to: SessionAddress, parent: string | undefined, id: string) {
      const known = find(id);
      if (known) return same(known.chain[known.chain.length - 2], from) ? ok(known) : conflict;
      const result = delegate(from, to, active(from), parent);
      return result.ok ? ok({ ...result.value, id }) : result;
    },
    /** The task was given, and its receiver has it. */
    keep(value: Task): NetworkResult<Task> {
      return networkTransaction(db, () => {
        const known = find(value.id);
        // Its receiver may have finished before the answer got here.
        if (known && sameChain(known.chain, value.chain)) return ok(known);
        unasked.run(value.id);
        return remember(task.parse(value));
      });
    },
    /** Before a machine is asked to start an agent: its answer may get lost. False when that was asked before. */
    asking: (id: string, machine: string, chain: SessionAddress[]) =>
      ask.run(id, machine, JSON.stringify(chain), Date.now()).changes > 0,
    /** Nothing was started. */
    unasked: (id: string) => void unasked.run(id),
    /** An agent there works on what was asked, so the task was given: the same as when the answer had come. */
    heard({ id, chain }: Task, from: SessionAddress) {
      networkTransaction(db, () => {
        const row = asked.get(id);
        if (row?.machine !== from.machine) return;
        if (!sameChain(chain, [...JSON.parse(String(row.chain)), from])) return;
        unasked.run(id);
        remember({ id, chain, state: 'active' });
      });
    },
    /** For a session that starts with the task: whether `receive` will take it. */
    accepts(value: Task, from: SessionAddress, machine: string): NetworkResult<void> {
      const { chain } = value;
      if (value.state !== 'active' || !same(chain[chain.length - 1], from)) return denied;
      if (chain.length >= TASK_CHAIN_MAX) return { ok: false, error: 'chain_too_long' };
      if (find(value.id)) return ok(undefined);
      return refusal([...chain, { machine, session: 'new' }], from, machine) ?? ok(undefined);
    },
    give(from: SessionAddress, to: SessionAddress, parent?: string): NetworkResult<Task> {
      return networkTransaction(db, () => {
        const result = delegate(from, to, active(from), parent);
        return result.ok ? remember(result.value) : result;
      });
    },
    receive(
      input: Task,
      from: SessionAddress,
      to: SessionAddress,
      grant?: Grant,
    ): NetworkResult<Task> {
      const parsed = task.safeParse(input);
      if (!parsed.success || parsed.data.state !== 'active') return denied;
      const { chain } = parsed.data;
      if (
        chain.length < 2 ||
        !same(chain[chain.length - 2], from) ||
        !same(chain[chain.length - 1], to)
      )
        return denied;
      return networkTransaction(db, () => {
        expire();
        // A retry stays the same task, even when an agent above it has ended since.
        if (!get.get(parsed.data.id)) {
          const refused = refusal(chain, from, to.machine);
          if (refused) return refused;
        }
        const received = remember(parsed.data);
        if (received.ok && grant) rememberGrant.run(parsed.data.id, grant.person, grant.action);
        return received;
      });
    },
    connected(a: SessionAddress, b: SessionAddress) {
      return !same(a, b) && active(a).some((t) => t.chain.slice(-2).some((s) => same(s, b)));
    },
    finish: (id: string, by: SessionAddress) => settle(id, by, 'done'),
    cancel: (id: string, by: SessionAddress) => settle(id, by, 'cancelled'),
    ended(s: SessionAddress) {
      networkTransaction(db, () => {
        for (const t of active(s)) end(t, 'cancelled');
        leadEnded.run(s.machine, s.session);
      });
    },
    /** Those of the last day too, so that people see how a task ended. */
    connections(): Connection[] {
      return [...live.all(), ...ended.all(Date.now() - 86_400_000)].map((row) => {
        const { id, chain, state } = parse(row);
        return {
          kind: 'leads',
          from: chain[chain.length - 2],
          to: chain[chain.length - 1],
          task: id,
          state,
          lastActivity: Number(row.activity),
        };
      });
    },
  };
}
