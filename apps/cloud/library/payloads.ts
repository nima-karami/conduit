import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Actor, FileChange, LibraryChange } from '@conduit/protocol/network/library';
import { bytes } from './git';
import { refuseUnless, type Scope } from './versions';

type Put = Extract<FileChange, { kind: 'put' }>;
export type FileInfo =
  | Exclude<FileChange, Put>
  | (Omit<Put, 'content'> & {
      oid: string;
      binary: boolean;
      size: number;
      key?: string;
      token?: string;
    });
export type StoredChange = Omit<LibraryChange, 'files'> & {
  files: FileInfo[];
  restoreHash?: string;
};
const principal = (a: Actor) => (a.kind === 'person' ? a.id : a.person);
const directory = (s: Pick<Scope, 'ctx' | 'network'>) =>
  join(s.ctx.libraryRoot, s.network, 'pending');
export function quota(s: Scope, puts: Map<string, Buffer>, actor: Actor) {
  let count = 0,
    personal = 0,
    total = 0,
    own = 0;
  for (const c of s.db.list('change')) {
    if (c.state !== 'pending' && c.state !== 'out_of_date') continue;
    count++;
    const size = c.files.reduce((n, f) => n + (f.kind === 'put' ? f.size : 0), 0);
    total += size;
    if (principal(c.author) === s.caller.person) {
      personal++;
      if (c.author.kind !== 'folder') own += size;
    }
  }
  for (const data of puts.values()) {
    total += data.length;
    if (actor.kind !== 'folder') own += data.length;
  }
  refuseUnless(
    count < 512 && personal < 64 && total <= 500 * 1024 * 1024 && own <= 64 * 1024 * 1024,
    'limit',
  );
}
export function storeChange(s: Scope, c: LibraryChange, restoreHash?: string) {
  const dir = directory(s);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = c.files.map((f): FileInfo => {
    if (f.kind !== 'put') return f;
    const { content, ...meta } = f;
    const data = bytes(content),
      key = randomBytes(32),
      iv = randomBytes(12),
      token = randomUUID();
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const sealed = Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
    writeFileSync(join(dir, token), sealed, { mode: 0o600, flag: 'wx', flush: true });
    return {
      ...meta,
      key: key.toString('base64'),
      token,
      binary: 'base64' in content,
      size: data.length,
      oid: createHash('sha256').update(`blob ${data.length}\0`).update(data).digest('hex'),
    };
  });
  s.db.save('change', c.id, { ...c, files, restoreHash });
}
export async function loadChange(s: Scope, c: StoredChange): Promise<LibraryChange> {
  const files: FileChange[] = [];
  if (c.state !== 'withdrawn' && c.state !== 'declined')
    for (const f of c.files) {
      if (f.kind !== 'put') {
        files.push(f);
        continue;
      }
      let data: Buffer;
      if (c.state === 'approved') data = bytes(await s.git.read(f.oid));
      else {
        if (!f.key || !f.token) throw Error('Missing pending file');
        const raw = readFileSync(join(directory(s), f.token));
        const cipher = createDecipheriv(
          'aes-256-gcm',
          Buffer.from(f.key, 'base64'),
          raw.subarray(0, 12),
          { authTagLength: 16 },
        );
        cipher.setAuthTag(raw.subarray(-16));
        data = Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]);
      }
      files.push({
        kind: 'put',
        path: f.path,
        previous: f.previous,
        content: f.binary ? { base64: data.toString('base64') } : { text: data.toString() },
      });
    }
  const { restoreHash: _hash, ...change } = c;
  return { ...change, files };
}
export function finish(s: Scope, c: StoredChange) {
  s.db.save('change', c.id, {
    ...c,
    files: c.files.map((f) => (f.kind === 'put' ? { ...f, key: undefined, token: undefined } : f)),
  });
}
export function cleanPayloads(s: Pick<Scope, 'ctx' | 'network' | 'db'>) {
  const dir = directory(s);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  const keep = new Set(
    s.db
      .list('change')
      .flatMap((c) => c.files.flatMap((f) => (f.kind === 'put' && f.token ? [f.token] : []))),
  );
  for (const name of names) if (!keep.has(name)) rmSync(join(dir, name), { force: true });
}
