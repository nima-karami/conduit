import type { Caller } from '@conduit/protocol/network/cloud-api';
import type {
  AppliedState,
  Collection,
  frictionEntry,
  LibraryVersion,
} from '@conduit/protocol/network/library';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import type { z } from 'zod';
import type { CloudContext } from '../module';
import type { VersionGit } from './git';
import type { StoredChange } from './payloads';

export class Refusal extends Error {
  constructor(
    readonly code: NetworkErrorCode,
    readonly current?: unknown,
  ) {
    super(code);
  }
}
export function refuseUnless(
  condition: unknown,
  code: NetworkErrorCode = 'invalid',
): asserts condition {
  if (!condition) throw new Refusal(code);
}
export const sql = `CREATE TABLE library_records (
 network TEXT NOT NULL, category TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(network,category,key)
)`;
type Records = {
  version: LibraryVersion;
  change: StoredChange;
  collection: Collection;
  applied: AppliedState[];
  friction: z.infer<typeof frictionEntry>;
  publish: { commit: string; prune: boolean };
  touched: string[];
  renames: { from: string; to: string }[];
  deleted: boolean;
};
export function createStore({ db }: Pick<CloudContext, 'db'>, network: string) {
  function get<K extends keyof Records>(category: K, key: string | number): Records[K] | undefined {
    const row = db
      .prepare('SELECT data FROM library_records WHERE network=? AND category=? AND key=?')
      .get(network, category, String(key));
    return row && JSON.parse(String(row.data));
  }
  function list<K extends keyof Records>(category: K): Records[K][] {
    return db
      .prepare(
        'SELECT data FROM library_records WHERE network=? AND category=? ORDER BY rowid DESC',
      )
      .all(network, category)
      .map((row) => JSON.parse(String(row.data)));
  }
  function* pendingChanges(): Iterable<StoredChange> {
    const rows = db
      .prepare(
        "SELECT data FROM library_records WHERE network=? AND category='change' AND json_extract(data,'$.state')='pending' ORDER BY rowid DESC",
      )
      .iterate(network);
    for (const row of rows) yield JSON.parse(String(row.data));
  }
  function save<K extends keyof Records>(category: K, key: string | number, data: Records[K]) {
    db.prepare(
      'INSERT INTO library_records VALUES(?,?,?,?) ON CONFLICT(network,category,key) DO UPDATE SET data=excluded.data',
    ).run(network, category, String(key), JSON.stringify(data));
  }
  function remove(category: keyof Records, key: string) {
    db.prepare('DELETE FROM library_records WHERE network=? AND category=? AND key=?').run(
      network,
      category,
      key,
    );
  }
  function atomic(fn: () => void) {
    db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function current() {
    const row = db
      .prepare(
        "SELECT data FROM library_records WHERE network=? AND category='version' ORDER BY rowid DESC LIMIT 1",
      )
      .get(network);
    return row ? (JSON.parse(String(row.data)) as LibraryVersion) : null;
  }
  function frictionCount() {
    return Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM library_records WHERE network=? AND category='friction'",
        )
        .get(network)?.n,
    );
  }
  return { get, list, pendingChanges, save, remove, atomic, current, frictionCount };
}
export type Scope = {
  ctx: CloudContext;
  network: string;
  caller: Caller;
  db: ReturnType<typeof createStore>;
  git: VersionGit;
};
export function member({ ctx, network, caller }: Pick<Scope, 'ctx' | 'network' | 'caller'>) {
  refuseUnless(ctx.members(network).includes(caller.person), 'no_access');
}
export function client(s: Pick<Scope, 'ctx' | 'network' | 'caller'>) {
  member(s);
  refuseUnless(s.caller.kind === 'client', 'no_access');
}
// SQLite owns the version number. Replay publication after a crash between stores.
export function checkpoint(ctx: CloudContext) {
  const row = ctx.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  if (row?.busy) throw Error('Checkpoint busy');
}
export async function publish({ db, git, ctx }: Pick<Scope, 'db' | 'git' | 'ctx'>) {
  const pending = db.get('publish', 'head');
  if (pending) {
    await git.publish(pending.commit, pending.prune);
    if (pending.prune) checkpoint(ctx);
    db.remove('publish', 'head');
  }
}
export function version(s: Scope, n: number) {
  if (n === 0) return;
  const v = s.db.get('version', n);
  refuseUnless(v, 'not_found');
  return v;
}
