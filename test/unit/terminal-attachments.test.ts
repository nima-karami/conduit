import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTerminalPaste } from '../../electron/terminal-paste';
import {
  createTerminalAttachmentStore,
  decodeTerminalImages,
  terminalAttachmentRoot,
} from '../../src/terminal-attachments';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const image = { extension: '.png' as const, bytes: png };

describe('terminal image sources and staging', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'terminal-images-test-'));
  });
  afterEach(async () => await rm(root, { recursive: true, force: true }));

  const fakeClipboard = (
    formats: string[],
    text = '',
    buffer = Buffer.alloc(0),
    bitmap?: Buffer,
  ) => ({
    availableFormats: () => formats,
    readText: () => text,
    readBuffer: () => buffer,
    readImage: vi.fn(() => ({ isEmpty: () => !bitmap, toPNG: () => bitmap ?? Buffer.alloc(0) })),
  });

  it('reads bitmap-only screenshots as PNG and ignores an empty clipboard', async () => {
    expect(
      await readTerminalPaste(fakeClipboard(['image/png'], '', Buffer.alloc(0), png), 'linux'),
    ).toEqual({ images: [image] });
    expect(await readTerminalPaste(fakeClipboard([]), 'linux')).toBeNull();
  });

  it('can still paste text if a native file-list probe fails', async () => {
    const clipboard = fakeClipboard(['text/uri-list', 'text/plain'], 'https://example.com');
    const windows = async () => {
      throw new Error('No file list');
    };
    expect(await readTerminalPaste(clipboard, 'win32', { windows, mac: async () => [] })).toEqual({
      text: 'https://example.com',
    });
  });

  it('keeps text ahead of an incidental bitmap', async () => {
    const clipboard = fakeClipboard(['text/plain', 'image/png'], 'dictation\nsecond line');
    expect(await readTerminalPaste(clipboard, 'linux')).toEqual({ text: 'dictation\nsecond line' });
    expect(clipboard.readImage).not.toHaveBeenCalled();
  });

  it.each([
    ['linux', 'text/uri-list'],
    ['linux', 'x-special/gnome-copied-files'],
    ['darwin', 'public.file-url'],
    ['win32', 'CF_HDROP'],
  ] as const)('reads a copied image file on %s via %s', async (platform, format) => {
    const file = join(root, 'copied image.png');
    await writeFile(file, png);
    const clipboard = fakeClipboard(
      [format, 'text/plain'],
      'display alias',
      Buffer.from(pathToFileURL(file).href),
    );
    const windows = vi.fn(async () => [file]);
    const mac = vi.fn(async () => [file]);
    expect(await readTerminalPaste(clipboard, platform, { windows, mac })).toEqual({
      paths: [file],
    });
    expect(windows).toHaveBeenCalledTimes(platform === 'win32' ? 1 : 0);
    expect(mac).toHaveBeenCalledTimes(platform === 'darwin' ? 1 : 0);
  });

  it('returns paths only after staging all images and removes aborted batches', async () => {
    const staging = createTerminalAttachmentStore(root, (error) => {
      throw error;
    });
    const live = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    await expect(staging.stage({ sessionId: 'id' }, [image], live)).rejects.toThrow(
      'no longer available',
    );
    expect(await readdir(root)).toEqual([]);
    const { paths } = await staging.stage(
      { sessionId: 'id', machineId: 'peer' },
      [image, image],
      () => true,
    );
    expect(paths).toHaveLength(2);
    expect(await Promise.all(paths.map((path) => readFile(path)))).toEqual([png, png]);
  });

  const noError = (error: unknown) => {
    throw error;
  };
  const limits = { session: 2, global: 3, machine: 2, retention: 60_000 };
  const active = () => true;

  it('evicts the oldest session batch at the cap and releases the remainder', async () => {
    const store = createTerminalAttachmentStore(root, noError, limits);
    const owner = { sessionId: 'one' };
    const [old, middle, latest] = await Promise.all(
      Array.from({ length: 3 }, () => store.stage(owner, [image], active)),
    );
    await expect(readFile(old.paths[0])).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(middle.paths[0])).toEqual(png);
    expect(await readFile(latest.paths[0])).toEqual(png);
    await store.release(owner.sessionId);
    expect(await readdir(root)).toEqual([]);
  });

  it('expires live and orphaned batches, evicting an orphan before a live batch', async () => {
    const stale = join(root, 'batch-stale1');
    const orphan = join(root, 'batch-fresh1');
    await Promise.all([mkdir(stale), mkdir(orphan)]);
    await utimes(stale, 0, 0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const store = createTerminalAttachmentStore(root, noError, { ...limits, global: 2 });
      const first = await store.stage({ sessionId: 'one' }, [image], active);
      await store.stage({ sessionId: 'two' }, [image], active);
      expect(await readdir(root)).not.toContain('batch-stale1');
      expect(await readdir(root)).not.toContain('batch-fresh1');
      expect(await readFile(first.paths[0])).toEqual(png);
      await vi.advanceTimersByTimeAsync(limits.retention);
      await store.releaseMissing(() => true);
      expect(await readdir(root)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('limits each remote peer and refuses foreign batch discards', async () => {
    const store = createTerminalAttachmentStore(root, noError, limits);
    const owner = { sessionId: 'one', machineId: 'peer' };
    const other = await store.stage({ sessionId: 'other', machineId: 'other' }, [image], active);
    const first = await store.stage(owner, [image], active);
    await store.stage({ ...owner, sessionId: 'two' }, [image], active);
    const newest = await store.stage({ ...owner, sessionId: 'three' }, [image], active);
    await expect(readFile(first.paths[0])).rejects.toMatchObject({ code: 'ENOENT' });
    await store.discard({ ...owner, sessionId: 'three', machineId: 'other' }, newest.batchId);
    await store.discard(owner, newest.batchId);
    expect(await readFile(newest.paths[0])).toEqual(png);
    expect(await readFile(other.paths[0])).toEqual(png);
    await store.discard({ ...owner, sessionId: 'three' }, newest.batchId);
    await expect(readdir(dirname(newest.paths[0]))).rejects.toMatchObject({ code: 'ENOENT' });
    await store.releaseMissing(() => false);
  });

  it('does not evict another peer’s batch in the same session', async () => {
    const store = createTerminalAttachmentStore(root, noError, { ...limits, session: 1 });
    const sessionId = 'shared';
    const other = await store.stage({ sessionId, machineId: 'other' }, [image], active);
    const owner = { sessionId, machineId: 'peer' };
    const first = await store.stage(owner, [image], active);
    const newest = await store.stage(owner, [image], active);
    await expect(readFile(first.paths[0])).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(other.paths[0])).toEqual(png);
    expect(await readFile(newest.paths[0])).toEqual(png);
    await store.release(sessionId);
  });

  it.skipIf(process.platform !== 'linux')(
    'prefers an absolute XDG runtime directory on Linux',
    () => {
      vi.stubEnv('XDG_RUNTIME_DIR', root);
      try {
        expect(dirname(terminalAttachmentRoot('profile'))).toBe(root);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'uses a private fallback when the staging root is a symlink',
    async () => {
      const alias = join(root, 'alias');
      await symlink(root, alias);
      const store = createTerminalAttachmentStore(alias, noError);
      const { paths } = await store.stage({ sessionId: 'local' }, [image], active);
      const fallback = dirname(dirname(paths[0]));
      try {
        expect(fallback).not.toBe(alias);
        expect(dirname(fallback)).toBe(tmpdir());
        expect(basename(fallback)).toMatch(/^conduit-images-[A-Za-z0-9]{6}$/);
        expect((await lstat(fallback)).mode & 0o777).toBe(0o700);
        expect(await readFile(paths[0])).toEqual(png);
        const next = await store.stage({ sessionId: 'local' }, [image], active);
        expect(dirname(dirname(next.paths[0]))).toBe(fallback);
        expect(await readdir(root)).toEqual(['alias']);
      } finally {
        await store.release('local');
        if (fallback !== alias && dirname(fallback) === tmpdir())
          await rm(fallback, { recursive: true, force: true });
      }
    },
  );

  it('stages a local bitmap above the linked limit', async () => {
    const store = createTerminalAttachmentStore(root, noError);
    const bytes = Buffer.alloc(9 * 1024 * 1024);
    png.copy(bytes);
    const result = await store.stage({ sessionId: 'local' }, [{ ...image, bytes }], active);
    expect((await readFile(result.paths[0])).length).toBe(bytes.length);
    await store.release('local');
  });

  it('rejects noncanonical wire data and image types with mismatched bytes', () => {
    const payload = { extension: '.png', base64: png.toString('base64') };
    expect(decodeTerminalImages([payload])).toEqual([image]);
    expect(() => decodeTerminalImages([{ ...payload, base64: `${payload.base64}!` }])).toThrow();
    expect(() => decodeTerminalImages([{ ...payload, extension: '.jpeg' }])).toThrow();
  });
});
