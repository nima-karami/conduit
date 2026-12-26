import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { type CloudAnswer, type CloudBody, cloudRoutes } from '@conduit/protocol/network/cloud-api';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { reconnectDelay } from '@conduit/protocol/reconnect';
import { reportNetworkFault } from '../faults';

type Route = 'POST engine-activity';
type Event = CloudBody<Route>;
type Send = (event: Event, signal: AbortSignal) => Promise<NetworkResult<CloudAnswer<Route>>>;

/** A new session is in the next report, normally within a second or two; one that fails is sent again later. */
const UNKNOWN_SESSION_MS = 2000;
const UNKNOWN_SESSION_TRIES = 15;

/** A session starts and stops once, and the Cloud drops an id it has had: telling it again is harmless. */
function idOf(session: string, what: Event['what']) {
  if (what !== 'session-started' && what !== 'session-stopped') return randomUUID();
  const hash = createHash('sha256')
    .update(JSON.stringify([what, session]))
    .digest('hex');
  // The shape of a UUID made by its own rule (RFC 9562, version 8).
  const parts = [hash.slice(0, 8), hash.slice(8, 12), `8${hash.slice(13, 16)}`];
  return [...parts, `8${hash.slice(17, 20)}`, hash.slice(20, 32)].join('-');
}

export function createActivity(
  db: DatabaseSync,
  machine: string,
  owner: string,
  send: Send,
  report = reportNetworkFault,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS engine_activity(
    seq INTEGER PRIMARY KEY,machine TEXT NOT NULL,owner TEXT NOT NULL,
    id TEXT UNIQUE NOT NULL,session TEXT NOT NULL,who TEXT NOT NULL,what TEXT NOT NULL,rejected TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS engine_activity_sender ON engine_activity(machine,owner,rejected,seq)`);
  const add = db.prepare(
    'INSERT OR IGNORE INTO engine_activity(machine,owner,id,session,who,what) VALUES(?,?,?,?,?,?)',
  );
  const read = db.prepare(
    `SELECT id,session,who,what FROM engine_activity WHERE machine=? AND owner=? AND rejected IS NULL
     AND session NOT IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT 1`,
  );
  const reject = db.prepare('UPDATE engine_activity SET rejected=? WHERE id=?');
  const remove = db.prepare('DELETE FROM engine_activity WHERE id=?');
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let attempts = 0;
  /** While the Cloud can't be reached, nothing is sent before this. */
  let resumeAt = 0;
  /** Sessions the Cloud hasn't heard of. What came after such an entry waits with it, to stay in order. */
  const waiting = new Map<string, { tries: number; at: number }>();
  const backlog: Event[] = [];
  let overflow = false;
  function fault() {
    try {
      report();
    } catch {
      reportNetworkFault();
    }
  }
  function persist(event: Event) {
    add.run(machine, owner, event.id, event.session, event.who, event.what);
  }
  function schedule(at: number) {
    if (running || stop.signal.aborted) return;
    clearTimeout(timer);
    const delay = Math.max(at, resumeAt) - Date.now();
    timer = setTimeout(() => void drain(), Math.min(Math.max(delay, 0), 2147483647));
    timer.unref();
  }
  async function drain() {
    timer = undefined;
    running = true;
    let next = 0;
    try {
      while (backlog.length) {
        persist(backlog[0]);
        backlog.shift();
        overflow = false;
      }
      const held = [...waiting].filter(([, { at }]) => at > Date.now()).map(([session]) => session);
      const row = read.get(machine, owner, JSON.stringify(held));
      if (!row) {
        next = Math.min(...[...waiting.values()].map(({ at }) => at));
        return;
      }
      const event = cloudRoutes['POST engine-activity'].body.parse(row);
      const result = await send(event, stop.signal);
      if (stop.signal.aborted) return;
      const tries = (waiting.get(event.session)?.tries ?? 0) + 1;
      if (result.ok) {
        remove.run(event.id);
        attempts = 0;
        waiting.delete(event.session);
      } else if (
        event.what === 'session-started' &&
        result.error === 'no_access' &&
        tries < UNKNOWN_SESSION_TRIES
      ) {
        attempts = 0;
        waiting.set(event.session, { tries, at: Date.now() + UNKNOWN_SESSION_MS });
      } else if (
        ['invalid', 'no_access', 'not_found', 'conflict', 'session_ended'].includes(result.error)
      ) {
        // A grant may have ended while offline. Keep the record locally and unblock the next one.
        reject.run(result.error, event.id);
        attempts = 0;
        waiting.delete(event.session);
      } else {
        const known = ['cloud_unreachable', 'timeout', 'limit', 'stale'].includes(result.error);
        const delay = Math.max(reconnectDelay(attempts++), known ? 0 : 60_000);
        resumeAt = Math.max(Date.now() + delay, result.retryAt ?? 0);
      }
    } catch {
      fault();
      resumeAt = Date.now() + reconnectDelay(attempts++);
    } finally {
      running = false;
      // Nothing is left when even the first of those that wait is never.
      if (next !== Infinity) schedule(next);
    }
  }
  schedule(0);
  return {
    record(session: string, who: string, what: Event['what']) {
      if (stop.signal.aborted || (what === 'session-started' && who === owner)) return;
      const event = cloudRoutes['POST engine-activity'].body.parse({
        id: idOf(session, what),
        session,
        who,
        what,
      });
      if (backlog.length) {
        if (backlog.length < 4096) backlog.push(event);
        else if (!overflow) {
          overflow = true;
          fault();
        }
      } else {
        try {
          persist(event);
        } catch {
          backlog.push(event);
          fault();
        }
      }
      schedule(0);
    },
    close() {
      stop.abort();
      backlog.length = 0;
      clearTimeout(timer);
    },
  };
}
