// @vitest-environment jsdom
import { DOWNLOAD_CHUNK_BYTES, type ReadFileChunk } from '@conduit/workspace/contracts/download';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetToastsForTest, getToastsSnapshot } from '../overlays/toast-store';
import { downloadFile } from './download-file';

const read = vi.hoisted(() => vi.fn<ReadFileChunk>());
vi.mock('../bridge', () => ({
  isDesktop: false,
  callsOn: () => ({ readFileChunk: read }),
  nativeFileDownload: vi.fn(),
}));
const path = qualify('00000000-0000-4000-8000-000000000010', '/project/Résumé 日本語.html');
const blobUrl = vi.fn(() => 'blob:fixture');
let links: HTMLAnchorElement[];
beforeEach(() => {
  read.mockReset();
  __resetToastsForTest();
  vi.useFakeTimers();
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL: blobUrl, revokeObjectURL: vi.fn() }),
  );
  blobUrl.mockClear();
  links = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    links.push(this);
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __resetToastsForTest();
});

it('hands an HTML file to the browser as an attachment with its Unicode name', async () => {
  const saved = '<p>Saved bytes</p>';
  read.mockResolvedValue({ ok: true, version: 'xyz', size: saved.length, base64: btoa(saved) });
  await downloadFile(path);
  expect(blobUrl).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      size: saved.length,
      type: 'application/octet-stream',
    }),
  );
  expect(links[0]?.download).toBe('Résumé 日本語.html');
  expect(getToastsSnapshot()).toEqual([]);
});

it('shows one retry when the saved file changes before the final chunk', async () => {
  const base64 = Buffer.alloc(DOWNLOAD_CHUNK_BYTES, 42).toString('base64');
  read
    .mockResolvedValueOnce({ ok: true, version: 'xyz', size: DOWNLOAD_CHUNK_BYTES + 1, base64 })
    .mockResolvedValueOnce({ ok: false, code: 'changed', error: 'The file changed.' });
  await downloadFile(path);
  expect(blobUrl).not.toHaveBeenCalled();
  expect(getToastsSnapshot()).toMatchObject([
    {
      message: 'Résumé 日本語.html changed while downloading.',
      variant: 'error',
      action: { label: 'Try again' },
    },
  ]);
});
