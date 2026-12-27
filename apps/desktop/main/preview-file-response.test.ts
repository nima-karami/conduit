import * as fs from 'node:fs';
import {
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
import { previewFileResponse } from './preview-protocol';

describe('previewFileResponse', () => {
  it('streams the file with its type and length, without a whole-file readFile', async () => {
    const file = join(realpathSync.native(testTempDir('pfr-')), 'a.html');
    const content = 'x'.repeat(200_000);
    writeFileSync(file, content);
    const read = vi.spyOn(fs.promises, 'readFile');
    try {
      const res = await previewFileResponse(file, 'text/html; charset=utf-8');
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
    const res = await previewFileResponse(join(base, 'project', 'a.html'), 'text/html');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('outside');
  });

  it('holds the opened file to the size limit too', async () => {
    const file = join(realpathSync.native(testTempDir('pfr-size-')), 'a.html');
    writeFileSync(file, '');
    truncateSync(file, MAX_PREVIEW_BYTES + 1);
    expect((await previewFileResponse(file, 'text/html')).status).toBe(413);
  });

  it('rejects for an unreadable file so the handler can answer 500', async () => {
    await expect(
      previewFileResponse(join(tmpdir(), 'pfr-missing', 'nope'), 'text/plain'),
    ).rejects.toThrow();
  });
});
