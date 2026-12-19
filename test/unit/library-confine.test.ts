import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { openConfined, resolveInSource } from '../../src/library/confine';

test('refuses an outside symlink and a swap after path resolution', () => {
  // The store saves a source as its realpath, see docs/specs/archive/2026-12-11-library.md §3.
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'library-confine-')));
  try {
    const root = path.join(temp, 'root');
    fs.mkdirSync(root);
    const outside = path.join(temp, 'outside');
    fs.writeFileSync(outside, 'private');
    fs.symlinkSync(outside, path.join(root, 'link'));
    expect(resolveInSource(root, 'link')).toEqual({ ok: false, reason: 'symlink_out' });
    const file = path.join(root, 'doc');
    fs.writeFileSync(file, 'public');
    const checked = resolveInSource(root, 'doc');
    expect(checked.ok).toBe(true);
    if (!checked.ok) throw new Error('Fixture did not resolve');
    fs.unlinkSync(file);
    fs.symlinkSync(outside, file);
    expect(openConfined(checked)).toEqual({ ok: false, reason: 'symlink_out' });
    const linkedRoot = path.join(temp, 'linked-root');
    fs.symlinkSync(root, linkedRoot);
    expect(resolveInSource(linkedRoot, '')).toEqual({ ok: false, reason: 'symlink_out' });
    fs.unlinkSync(file);
    fs.writeFileSync(file, 'public');
    const opened = openConfined(checked);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error('Fixture did not open');
    try {
      expect(fs.readFileSync(opened.fd, 'utf8')).toBe('public');
    } finally {
      fs.closeSync(opened.fd);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
