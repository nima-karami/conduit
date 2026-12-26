import { createHash } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { Principal } from '@conduit/protocol/network/access';
import { id, type NetworkResult } from '@conduit/protocol/network/result';
import type { ServerMethods } from '@conduit/workspace/contracts/server-protocol';
import { z } from 'zod';
import { RpcFault } from '../../transport/pipe';

type Create = ServerMethods['sessions.create'];
export type StartRequest = Omit<Create['params'], 'launchId'>;
export type Caller = Principal | 'local';
type Created = Extract<Create['result'], { sessionId: string }>;
/** `checking`: nobody can say yet whether it runs. Asking again with the same id settles it. */
type StartAnswer = Create['result'] & { checking?: true };
export interface Reservation {
  session: string;
  who: Caller;
  /** Whether the person may still start agents here. Asked again after every wait. */
  guard(): boolean;
}
export interface LaunchServicePort {
  /** The service closes it. */
  db: DatabaseSync;
  /** This machine, the same after signing in again. Two machines must not name a session alike. */
  machine: string;
  isOwner(person: string): boolean;
  authorize(who: Principal, space?: string): boolean;
  /** The real path of a folder this person may start an agent in. */
  openFolder(who: Principal, path: string): Promise<NetworkResult<string>>;
  /** The local project of a Cloud space, or null when the person can't start there. */
  project(who: Caller, space: string, guard: () => boolean): Promise<string | null>;
  confirmed?(who: Principal, space: string, proposed: readonly string[]): Promise<string[]>;
  create(request: StartRequest, reservation: Reservation): Promise<Create['result']>;
  /** For a remote start only: this computer's app runs its own. Repeating it never runs a second agent. */
  run(session: string, guard: () => boolean): Promise<'started' | 'unconfirmed' | 'refused'>;
  exists(session: string): Promise<boolean>;
  remove(session: string): Promise<void>;
  /** Told again when a start is asked for again before it was settled. */
  started(session: string, who: Caller, folder: string): void;
}
/** Whose words a message is, or nothing for the owner's own. The owner's agents are not the owner. */
export const senderOf = (who: Caller, isOwner: (person: string) => boolean) =>
  who === 'local' || (who.via === 'client' && isOwner(who.person)) ? undefined : who;

const KEPT_MS = 30 * 86_400_000;
/** For each requester, so one can't use up another's. */
const PENDING_MAX = 64;
const accessEnded = () => new RpcFault('refused', 'access-ended');
const failed = () => new RpcFault('unavailable', 'start-failed');

/** The same for the same start, so that losing the record of it can't make a second session beside the first. */
function sessionOf(...start: string[]) {
  const hex = createHash('sha256').update(JSON.stringify(start)).digest('hex');
  // Version 8: a UUID whose contents are its maker's own choice.
  return z
    .uuid()
    .parse(
      [
        hex.slice(0, 8),
        hex.slice(8, 12),
        `8${hex.slice(13, 16)}`,
        `8${hex.slice(17, 20)}`,
        hex.slice(20, 32),
      ].join('-'),
    );
}

