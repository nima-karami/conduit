import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mapWithConcurrency } from '@conduit/git/git-exec';
import {
  type Collection,
  type changeRequest,
  LIBRARY_BYTES,
  LIBRARY_FILE_BYTES,
  type LibraryVersion,
  type treeEntry,
} from '@conduit/protocol/network/library';
import {
  distinctPaths,
  hasSecretBytes,
  safeLibraryPath,
} from '@conduit/protocol/network/library-policy';
import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';
import type { z } from 'zod';
import { decrypt } from './search-worker';
import { blobId } from './secret-patterns';

type Request = z.infer<typeof changeRequest>;

import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
export type LibraryCloud = Pick<CloudCaller, 'library'>;
export async function answer<T>(promise: Promise<NetworkResult<T>>) {
  const response = await promise;
  if (!response.ok) throw new CloudError(response.error);
  return response.value;
}
export type Snapshot = {
  person: string;
  network: string;
  version: LibraryVersion | null;
  updated: number;
  collections: Collection[];
  blocked?: string[];
  /** The network's, for a window opened before the Cloud has listed any. Older copies lack them. */
  name?: string;
  owner?: string;
  entries: z.infer<typeof treeEntry>[];
};
const WRITE_MS = 3600000;
type Moment = { at: number; written: number };
export class CloudError extends Error {
  constructor(readonly code: NetworkErrorCode) {
    super(code);
  }
}
export function createMirror(
  directory: string,
  key: Buffer,
  cloud: LibraryCloud,
  clock: () => number,
) {
  if (key.length !== 32) throw Error('A machine key is required.');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'library.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec(
      'PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS sealed (network TEXT, id TEXT, data BLOB NOT NULL, PRIMARY KEY(network,id))',
    );
  } catch (error) {
    db.close();
    throw error;
  }
  function save(network: string, id: string, plain: Buffer) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${network}:${id}`));
    const data = Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    db.prepare('INSERT OR REPLACE INTO sealed VALUES(?,?,?)').run(network, id, data);
  }
  function open(network: string, id: string) {
    const row = db.prepare('SELECT data FROM sealed WHERE network=? AND id=?').get(network, id);
    if (!row) return;
    return decrypt(key, network, id, row.data as Uint8Array);
  }
  // Times move on with every contact. Writing each one would wear the disk for no news, so they are
  // kept here and written hourly and on close.
  const clocks = new Map<string, Moment>();
  const contacts = new Map<string, Moment>();
  function latest(network: string, online = false) {
    const written = clocks.get(network)?.written ?? Number(open(network, 'clock')?.toString() ?? 0);
    const old = clocks.get(network)?.at ?? written;
    const now = online ? clock() : Math.max(old, clock());
    const due = Math.abs(now - written) >= WRITE_MS || !written;
    if (due) save(network, 'clock', Buffer.from(String(now)));
    clocks.set(network, { at: now, written: due ? now : written });
    return now;
  }
  function current(network: string, refresh = false): Snapshot | undefined {
    const data = open(network, 'head');
    if (!data) return;
    const snap: Snapshot = JSON.parse(data.toString());
    snap.updated = contacts.get(network)?.at ?? snap.updated;
    if (latest(network) - snap.updated >= 7 * 86400000) {
      discard(network);
      if (!refresh) throw new CloudError('expired');
      return;
    }
    return snap;
  }
  /** The snapshot, if it is this person's and still opens. */
  function kept(network: string, person: string) {
    try {
      const snap = current(network);
      return snap?.person === person ? snap : undefined;
    } catch (error) {
      if (error instanceof CloudError && error.code === 'expired') return;
      throw error;
    }
  }
  /** The networks there is a snapshot of. An older one has no name, and its reader stands in as owner. */
  function held(person: string) {
    return db
      .prepare("SELECT network FROM sealed WHERE id='head'")
      .all()
      .flatMap(({ network }) => {
        const snap = kept(String(network), person);
        return snap
          ? [{ id: snap.network, name: snap.name ?? 'Library', owner: snap.owner ?? person }]
          : [];
      });
  }
  function discard(network: string) {
    contacts.delete(network);
    db.prepare("DELETE FROM sealed WHERE network=? AND (id='head' OR length(id)=64)").run(network);
  }
  function retain(networks: Set<string>) {
    for (const row of db.prepare('SELECT DISTINCT network FROM sealed').all())
      if (!networks.has(String(row.network))) discard(String(row.network));
  }
  function prune(network: string, entries: Snapshot['entries']) {
    const keep = new Set(entries.map((e) => e.oid));
    for (const row of db
      .prepare('SELECT id FROM sealed WHERE network=? AND length(id)=64')
      .all(network)) {
      if (!keep.has(String(row.id)))
        db.prepare('DELETE FROM sealed WHERE network=? AND id=?').run(network, String(row.id));
    }
  }
  function write(snapshot: Snapshot) {
    db.exec('BEGIN');
    try {
      save(snapshot.network, 'head', Buffer.from(JSON.stringify(snapshot)));
      prune(snapshot.network, snapshot.entries);
      db.exec('COMMIT');
      contacts.delete(snapshot.network);
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  async function sync(network: string, person: string, named?: { name: string; owner: string }) {
    const old = current(network, true);
    if (old && old.person !== person) discard(network);
    const version = await answer(cloud.library(network, 'GET current'));
    const collections = await answer(cloud.library(network, 'GET collections'));
    const prior = old?.person === person ? old : undefined;
    if (
      prior &&
      prior.version?.n === version?.n &&
      prior.version?.commit === version?.commit &&
      JSON.stringify(collections) === JSON.stringify(prior.collections)
    ) {
      const at = latest(network, true);
      const snapshot = { ...prior, ...named, updated: at };
      const written = contacts.get(network)?.written ?? prior.updated;
      const due =
        Math.abs(at - written) >= WRITE_MS ||
        snapshot.name !== prior.name ||
        snapshot.owner !== prior.owner;
      if (due) save(network, 'head', Buffer.from(JSON.stringify(snapshot)));
      contacts.set(network, { at, written: due ? at : written });
      return snapshot;
    }
    const params = { n: String(version?.n ?? 0) };
    const entries = version
      ? await answer(cloud.library(network, 'GET versions/:n/tree', { params }))
      : [];
    if (prior && (version?.n ?? 0) < (prior.version?.n ?? 0)) throw Error('Version rolled back.');
    const paths = new Set(entries.map((e) => e.path));
    if (
      paths.size !== entries.length ||
      !distinctPaths(paths) ||
      entries.reduce((sum, e) => sum + e.size, 0) > LIBRARY_BYTES
    )
      throw Error('Invalid tree.');
    if (prior) {
      // A corrupt replacement must not prolong access to content no longer shared.
      const permitted = prior.entries.filter((e) => paths.has(e.path));
      if (
        permitted.length !== prior.entries.length ||
        JSON.stringify(collections) !== JSON.stringify(prior.collections)
      )
        write({
          ...prior,
          collections: prior.collections.filter((c) =>
            collections.some((n) => JSON.stringify(n) === JSON.stringify(c)),
          ),
          entries: permitted,
        });
    }
    const blocked: string[] = [];
    let failed: unknown;
    await mapWithConcurrency(entries, 8, async (e) => {
      if (failed) return;
      try {
        if (!safeLibraryPath(e.path) || e.size > LIBRARY_FILE_BYTES) throw Error('Invalid file.');
        if (db.prepare('SELECT 1 FROM sealed WHERE network=? AND id=?').get(network, e.oid)) return;
        const value = await answer(
          cloud.library(network, 'GET versions/:n/file', { params, query: { path: e.path } }),
        );
        const data =
          'text' in value ? Buffer.from(value.text) : Buffer.from(value.base64, 'base64');
        if (data.length !== e.size || blobId(data) !== e.oid) throw Error('Invalid contents.');
        if (hasSecretBytes(data)) {
          blocked.push(e.path);
          return;
        }
        save(network, e.oid, data);
      } catch (e) {
        failed = e;
      }
    });
    if (failed) {
      prune(network, current(network)?.entries ?? []);
      throw failed;
    }
    const snapshot = {
      network,
      person,
      version,
      entries: entries.filter((e) => !blocked.includes(e.path)),
      blocked,
      collections,
      ...named,
      updated: latest(network, true),
    };
    write(snapshot);
    return snapshot;
  }
  type Draft = { person: string; role: string; body: Request; error?: NetworkErrorCode };
  function pending(network: string, person: string, kind = 'proposal') {
    return db
      .prepare('SELECT id FROM sealed WHERE network=? AND id LIKE ? ORDER BY rowid')
      .all(network, `${kind}:%`)
      .map(({ id }) => {
        const data = open(network, String(id));
        if (!data) throw Error('Missing proposal.');
        return JSON.parse(data.toString()) as Draft;
      })
      .filter((d) => d.person === person);
  }
  function enqueue(network: string, proposal: Request, person: string, role: string) {
    const id = `proposal:${proposal.id}`,
      existing = open(network, id),
      body = Buffer.from(JSON.stringify({ body: proposal, person, role }));
    if (existing && !existing.equals(body)) throw new CloudError('conflict');
    save(network, id, body);
  }
  function refuse(network: string, draft: Draft, error: NetworkErrorCode) {
    save(network, `refused:${draft.body.id}`, Buffer.from(JSON.stringify({ ...draft, error })));
    sent(network, draft.body.id);
  }
  function sent(network: string, id: string) {
    db.prepare('DELETE FROM sealed WHERE network=? AND id=?').run(network, `proposal:${id}`);
  }
  return {
    save,
    open,
    current,
    kept,
    held,
    discard,
    retain,
    sync,
    pending,
    enqueue,
    sent,
    refuse,
    close() {
      try {
        for (const [network, { at, written }] of clocks)
          if (at !== written) save(network, 'clock', Buffer.from(String(at)));
        for (const [network, { at, written }] of contacts) {
          const head = at !== written && open(network, 'head');
          if (head)
            save(
              network,
              'head',
              Buffer.from(JSON.stringify({ ...JSON.parse(head.toString()), updated: at })),
            );
        }
      } catch {
        // Only times, known again at the next contact: a full disk must not keep the engine from closing.
      } finally {
        db.close();
      }
    },
  };
}
