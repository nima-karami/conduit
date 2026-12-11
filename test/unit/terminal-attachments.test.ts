import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTerminalPaste } from '../../electron/terminal-paste';
import {
  createTerminalAttachmentStore,
  decodeTerminalImages,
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
      Buffer.from(`file://${encodeURI(file)}`),
    );
    expect(
      await readTerminalPaste(clipboard, platform, {
        windows: async () => [file],
        mac: async () => [file],
      }),
    ).toEqual({ images: [image] });
  });

  it('returns paths only after staging all images and removes aborted batches', async () => {
    const staging = createTerminalAttachmentStore(root, (error) => {
      throw error;
    });
    const live = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    await expect(staging.stage('id', [image], live)).rejects.toThrow('no longer available');
    expect(await readdir(root)).toEqual([]);
    const paths = await staging.stage('id', [image, image], () => true);
    expect(paths).toHaveLength(2);
    expect(await Promise.all(paths.map((path) => readFile(path)))).toEqual([png, png]);
  });

  it('rejects noncanonical wire data and image types with mismatched bytes', () => {
    const payload = { extension: '.png', base64: png.toString('base64') };
    expect(decodeTerminalImages([payload])).toEqual([image]);
    expect(() => decodeTerminalImages([{ ...payload, base64: `${payload.base64}!` }])).toThrow();
    expect(() => decodeTerminalImages([{ ...payload, extension: '.jpeg' }])).toThrow();
  });
});
