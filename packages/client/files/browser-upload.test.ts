import {
  FILE_UPLOAD_LIMIT,
  UPLOAD_CHUNK_BYTES,
  type UploadPart,
} from '@conduit/workspace/contracts/upload';
import { expect, it, vi } from 'vitest';
import { uploadDroppedItems } from './browser-upload';

const file = (name: string, size: number) => ({
  kind: 'file' as const,
  name,
  size,
  slice: vi.fn((from: number, to: number) => new Blob([new Uint8Array(to - from)])),
});

it('sends a drop in order and preserves the directory tree without reading whole files', async () => {
  const files = Array.from({ length: 30 }, (_, i) => file(`file-${i}.txt`, 12));
  const big = file('nested.bin', UPLOAD_CHUNK_BYTES + 20);
  const upload = vi.fn(async (part: UploadPart) => ({
    ok: true as const,
    path: `/project/${part.name}`,
  }));
  const result = await uploadDroppedItems(
    [
      ...files,
      {
        kind: 'directory',
        name: 'Folder',
        children: [{ kind: 'directory', name: 'Subfolder', children: [big] }],
      },
    ],
    '/project',
    {
      upload,
      conflict: async () => 'cancel',
      failed: vi.fn(),
    },
  );
  expect(result).toHaveLength(31);
  expect(upload.mock.calls.filter(([p]) => p.entry === 'commit')).toHaveLength(31);
  expect(upload.mock.calls.map(([p]) => p)).toContainEqual(
    expect.objectContaining({
      name: 'Folder',
      entry: 'append',
      relative: ['Subfolder', 'nested.bin'],
    }),
  );
  expect(big.slice.mock.calls).toEqual([
    [0, UPLOAD_CHUNK_BYTES],
    [UPLOAD_CHUNK_BYTES, big.size],
  ]);
});

it('explains oversized files before sending their contents and continues the drop', async () => {
  const large = file('too-big.bin', FILE_UPLOAD_LIMIT + 1);
  const upload = vi.fn(async (part: UploadPart) => ({
    ok: true as const,
    path: `/project/${part.name}`,
  }));
  const failed = vi.fn();
  await uploadDroppedItems([large, file('small.txt', 3)], '/project', {
    upload,
    conflict: async () => 'cancel',
    failed,
  });
  expect(large.slice).not.toHaveBeenCalled();
  expect(upload.mock.calls.every(([p]) => p.name !== 'too-big.bin')).toBe(true);
  expect(failed).toHaveBeenCalledWith('too-big.bin', expect.stringContaining('2 GiB'));
});

it('waits for a busy transfer without rereading its bytes', async () => {
  vi.useFakeTimers();
  try {
    const source = file('waiting.txt', 5);
    let tries = 0;
    const upload = vi.fn(async (part: UploadPart) =>
      part.entry === 'begin' && tries++ === 0
        ? { ok: false as const, code: 'busy' as const, error: 'Busy' }
        : { ok: true as const, path: '/project/waiting.txt' },
    );
    const failed = vi.fn();
    const result = uploadDroppedItems([source], '/project', {
      upload,
      failed,
      conflict: async () => 'cancel',
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toEqual(['/project/waiting.txt']);
    expect(source.slice).toHaveBeenCalledExactlyOnceWith(0, 5);
    expect(upload.mock.calls.map(([part]) => part.entry)).toEqual([
      'begin',
      'begin',
      'append',
      'commit',
    ]);
    expect(failed).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('cancels the engine stage while the browser is still reading its next chunk', async () => {
  const controller = new AbortController();
  let reading!: () => void;
  const started = new Promise<void>((resolve) => {
    reading = resolve;
  });
  const blob = new Blob(['staged']);
  const read = vi.spyOn(blob, 'arrayBuffer').mockImplementation(() => {
    reading();
    return new Promise(() => {});
  });
  const upload = vi.fn(async (part: UploadPart) => ({
    ok: true as const,
    path: `/project/${part.name}`,
  }));
  const failed = vi.fn();
  const result = uploadDroppedItems(
    [{ kind: 'file', name: 'staged.txt', size: blob.size, slice: () => blob }],
    '/project',
    { upload, failed, conflict: async () => 'cancel', signal: controller.signal },
  );
  await started;
  controller.abort();
  await expect(result).resolves.toEqual([]);
  expect(read).toHaveBeenCalledOnce();
  expect(upload.mock.calls.map(([part]) => part.entry)).toEqual(['begin', 'cancel']);
  expect(failed).not.toHaveBeenCalled();
});
