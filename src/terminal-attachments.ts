import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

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

export function createTerminalAttachmentStore(root: string, onError: (error: unknown) => void) {
  const sessions = new Map<string, Set<string>>();
  let writing = 0;
  let orphans = 0;
  const swept = (async () => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^batch-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
      const dir = join(root, entry.name);
      const remaining = RETENTION_MS - (Date.now() - (await stat(dir)).mtimeMs);
      if (remaining <= 0) {
        await rm(dir, { recursive: true, force: true });
        continue;
      }
      orphans++;
      setTimeout(() => {
        void rm(dir, { recursive: true, force: true })
          .then(() => orphans--)
          .catch(onError);
      }, remaining).unref();
    }
  })().catch(onError);

  async function stage(
    sessionId: string,
    images: readonly TerminalImage[],
    isLive: () => boolean,
  ): Promise<string[]> {
    validateTerminalImages(images);
    await swept;
    if (!isLive()) throw new Error('The terminal is no longer available.');
    const active = [...sessions.values()].reduce((count, dirs) => count + dirs.size, 0);
    if (
      (sessions.get(sessionId)?.size ?? 0) + writing >= MAX_SESSION_BATCHES ||
      active + writing + orphans >= MAX_ACTIVE_BATCHES
    ) {
      throw new Error('This terminal has too many staged images.');
    }
    writing++;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(root, 'batch-'));
      const paths: string[] = [];
      for (const [index, image] of images.entries()) {
        const path = join(dir, `image-${index + 1}${image.extension}`);
        await writeFile(path, image.bytes, { flag: 'wx', mode: 0o600 });
        paths.push(path);
      }
      if (!isLive()) throw new Error('The terminal is no longer available.');
      let owned = sessions.get(sessionId);
      if (!owned) {
        owned = new Set();
        sessions.set(sessionId, owned);
      }
      owned.add(dir);
      return paths;
    } catch (error) {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(onError);
      throw error;
    } finally {
      writing--;
    }
  }

  function release(sessionId: string): void {
    const owned = sessions.get(sessionId);
    sessions.delete(sessionId);
    if (!owned) return;
    for (const dir of owned) {
      if (/^batch-[A-Za-z0-9]{6}$/.test(basename(dir))) {
        void rm(dir, { recursive: true, force: true }).catch(onError);
      }
    }
  }

  function releaseMissing(exists: (sessionId: string) => boolean): void {
    for (const sessionId of sessions.keys()) if (!exists(sessionId)) release(sessionId);
  }

  return { stage, release, releaseMissing };
}
