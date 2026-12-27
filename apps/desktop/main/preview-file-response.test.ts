import * as fs from 'node:fs';
import {
  appendFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MAX_PREVIEW_BYTES } from '../../../packages/workspace/preview-url';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { previewFileResponse, servePreview } from './preview-protocol';

describe('previewFileResponse', () => {
  it('streams the file with its type and length, without a whole-file readFile', async () => {
    const file = join(realpathSync.native(testTempDir('pfr-')), 'a.html');
    const content = 'x'.repeat(200_000);
    writeFileSync(file, content);
    const read = vi.spyOn(fs.promises, 'readFile');
    try {
      const res = await previewFileResponse(file, 'text/html; charset=utf-8');
      if (!res) throw new Error('Expected the file');
      expect(read).not.toHaveBeenCalled();
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('content-length')).toBe(String(content.length));
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await res.text()).toBe(content);
    } finally {
      read.mockRestore();
    }
  });

  it('serves only the file at the confirmed location', async () => {
    const base = realpathSync.native(testTempDir('pfr-moved-'));
    for (const dir of ['project', 'outside']) {
      mkdirSync(join(base, dir));
      writeFileSync(join(base, dir, 'a.html'), dir);
    }
    renameSync(join(base, 'project'), join(base, 'gone'));
    symlinkSync(join(base, 'outside'), join(base, 'project'), 'junction');
    expect(await previewFileResponse(join(base, 'project', 'a.html'), 'text/html')).toBeNull();
  });

  it('holds the opened file to the size limit too', async () => {
    const file = join(realpathSync.native(testTempDir('pfr-size-')), 'a.html');
    writeFileSync(file, '');
    truncateSync(file, MAX_PREVIEW_BYTES + 1);
    expect((await previewFileResponse(file, 'text/html'))?.status).toBe(413);
  });

  it('sends no more than the size it announced', async () => {
    const file = join(realpathSync.native(testTempDir('pfr-grow-')), 'a.html');
    for (const text of ['one', '']) {
      writeFileSync(file, text);
      const res = await previewFileResponse(file, 'text/html');
      appendFileSync(file, 'x'.repeat(200_000));
      expect(await res?.text()).toBe(text);
    }
  });

  it('asks again about a file that is replaced while it is opened, for a while', async () => {
    const file = join(realpathSync.native(testTempDir('pfr-save-')), 'a.html');
    writeFileSync(file, 'saved');
    const moved = `${file}.link`;
    symlinkSync(file, moved);
    const address = { token: 't', segments: ['a.html'] };
    const verdict = (path: string) => ({ ok: true as const, path, contentType: 'text/html' });
    const ask = vi.fn(async () => verdict(ask.mock.calls.length < 3 ? moved : file));
    expect(await (await servePreview(ask, address, 'text/html')).text()).toBe('saved');
    expect(ask).toHaveBeenCalledTimes(3);
    const never = vi.fn(async () => verdict(moved));
    expect((await servePreview(never, address, 'text/html')).status).toBe(500);
    expect(never).toHaveBeenCalledTimes(3);
  });

  it('rejects for an unreadable file so the handler can answer 500', async () => {
    await expect(
      previewFileResponse(join(realpathSync.native(tmpdir()), 'pfr-missing', 'nope'), 'text/plain'),
    ).rejects.toThrow();
  });
});
