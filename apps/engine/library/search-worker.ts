import { createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import type { LIBRARY_LIMITS, LibraryEntry, SearchHit } from '@conduit/workspace/contracts/library';

export function decrypt(key: Uint8Array, network: string, id: string, data: Uint8Array) {
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), {
    authTagLength: 16,
  });
  cipher.setAAD(Buffer.from(`${network}:${id}`));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
}

export type Search = {
  file: string;
  key: Uint8Array;
  network: string;
  entries: (LibraryEntry & { oid?: string })[];
  query: string;
  limits: typeof LIBRARY_LIMITS;
};
function search({ file, key, network, entries, query, limits }: Search) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    const read = db.prepare('SELECT data FROM sealed WHERE network=? AND id=?');
    const hits: SearchHit[] = [];
    const deadline = Date.now() + limits.searchMs;
    for (const { path, name, kind, oid } of entries) {
      if (Date.now() >= deadline || hits.length >= limits.searchHits)
        return { hits, partial: true };
      let line: number | undefined,
        snippet = '';
      if (oid) {
        const data = read.get(network, oid)?.data;
        if (!(data instanceof Uint8Array)) throw Error('Missing blob.');
        const bytes = decrypt(key, network, oid, data);
        if (!bytes.includes(0) && Buffer.from(bytes.toString()).equals(bytes)) {
          const lines = bytes.toString().split(/\r?\n/);
          const i = lines.findIndex((s) => s.toLowerCase().includes(query));
          if (i >= 0) {
            line = i + 1;
            snippet = lines[i].slice(0, limits.snippetChars);
          }
        }
      }
      if (line || path.toLowerCase().includes(query))
        hits.push({ path, name, kind, line, snippet });
    }
    return { hits, partial: false };
  } finally {
    db.close();
  }
}
if (parentPort && workerData?.type === 'library-search') parentPort.postMessage(search(workerData));
