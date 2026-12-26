import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join } from 'node:path';

import { TERMINAL_IMAGE_BYTES, TERMINAL_IMAGE_COUNT } from '../contracts/terminal-images';

const MAX_SESSION_BATCHES = 16;
const MAX_ACTIVE_BATCHES = 128;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const FORMATS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'] as const;
type ImageExtension = (typeof FORMATS)[number];
export type TerminalImage = { extension: ImageExtension; bytes: Buffer };

function extensionOf(value: string): ImageExtension | undefined {
  return FORMATS.find((extension) => extension === value.toLowerCase());
}

export function isTerminalImagePath(path: string): boolean {
  return extensionOf(extname(path)) !== undefined;
}

function isImage({ extension, bytes }: TerminalImage): boolean {
  switch (extension) {
    case '.png':
      return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case '.jpg':
    case '.jpeg':
      return bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
    case '.gif':
      return /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6));
    case '.webp':
      return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  }
}

export function terminalAttachmentRoot(profile: string, linked = false): string {
  const key = createHash('sha256')
    .update(profile)
    .update(linked ? ':linked' : ':local')
    .digest('hex')
    .slice(0, 24);
  const runtime = process.env.XDG_RUNTIME_DIR;
  const parent =
    process.platform === 'linux' && runtime && isAbsolute(runtime) ? runtime : tmpdir();
  return join(parent, `conduit-images-${key}`);
}

type BatchOwner = { sessionId: string; machineId?: string };
type Batch = { dir: string; owner: BatchOwner | null; timer: NodeJS.Timeout };
export type StagedTerminalImages = { batchId: string; paths: string[] };

