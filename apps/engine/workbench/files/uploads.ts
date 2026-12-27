import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { appendFile, mkdir, open, rm } from 'node:fs/promises';
import path from 'node:path';
import { freeDiskBytes } from '@conduit/node-support/disk-space';
import {
  FILE_UPLOAD_LIMIT,
  type UploadPart,
  type UploadResult,
} from '@conduit/workspace/contracts/upload';
import { confined, isInsideAnyRealRoot } from '@conduit/workspace/path-guard';
import { checkEntries, stillAt } from '@conduit/workspace/place';
import { uniqueDestPath } from '@conduit/workspace/workbench/conflict';
import { takesRoot } from '@conduit/workspace/workbench/fs-mutations';
import {
  endWait,
  inTurn,
  isTaken,
  moveNew,
  TakenError,
  waitingIn,
} from '@conduit/workspace/workbench/place-new';
import type { MoveRecord, UnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';

type Denies = (file: string) => boolean;
type Limit = { count: number; bytes: number };
type Leaf = { size: number; done: boolean };
interface Upload {
  folder: string;
  name: string;
  temp: string;
  directory: boolean;
  expected: number | undefined;
  written: number;
  leaves: Map<string, Leaf>;
  record?: MoveRecord;
}
const REMOTE_LIMIT: Limit = { count: 8, bytes: 256 * 1024 * 1024 };
const DISK_RESERVE = 1024n * 1024n * 1024n;
const DISK_MESSAGE = 'There is not enough space on this machine. Keep at least 1 GiB free.';
const refused = (error: string, code?: 'busy' | 'EEXIST'): UploadResult => ({
  ok: false,
  error,
  ...(code && { code }),
});
const busy = () => refused('Other uploads need to finish first.', 'busy');
const named = (name: string) =>
  !!name &&
  name !== '.' &&
  name !== '..' &&
  !/[/\\\0]/.test(name) &&
  (process.platform !== 'win32' || !name.includes(':'));

export function createUploads(
  roots: () => readonly string[],
  trash: (path: string) => Promise<void>,
  moves: Pick<UnfinishedMoves, 'begin'>,
  limit = REMOTE_LIMIT,
  free = freeDiskBytes,
) {
  const live = new Map<string, Upload>();
  const tails = new Map<string, Promise<unknown>>();
  let closed = false;
  const reserved = (upload: Upload) => upload.expected ?? upload.written;
  const room = (id: string, bytes: number) => {
    const others = [...live].filter(([key]) => key !== id);
    return (
      others.length < limit.count &&
      (others.length === 0 ||
        bytes + others.reduce((sum, [, item]) => sum + reserved(item), 0) <= limit.bytes)
    );
  };

  function checkedFolder(folder: string) {
    const found = confined(folder, roots(), undefined, 'upload');
    if (!found.ok) throw Error(found.error);
    return found.place;
  }

  async function diskRoom(folder: string, bytes: number) {
    if ((await free(folder)) < DISK_RESERVE + BigInt(bytes)) throw Error(DISK_MESSAGE);
  }

  async function drop(id: string): Promise<void> {
    const upload = live.get(id);
    if (!upload) return;
    // Keep the reservation until the disk space can be used again.
    await rm(upload.temp, { recursive: true, force: true }).finally(() => endWait(upload.temp));
    await upload.record?.clear();
    live.delete(id);
  }

  async function begin(part: UploadPart, folder: string, remote: boolean) {
    const expected = part.entry === 'begin' ? part.bytes : undefined;
    const directory = part.entry === 'begin' && part.directory;
    if (!directory && expected !== undefined && expected > FILE_UPLOAD_LIMIT)
      return refused('Files can be up to 2 GiB.');
    if (remote && !room(part.id, expected ?? 0)) return busy();
    const temp =
      part.entry === 'begin'
        ? waitingIn(folder)
        : path.join(folder, `.conduit-upload-${randomUUID()}`);
    const record = part.entry === 'begin' ? moves.begin() : undefined;
    const upload = {
      folder,
      name: part.name,
      temp,
      directory,
      expected,
      written: 0,
      leaves: new Map<string, Leaf>(),
      record,
    };
    live.set(part.id, upload);
    await diskRoom(folder, expected ?? 0);
    const dest = path.join(folder, part.name);
    await record?.set({ from: dest, to: dest, staged: temp, copy: true });
    if (checkedFolder(part.folder) !== folder) throw Error('The target folder changed.');
    if (directory) await mkdir(temp, { mode: 0o700 });
    else await (await open(temp, 'wx', 0o600)).close();
    return { ok: true, path: dest } as const;
  }

  async function append(
    upload: Upload,
    part: Extract<UploadPart, { entry: 'append' }> | Extract<UploadPart, { entry?: undefined }>,
    remote: boolean,
  ): Promise<UploadResult> {
    const relative = part.entry === 'append' ? part.relative : [];
    if (relative.some((item) => !named(item)) || upload.directory !== relative.length > 0)
      return refused('That is not a file name.');
    const key = relative.join('/');
    const leaf = upload.leaves.get(key);
    if (leaf?.done) return refused('This file is already complete.');
    const bytes = Buffer.from(part.base64, 'base64');
    const size = (leaf?.size ?? 0) + bytes.length;
    const total = upload.written + bytes.length;
    if (size > FILE_UPLOAD_LIMIT) return refused('Files can be up to 2 GiB.');
    if (upload.expected !== undefined && total > upload.expected)
      return refused('The transfer contains more data than it declared.');
    if (remote && !room(part.id, upload.expected ?? total)) return busy();
    upload.written = total;
    await diskRoom(upload.folder, bytes.length);
    const file = path.join(upload.temp, ...relative);
    if (!stillAt(upload.temp) || (upload.directory && !isInsideAnyRealRoot(file, [upload.temp])))
      return refused('The temporary folder changed.');
    await appendFile(file, bytes, { flag: upload.directory && !leaf ? 'wx' : 'a', mode: 0o600 });
    upload.leaves.set(key, { size, done: part.last });
    return { ok: true, path: path.join(upload.folder, upload.name, ...relative) };
  }

  async function place(upload: Upload, part: UploadPart, denies?: Denies): Promise<UploadResult> {
    if (upload.expected !== undefined && upload.expected !== upload.written)
      return refused('The transfer is incomplete.');
    if ([...upload.leaves.values()].some((leaf) => !leaf.done))
      return refused('The transfer is incomplete.');
    const dest = path.join(upload.folder, upload.name);
    return inTurn(upload.folder, async () => {
      if (checkedFolder(part.folder) !== upload.folder)
        return refused('The target folder changed.');
      const old =
        part.onConflict === 'overwrite' ? lstatSync(dest, { throwIfNoEntry: false }) : undefined;
      if (old?.isDirectory() && part.entry === undefined) return refused('A folder has this name.');
      if (old && takesRoot(dest, roots())) return refused('Refusing to replace a workspace root.');
      const target =
        part.onConflict === 'rename' ? uniqueDestPath(upload.folder, upload.name, isTaken) : dest;
      if (denies?.(target)) return refused('You do not have access to this file.');
      if (old) await trash(dest);
      try {
        if (checkedFolder(part.folder) !== upload.folder) throw Error('The target folder changed.');
        const move = { from: dest, staged: upload.temp, to: target, copy: true };
        const record = upload.record;
        await record?.set(move);
        checkEntries(upload.temp, target);
        await moveNew(upload.temp, target, {
          hidden: true,
          copying: record ? (made) => record.set({ ...move, made }) : undefined,
        });
        return { ok: true, path: target };
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        if (old) return refused(`${why} The file it should replace is in the trash.`);
        if (error instanceof TakenError) {
          return {
            ok: false,
            error: why,
            code: 'EEXIST',
            destIsDir: lstatSync(target, { throwIfNoEntry: false })?.isDirectory(),
          };
        }
        return refused(why);
      }
    });
  }

  async function take(
    part: UploadPart,
    denies: Denies | undefined,
    remote: boolean,
  ): Promise<UploadResult> {
    if (closed) return refused('This window is closed.');
    if (part.entry === 'cancel') return { ok: true, path: '' };
    if (!named(part.name)) return refused('That is not a file name.');
    const folder = checkedFolder(part.folder);
    const current = live.get(part.id);
    if (current && (current.folder !== folder || current.name !== part.name))
      return refused('This upload began with another file.');
    if (part.entry === 'begin') {
      if (current) return refused('This upload is already open.');
      return begin(part, folder, remote);
    }
    if (!current && part.entry === undefined) {
      const opened = await begin(part, folder, remote);
      if (!opened.ok) return opened;
    }
    const upload = live.get(part.id);
    if (!upload) return refused('This upload is no longer open.');
    switch (part.entry) {
      case 'directory': {
        if (
          !upload.directory ||
          !part.relative.length ||
          part.relative.some((item) => !named(item))
        )
          return refused('That is not a folder name.');
        const dir = path.join(upload.temp, ...part.relative);
        if (!stillAt(upload.temp) || !isInsideAnyRealRoot(dir, [upload.temp]))
          return refused('The temporary folder changed.');
        await mkdir(dir, { mode: 0o700 });
        return { ok: true, path: path.join(folder, part.name, ...part.relative) };
      }
      case 'commit':
        return place(upload, part, denies);
      case 'append':
        return append(upload, part, remote);
      default: {
        const copied = await append(upload, part, remote);
        return copied.ok && part.last ? place(upload, part, denies) : copied;
      }
    }
  }

  return {
    part(part: UploadPart, denies?: Denies, remote = false): Promise<UploadResult> {
      if (
        remote &&
        !live.has(part.id) &&
        !tails.has(part.id) &&
        new Set([...tails.keys(), ...live.keys()]).size >= limit.count
      )
        return Promise.resolve(busy());
      const run = async () => {
        try {
          const result = await take(part, denies, remote);
          const keep =
            !result.ok &&
            (result.code === 'busy' || (part.entry === 'commit' && result.code === 'EEXIST'));
          if (
            !keep &&
            (!result.ok ||
              part.entry === 'commit' ||
              part.entry === 'cancel' ||
              (part.entry === undefined && part.last))
          )
            await drop(part.id);
          return result;
        } catch (error) {
          // It stays in `live`, so closing tries again. The answer is the first error.
          await drop(part.id).catch(() => {});
          return refused(error instanceof Error ? error.message : String(error));
        }
      };
      const result = (tails.get(part.id) ?? Promise.resolve()).then(run);
      tails.set(part.id, result);
      void result.then(() => {
        if (tails.get(part.id) === result) tails.delete(part.id);
      });
      return result;
    },
    async close() {
      closed = true;
      await Promise.all(tails.values());
      await Promise.all([...live.keys()].map(drop));
    },
  };
}
