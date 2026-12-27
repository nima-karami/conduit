import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { networkTransaction } from '@conduit/node-support/database';
import type { Connection, Directory, SessionAddress } from '@conduit/protocol/network/directory';
import type { AgentPort } from '../tasks/agent-network';

/**
 * A sleeping laptop is online for a second every minute, and a relay restart takes everyone away
 * for a few: neither is news to a lead.
 */
export const SETTLE_MS = 60_000;

/** Whether each machine is there, once that has lasted. */
function createSettled(settleMs: number) {
  const seen = new Map<string, { online: boolean; since: number; downSince: number | null }>();
  return {
    /** Null while it is too early to say; `wait` is then how long that lasts. */
    read(worker: string, online: boolean, now: number): { online: boolean | null; wait: number } {
      const known = seen.get(worker);
      const entry = known ?? { online, since: now, downSince: online ? null : now };
      if (!known) seen.set(worker, entry);
      if (entry.online !== online) {
        entry.online = online;
        entry.since = now;
        // Coming back for a moment does not start its absence anew.
        if (!online) entry.downSince ??= now;
      }
      const wait = settleMs - (now - (online ? entry.since : (entry.downSince ?? now)));
      if (wait > 0) return { online: null, wait };
      if (online) entry.downSince = null;
      return { online, wait: 0 };
    },
    keep(workers: ReadonlyMap<string, unknown>) {
      for (const worker of seen.keys()) if (!workers.has(worker)) seen.delete(worker);
    },
  };
}

export function createWorkerPresence(
  db: DatabaseSync,
  machine: string,
  deliver: AgentPort['deliver'],
  warn: () => void,
  settleMs = SETTLE_MS,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_offline (
    worker TEXT NOT NULL, lead TEXT NOT NULL, PRIMARY KEY(worker, lead)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS worker_presence_notices (
    id TEXT PRIMARY KEY, worker TEXT NOT NULL, session TEXT NOT NULL,
    lead TEXT NOT NULL, text TEXT NOT NULL
  ) STRICT;`);
  const offline = db.prepare('SELECT worker, lead FROM worker_offline');
  const mark = db.prepare('INSERT INTO worker_offline VALUES (?, ?)');
  const clear = db.prepare('DELETE FROM worker_offline WHERE worker = ? AND lead = ?');
  const enqueue = db.prepare('INSERT INTO worker_presence_notices VALUES (?, ?, ?, ?, ?)');
  const notices = db.prepare('SELECT * FROM worker_presence_notices ORDER BY rowid');
  const sent = db.prepare('DELETE FROM worker_presence_notices WHERE id = ?');
  let closed = false;
  let sending = false;
  let queued = false;
  const settled = createSettled(settleMs);
  let again: ReturnType<typeof setTimeout> | undefined;

  async function flush() {
    if (closed) return;
    if (sending) {
      queued = true;
      return;
    }
    queued = false;
    sending = true;
    try {
      for (const row of notices.all()) {
        const id = String(row.id);
        const outcome = await deliver({
          id,
          from: { machine: String(row.worker), session: String(row.session) },
          to: String(row.lead),
          kind: 'message',
          text: String(row.text),
        });
        if (closed) return;
        if (outcome === null || outcome === 'session_ended') sent.run(id);
      }
    } catch {
      if (!closed) warn();
    } finally {
      sending = false;
      if (queued && !closed) void flush();
    }
  }

  function update(machines: Directory['machines'], links: readonly Connection[]) {
    clearTimeout(again);
    const now = Date.now();
    let wait = Number.POSITIVE_INFINITY;
    const status = new Map(machines.map((row) => [row.id, row]));
    const workers = new Map<string, Map<string, SessionAddress>>();
    for (const link of links) {
      if (
        link.kind !== 'leads' ||
        link.state !== 'active' ||
        link.from.machine !== machine ||
        link.to.machine === machine
      )
        continue;
      const leads = workers.get(link.to.machine) ?? new Map();
      leads.set(link.from.session, link.to);
      workers.set(link.to.machine, leads);
    }
    settled.keep(workers);
    const previous = new Map<string, Set<string>>();
    try {
      networkTransaction(db, () => {
        for (const row of offline.all()) {
          const worker = String(row.worker);
          const lead = String(row.lead);
          if (!workers.get(worker)?.has(lead)) {
            clear.run(worker, lead);
            continue;
          }
          const down = previous.get(worker) ?? new Set();
          down.add(lead);
          previous.set(worker, down);
        }
        for (const [worker, leads] of workers) {
          const entry = status.get(worker);
          if (!entry || entry.access === 'locked') continue;
          const steady = settled.read(worker, entry.online, now);
          if (steady.online === null) {
            wait = Math.min(wait, steady.wait);
            continue;
          }
          for (const [lead, to] of leads) {
            const wasOffline = previous.get(worker)?.has(lead) === true;
            if (entry.online !== wasOffline) continue;
            if (entry.online) clear.run(worker, lead);
            else mark.run(worker, lead);
            // Keep the same message ID if the engine closes before acknowledging delivery.
            const state = entry.online ? 'back online' : 'offline';
            enqueue.run(
              randomUUID(),
              worker,
              to.session,
              lead,
              `Your subagent’s machine ${entry.name} is ${state}.`,
            );
          }
        }
      });
    } catch (error) {
      // A full disk gets space again, maybe without other news.
      later(machines, links, settleMs);
      throw error;
    }
    if (wait !== Number.POSITIVE_INFINITY) {
      later(machines, links, wait);
    }
    void flush();
  }

  function later(machines: Directory['machines'], links: readonly Connection[], wait: number) {
    if (closed) return;
    again = setTimeout(() => {
      try {
        update(machines, links);
      } catch {
        // Nothing else catches here.
        warn();
      }
    }, wait);
    again.unref();
  }

  return {
    update,
    close() {
      closed = true;
      clearTimeout(again);
    },
  };
}
