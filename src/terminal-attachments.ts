import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';

import { TERMINAL_IMAGE_BYTES, TERMINAL_IMAGE_COUNT } from './contracts/link-protocol';

const MAX_SESSION_BATCHES = 16;
const MAX_ACTIVE_BATCHES = 128;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const FORMATS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'] as const;
type ImageExtension = (typeof FORMATS)[number];
export type TerminalImage = { extension: ImageExtension; bytes: Buffer };
export type TerminalImageWire = { extension: string; base64: string };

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

export function validateTerminalImages(images: readonly TerminalImage[]): void {
  if (
    images.length === 0 ||
    images.length > TERMINAL_IMAGE_COUNT ||
    images.reduce((sum, image) => sum + image.bytes.length, 0) > TERMINAL_IMAGE_BYTES
  ) {
    throw new Error('Paste up to 8 images totaling 8 MiB.');
  }
  if (!images.every(isImage)) throw new Error('The image data does not match its file type.');
}

export function decodeTerminalImages(raw: unknown): TerminalImage[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > TERMINAL_IMAGE_COUNT) {
    throw new Error('Paste up to 8 images totaling 8 MiB.');
  }
  let remaining = TERMINAL_IMAGE_BYTES;
  const images = raw.map((value: unknown) => {
    if (!value || typeof value !== 'object' || !('extension' in value) || !('base64' in value)) {
      throw new Error('Invalid image');
    }
    const extension = typeof value.extension === 'string' && extensionOf(value.extension);
    const base64 = value.base64;
    if (!extension || typeof base64 !== 'string' || base64.length > Math.ceil(remaining / 3) * 4) {
      throw new Error('Invalid or oversized image');
    }
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > remaining || bytes.toString('base64') !== base64) {
      throw new Error('Invalid or oversized image');
    }
    remaining -= bytes.length;
    return { extension, bytes };
  });
  validateTerminalImages(images);
  return images;
}

export function readDroppedTerminalImages(raw: unknown): TerminalImage[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > TERMINAL_IMAGE_COUNT) {
    throw new Error('Paste up to 8 images totaling 8 MiB.');
  }
  let remaining = TERMINAL_IMAGE_BYTES;
  const images = raw.map((value: unknown) => {
    if (!value || typeof value !== 'object' || !('name' in value) || !('data' in value)) {
      throw new Error('Invalid dropped image.');
    }
    const extension = typeof value.name === 'string' && extensionOf(extname(value.name));
    if (!extension || !(value.data instanceof ArrayBuffer) || value.data.byteLength > remaining) {
      throw new Error('Paste up to 8 supported images totaling 8 MiB.');
    }
    remaining -= value.data.byteLength;
    return { extension, bytes: Buffer.from(value.data) };
  });
  validateTerminalImages(images);
  return images;
}

export async function readTerminalImages(paths: readonly string[]): Promise<TerminalImage[]> {
  if (paths.length > TERMINAL_IMAGE_COUNT) throw new Error('Paste up to 8 images totaling 8 MiB.');
  let remaining = TERMINAL_IMAGE_BYTES;
  const images: TerminalImage[] = [];
  for (const path of paths) {
    const extension = extensionOf(extname(path));
    if (!extension) throw new Error('Unsupported image file type.');
    // A nonblocking open keeps devices and FIFOs from hanging the host before fstat.
    const file = await open(
      path,
      constants.O_RDONLY |
        (process.platform === 'win32' ? 0 : constants.O_NONBLOCK | constants.O_NOFOLLOW),
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > remaining)
        throw new Error('Invalid or oversized image file.');
      const buffer = Buffer.alloc(info.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== info.size) throw new Error('The image changed while it was being read.');
      remaining -= bytesRead;
      images.push({ extension, bytes: buffer.subarray(0, bytesRead) });
    } finally {
      await file.close();
    }
  }
  validateTerminalImages(images);
  return images;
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
  limits = {
    session: MAX_SESSION_BATCHES,
    global: MAX_ACTIVE_BATCHES,
    machine: 32,
    retention: RETENTION_MS,
  },
) {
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

  function stage(
    owner: BatchOwner,
    images: readonly TerminalImage[],
    isLive: () => boolean,
  ): Promise<StagedTerminalImages> {
    const operation = queue.then(async () => {
      const stagingRoot = await ready;
      if (!isLive()) throw new Error('The terminal is no longer available.');
      if (owner.machineId) validateTerminalImages(images);
      else if (
        images.length !== 1 ||
        images[0].bytes.length > 64 * 1024 * 1024 ||
        images[0].extension !== '.png' ||
        !isImage(images[0])
      ) {
        throw new Error('Paste a screenshot up to 64 MiB.');
      }
      const owned = [...batches].filter(
        ([, batch]) =>
          batch.owner?.sessionId === owner.sessionId && batch.owner.machineId === owner.machineId,
      );
      if (owned.length >= limits.session) await remove(owned[0][0]);
      if (owner.machineId) {
        const peer = [...batches].filter(([, batch]) => batch.owner?.machineId === owner.machineId);
        if (peer.length >= limits.machine) await remove(peer[0][0]);
      }
      while (batches.size >= limits.global) {
        const oldest =
          [...batches].find(([, batch]) => !batch.owner) ??
          [...batches].find(([, batch]) => batch.owner?.machineId === owner.machineId);
        if (!oldest) throw new Error('The linked machine has too many staged images.');
        await remove(oldest[0]);
      }
      const dir = await mkdtemp(join(stagingRoot, 'batch-'));
      try {
        const paths: string[] = [];
        for (const [index, image] of images.entries()) {
          const path = join(dir, `image-${index + 1}${image.extension}`);
          await writeFile(path, image.bytes, { flag: 'wx', mode: 0o600 });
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
    discard,
    release: (id: string) => releaseMissing((sessionId) => sessionId !== id),
    releaseMissing,
  };
}