export function createTerminalAttachmentStore(
  root: string,
  onError: (error: unknown) => void,
  overrides: Partial<{
    session: number;
    global: number;
    machine: number;
    retention: number;
  }> = {},
) {
  const limits = {
    session: MAX_SESSION_BATCHES,
    global: MAX_ACTIVE_BATCHES,
    machine: 32,
    retention: RETENTION_MS,
    ...overrides,
  };
  const batches = new Map<string, Batch>();
  let queue = Promise.resolve();

  async function remove(id: string): Promise<void> {
    const batch = batches.get(id);
    if (!batch) return;
    clearTimeout(batch.timer);
    await rm(batch.dir, { recursive: true, force: true });
    batches.delete(id);
  }

  function remember(id: string, dir: string, owner: BatchOwner | null, remaining: number): void {
    const timer = setTimeout(() => {
      const expired = queue.then(() => remove(id));
      queue = expired.catch(onError);
    }, remaining).unref();
    batches.set(id, { dir, owner, timer });
  }

  const ready = (async () => {
    try {
      await mkdir(root, { mode: 0o700, recursive: true });
      const info = await lstat(root);
      if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) {
        throw new Error('The terminal image directory is not private.');
      }
      if (process.platform !== 'win32') await chmod(root, 0o700);
    } catch {
      // A predictable name in a shared temp directory can be occupied by another user.
      return mkdtemp(join(tmpdir(), 'conduit-images-'));
    }
    const children = await readdir(root, { withFileTypes: true });
    const orphans = await Promise.all(
      children
        .filter((entry) => entry.isDirectory() && /^batch-[A-Za-z0-9]{6}$/.test(entry.name))
        .map(async (entry) => {
          const dir = join(root, entry.name);
          return { dir, at: (await lstat(dir)).mtimeMs };
        }),
    );
    for (const { dir, at } of orphans.sort((a, b) => a.at - b.at)) {
      const remaining = limits.retention - (Date.now() - at);
      if (remaining <= 0) await rm(dir, { recursive: true, force: true });
      else remember(randomUUID(), dir, null, remaining);
    }
    return root;
  })();
  void ready.catch(onError);

  function writeBatch(
    owner: BatchOwner,
    files: () => readonly { name: string; bytes: Buffer }[],
    isLive: () => boolean,
  ): Promise<StagedTerminalImages> {
    const operation = queue.then(async () => {
      const stagingRoot = await ready;
      if (!isLive()) throw new Error('The terminal is no longer available.');
      const staged = files();
      const owned = [...batches].filter(([, batch]) => batch.owner?.sessionId === owner.sessionId);
      if (owned.length >= limits.session) await remove(owned[0][0]);
      if (owner.machineId) {
        const peer = [...batches].filter(([, batch]) => batch.owner?.machineId === owner.machineId);
        if (peer.length >= limits.machine) {
          // Another device never costs another session its staged files.
          const replaceable = peer.find(([, batch]) => batch.owner?.sessionId === owner.sessionId);
          if (!replaceable) throw new Error('Too many staged images.');
          await remove(replaceable[0]);
        }
      }
      while (batches.size >= limits.global) {
        const oldest =
          [...batches].find(([, batch]) => !batch.owner) ??
          [...batches].find(
            ([, batch]) =>
              batch.owner?.machineId === owner.machineId &&
              (!owner.machineId || batch.owner?.sessionId === owner.sessionId),
          );
        if (!oldest) throw new Error('Too many staged images.');
        await remove(oldest[0]);
      }
      const dir = await mkdtemp(join(stagingRoot, 'batch-'));
      try {
        const paths: string[] = [];
        for (const file of staged) {
          const path = join(dir, file.name);
          await writeFile(path, file.bytes, { flag: 'wx', mode: 0o600 });
          paths.push(path);
        }
        if (!isLive()) throw new Error('The terminal is no longer available.');
        const batchId = randomUUID();
        remember(batchId, dir, owner, limits.retention);
        return { batchId, paths };
      } catch (error) {
        await rm(dir, { recursive: true, force: true }).catch(onError);
        throw error;
      }
    });
    queue = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  function stage(owner: BatchOwner, images: readonly TerminalImage[], isLive: () => boolean) {
    return writeBatch(
      owner,
      () => {
        if (
          images.length !== 1 ||
          images[0].bytes.length > 64 * 1024 * 1024 ||
          images[0].extension !== '.png' ||
          !isImage(images[0])
        )
          throw new Error('Paste a screenshot up to 64 MiB.');
        return images.map((image, index) => ({
          name: `image-${index + 1}${image.extension}`,
          bytes: image.bytes,
        }));
      },
      isLive,
    );
  }

  function stageFiles(
    owner: BatchOwner & { machineId: string },
    files: readonly { name: string; base64: string }[],
    isLive: () => boolean,
  ) {
    return writeBatch(
      owner,
      () => {
        const hint =
          'Drop up to 8 files totaling 8 MiB here. For larger files or folders, use File Explorer.';
        if (!files.length || files.length > TERMINAL_IMAGE_COUNT) throw Error(hint);
        let remaining = TERMINAL_IMAGE_BYTES;
        const used = new Set<string>();
        return files.map((file, index) => {
          if (file.base64.length > Math.ceil(remaining / 3) * 4) throw Error(hint);
          const bytes = Buffer.from(file.base64, 'base64');
          if (bytes.length > remaining || bytes.toString('base64') !== file.base64)
            throw Error(hint);
          remaining -= bytes.length;
          const safe = basename(file.name.replaceAll(String.fromCharCode(92), '/'))
            .replace(/[^a-z0-9 ._'+-]/gi, '_')
            .replace(/^[ .]+|[ .]+$/g, '');
          const extension = extname(safe).slice(0, 32);
          const stem =
            safe
              .slice(0, safe.length - extname(safe).length)
              .slice(0, 120)
              .trim() || 'file';
          let name = stem + extension;
          if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[.]|$)/i.test(name)) name = '_' + name;
          while (used.has(name.toLowerCase())) name = `${index + 1}-${name}`;
          used.add(name.toLowerCase());
          return { name, bytes };
        });
      },
      isLive,
    );
  }

  function discard(owner: BatchOwner, id: string): Promise<void> {
    const operation = queue.then(async () => {
      const batch = batches.get(id);
      if (
        batch?.owner?.sessionId === owner.sessionId &&
        batch?.owner?.machineId === owner.machineId
      ) {
        await remove(id);
      }
    });
    queue = operation.catch(onError);
    return queue;
  }

  function releaseMissing(exists: (sessionId: string) => boolean): Promise<void> {
    const operation = queue.then(async () => {
      for (const [id, batch] of batches) {
        if (batch.owner && !exists(batch.owner.sessionId)) await remove(id);
      }
    });
    queue = operation.catch(onError);
    return queue;
  }

  return {
    stage,
    stageFiles,
    discard,
    release: (id: string) => releaseMissing((sessionId) => sessionId !== id),
    releaseMissing,
  };
}