function digestOf({ placement: _window, ...request }: StartRequest) {
  const fields = Object.entries(request).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

/**
 * Every start that carries an id, from this computer or another device. One id makes at most one session: a repeat
 * gets the answer of the first, also after a restart. A refused start made nothing, so its id is free again.
 */
export function createLaunchService(port: LaunchServicePort) {
  const { db } = port;
  db.exec(`PRAGMA busy_timeout=250;PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS starts(
 requester TEXT NOT NULL,request TEXT NOT NULL,digest TEXT NOT NULL,session TEXT NOT NULL UNIQUE,
 folder TEXT NOT NULL,state TEXT NOT NULL,answer TEXT,at INTEGER NOT NULL,
 PRIMARY KEY(requester,request)) STRICT`);
  db.prepare("DELETE FROM starts WHERE state!='starting' AND at<=?").run(Date.now() - KEPT_MS);
  const lookup = db.prepare('SELECT * FROM starts WHERE requester=? AND request=?');
  const reserve = db.prepare("INSERT INTO starts VALUES(?,?,?,?,?,'starting',NULL,?)");
  const made = db.prepare('UPDATE starts SET answer=? WHERE session=?');
  const settle = db.prepare('UPDATE starts SET state=? WHERE session=?');
  const free = db.prepare('DELETE FROM starts WHERE session=?');
  const pending = new Map<string, { digest: string; answer: Promise<StartAnswer> }>();
  let closed = false;
  /** What a start still running at closing didn't write is settled by its session's id, as after a crash. */
  const write = (statement: StatementSync, ...values: (string | number)[]) => {
    if (closed) throw new RpcFault('server_stopping', 'Conduit is stopping');
    statement.run(...values);
  };

  async function finish(created: Created, r: Reservation, folder: string): Promise<StartAnswer> {
    const { session, who, guard } = r;
    if (who !== 'local') {
      const state = await port.run(session, guard);
      if (state === 'refused') {
        const why = guard() ? failed() : accessEnded();
        await port.remove(session);
        write(free, session);
        throw why;
      }
      if (state === 'unconfirmed') {
        // It may run, and nobody has to ask again.
        port.started(session, who, folder);
        return { ...created, checking: true };
      }
    }
    // First, because a repeat of a settled start doesn't say it again.
    port.started(session, who, folder);
    write(settle, 'started', session);
    return created;
  }

  async function start(
    who: Caller,
    request: StartRequest,
    r: Reservation,
    keys: string[],
    confirmed?: readonly string[],
  ) {
    const { guard, session } = r;
    const { space, ...asked } = request;
    const open = async (path: string) => {
      if (who === 'local') return path;
      const folder = await port.openFolder(who, path);
      if (folder.ok) return folder.value;
      throw folder.error === 'not_found'
        ? new RpcFault('invalid', 'home-missing')
        : new RpcFault('refused', 'invalid-path');
    };
    const ready: StartRequest = { ...asked, home: await open(asked.home) };
    if (asked.roots) {
      ready.roots = [];
      for (const root of asked.roots) ready.roots.push(await open(root));
    }
    if (space !== undefined) {
      const project = await port.project(who, space, guard);
      if (project === null) throw new RpcFault('not_found', 'unknown-space');
      ready.projectId = project;
      if (who !== 'local' && who.via === 'agent' && confirmed?.length) {
        const guests = await port.confirmed?.(who, space, confirmed);
        if (guests?.length) ready.confirm = { guests, rules: [] };
      }
    }
    if (!guard()) throw accessEnded();
    // Before the first side effect. A crash past this line is settled by the session's id, never started again.
    write(reserve, ...keys, digestOf(request), session, ready.home, Date.now());
    let created: Create['result'];
    try {
      created = await port.create(ready, r);
    } catch (error) {
      if (!(await port.exists(session))) write(free, session);
      throw error;
    }
    if (created.refusal) {
      write(free, session);
      return created;
    }
    write(made, JSON.stringify(created), session);
    return finish(created, r, ready.home);
  }

  async function again(
    row: Record<string, unknown>,
    who: Caller,
    request: StartRequest,
    guard: () => boolean,
  ) {
    const session = String(row.session);
    const created: Created =
      typeof row.answer === 'string'
        ? JSON.parse(row.answer)
        : {
            sessionId: session,
            // The engine stopped between making the session and writing down what became of the message.
            ...(request.firstMessage
              ? { messageError: 'The first message may not have arrived' }
              : {}),
          };
    if (row.state === 'started') {
      if (await port.exists(session)) return created;
      throw new RpcFault('not_found', 'session-ended');
    }
    if (row.state === 'starting' && (await port.exists(session)))
      return finish(created, { session, who, guard }, String(row.folder));
    // Its session is gone, but its terminal may not be, so this id never starts another.
    write(settle, 'failed', session);
    throw failed();
  }

  return {
    async launch(
      who: Caller,
      request: string,
      input: StartRequest,
      confirmed?: readonly string[],
    ): Promise<StartAnswer> {
      if (closed) throw new RpcFault('server_stopping', 'Conduit is stopping');
      if (!id.safeParse(request).success) throw new RpcFault('invalid', 'invalid-launch');
      const guard = () => !closed && (who === 'local' || port.authorize(who, input.space));
      if (!guard()) throw accessEnded();
      // A person asks again from another device, or as a new one after signing in. An agent can't move.
      // The owner is the same at this computer and on another device.
      const from = senderOf(who, port.isOwner);
      const requester =
        from === undefined
          ? 'local'
          : JSON.stringify(
              from.via === 'agent' ? [from.person, from.device, from.session] : [from.person],
            );
      const digest = digestOf(input);
      const key = requester + request;
      const running = pending.get(key);
      const row = running ? undefined : lookup.get(requester, request);
      if ((running?.digest ?? row?.digest ?? digest) !== digest)
        throw new RpcFault('conflict', 'start-changed');
      if (running) return running.answer;
      if ([...pending.keys()].filter((k) => k.startsWith(requester)).length >= PENDING_MAX)
        throw new RpcFault('refused', 'Too many starts at once');
      const reservation = { session: sessionOf(port.machine, requester, request), who, guard };
      const answer = (
        row
          ? again(row, who, input, guard)
          : start(who, input, reservation, [requester, request], confirmed)
      ).finally(() => pending.delete(key));
      pending.set(key, { digest, answer });
      return answer;
    },
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
