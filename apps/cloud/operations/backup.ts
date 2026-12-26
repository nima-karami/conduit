import {
  chmod,
  copyFile,
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { replayErasures } from '../library/erase';
import type { CloudContext } from '../module';
import { invalidate } from './removals';

async function snapshot(
  source: string,
  destination: string,
  writeDatabase: (file: string) => Promise<void>,
  pinned?: () => void,
  afterCopy?: (file: string) => Promise<void>,
) {
  const rel = relative(resolve(source), resolve(destination));
  if (!rel.startsWith(`..${sep}`)) throw Error('Choose a separate backup directory');
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(parent, '.snapshot-'));
  try {
    const file = join(temp, 'cloud.sqlite');
    await writeDatabase(file);
    await chmod(file, 0o600);
    const pin = pinned ? await mkdtemp(join(source, '.pinned-')) : undefined;
    try {
      if (pin) {
        await pinFiles(join(source, 'library'), join(pin, 'library'));
        pinned?.();
      }
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
          throw Error('Invalid backup');
        db.prepare('SELECT name FROM migrations').all();
      } finally {
        db.close();
      }
      for (const name of ['signing.pem', 'library'])
        await cp(join(name === 'library' && pin ? pin : source, name), join(temp, name), {
          recursive: true,
          errorOnExist: true,
          force: false,
          filter: async (path) => {
            const info = await lstat(path);
            if (!info.isFile() && !info.isDirectory()) throw Error('Unsupported backup entry');
            return true;
          },
        });
    } finally {
      if (pin) await rm(pin, { recursive: true, force: true });
    }
    await afterCopy?.(file);
    await chmod(join(temp, 'signing.pem'), 0o600);
    await mkdir(destination, { mode: 0o700 });
    await rename(temp, destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Git objects and pending blobs are immutable. Pin their inodes until the slow
// copy finishes, and snapshot mutable refs while Library mutations are fenced.
async function pinFiles(source: string, target: string, immutable = false) {
  await mkdir(target, { mode: 0o700 });
  for (const item of await readdir(source, { withFileTypes: true })) {
    const input = join(source, item.name),
      output = join(target, item.name);
    if (item.isDirectory())
      await pinFiles(
        input,
        output,
        immutable || item.name === 'objects' || item.name === 'pending',
      );
    else if (!item.isFile()) throw Error('Unsupported backup entry');
    else if (immutable) await link(input, output);
    else await copyFile(input, output);
  }
}
export async function createBackup(ctx: CloudContext, destination: string, pinned: () => void) {
  await snapshot(
    dirname(ctx.libraryRoot),
    destination,
    async (path) => {
      await backup(ctx.db, path);
    },
    pinned,
  );
}
export async function restoreBackup(source: string, data: string, log?: string) {
  let report = { applied: 0, skipped: 0 };
  await snapshot(
    source,
    data,
    async (path) => {
      await cp(join(source, 'cloud.sqlite'), path);
    },
    undefined,
    async (path) => {
      const db = new DatabaseSync(path);
      try {
        const recovered = invalidate(db, log);
        report = recovered.report;
        for (const id of recovered.deletedNetworks) {
          if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Invalid network id');
          await rm(join(dirname(path), 'library', id), { recursive: true, force: true });
        }
        const records = recovered.erasures;
        if (records.length) await replayErasures(db, join(dirname(path), 'library'), records);
      } finally {
        db.close();
      }
    },
  );
  return report;
}
