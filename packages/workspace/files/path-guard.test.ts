import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempRoots } from '../../../test/helpers/temp-roots';
import { isInsideAnyRoot, isInsideRoot, realPathLeaf, validateWrite } from './path-guard';

const { root, cleanup } = tempRoots('guard-');
afterEach(cleanup);

describe('isInsideRoot — containment primitive', () => {
  it('accepts a file directly inside the root', () => {
    expect(isInsideRoot('/work/a.ts', '/work')).toBe(true);
  });
  it('accepts a deeply nested file', () => {
    expect(isInsideRoot('/work/src/x/y/z.ts', '/work')).toBe(true);
  });
  it('rejects a path that escapes via ..', () => {
    expect(isInsideRoot('/work/../etc/passwd', '/work')).toBe(false);
  });
  it('rejects a sibling root with a shared prefix (no separator boundary)', () => {
    // The classic prefix bug: "/work-evil" must NOT match root "/work".
    expect(isInsideRoot('/work-evil/secret', '/work')).toBe(false);
  });
  it('rejects an absolute path entirely outside the root', () => {
    expect(isInsideRoot('/etc/hosts', '/work')).toBe(false);
  });
});

describe('isInsideAnyRoot — multi-root containment', () => {
  it('accepts when inside ANY one of several roots', () => {
    expect(isInsideAnyRoot('/b/file.ts', ['/a', '/b', '/c'])).toBe(true);
  });
  it('rejects when inside none of the roots', () => {
    expect(isInsideAnyRoot('/d/file.ts', ['/a', '/b', '/c'])).toBe(false);
  });
});

describe('validateWrite — the trust boundary', () => {
  it('ACCEPTS a normal file inside the workspace root', () => {
    const r = root();
    const target = path.join(r, 'src', 'index.ts');
    const res = validateWrite(target, [r]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.path).toBe(path.resolve(target));
  });

  it('REJECTS a ".." escape out of the root', () => {
    const r = root();
    const target = path.join(r, '..', 'outside.ts');
    const res = validateWrite(target, [r]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/outside the workspace/i);
  });

  it('REJECTS an absolute path outside every root', () => {
    const r = root();
    const outside = path.join(os.tmpdir(), 'definitely-outside.ts');
    const res = validateWrite(outside, [r]);
    expect(res.ok).toBe(false);
  });

  it('REJECTS a path in a sibling root not in the allow-list', () => {
    const a = root('guard-a-');
    const b = root('guard-b-');
    // b is a real, existing directory — just not one of the permitted roots.
    const res = validateWrite(path.join(b, 'x.ts'), [a]);
    expect(res.ok).toBe(false);
  });

  it('REJECTS when there are no open roots at all', () => {
    const res = validateWrite('/anything.ts', []);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/no open workspace/i);
  });

  it('REJECTS writing over a directory', () => {
    const r = root();
    const sub = path.join(r, 'adir');
    fs.mkdirSync(sub);
    const res = validateWrite(sub, [r]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/directory/i);
  });

  it('REJECTS a symlink whose real path escapes the root (symlink traversal)', () => {
    const r = root('guard-root-');
    const outsideDir = root('guard-out-');
    const outsideFile = path.join(outsideDir, 'secret.ts');
    fs.writeFileSync(outsideFile, 'secret');
    const link = path.join(r, 'link.ts');
    try {
      fs.symlinkSync(outsideFile, link);
    } catch {
      // Symlink creation can fail without privilege on Windows — skip gracefully.
      return;
    }
    // Lexically the link is inside r, but its REAL path is outside — must reject.
    expect(isInsideRoot(link, r)).toBe(true); // lexical check passes...
    const res = validateWrite(link, [r]);
    expect(res.ok).toBe(false); // ...real-path check catches it.
    if (!res.ok) expect(res.error).toMatch(/symlink/i);
  });

  it('REJECTS a file under a symlinked PARENT dir that points outside the root', () => {
    const r = root('guard-root2-');
    const outsideDir = root('guard-out2-');
    const linkedDir = path.join(r, 'linkdir');
    try {
      fs.symlinkSync(outsideDir, linkedDir, 'dir');
    } catch {
      return; // no symlink privilege — skip
    }
    const target = path.join(linkedDir, 'new.ts'); // not yet existing
    const res = validateWrite(target, [r]);
    expect(res.ok).toBe(false);
  });

  it('accepts a target when the workspace root and target resolve through the same path alias', () => {
    const r = root();
    const aliasRoot = path.join(r, 'alias');
    const canonicalRoot = path.join(r, 'canonical');
    const target = path.join(aliasRoot, 'new.ts');
    const canonicalTarget = path.join(canonicalRoot, 'new.ts');
    const realpath = fs.realpathSync.native;
    const resolve = vi.spyOn(fs.realpathSync, 'native').mockImplementation((value) => {
      const resolved = path.resolve(value.toString());
      if (resolved === path.resolve(aliasRoot)) return canonicalRoot;
      if (resolved === path.resolve(target)) return canonicalTarget;
      return realpath(value);
    });
    try {
      expect(validateWrite(target, [aliasRoot])).toEqual({ ok: true, path: canonicalTarget });
    } finally {
      resolve.mockRestore();
    }
  });
});

describe('realPathLeaf — resolves through symlinks even for missing files', () => {
  it('resolves a not-yet-existing file under a symlinked parent to the real target', () => {
    const r = root('guard-rp-');
    const realDir = root('guard-rp2-');
    const linkedDir = path.join(r, 'link');
    try {
      fs.symlinkSync(realDir, linkedDir, 'dir');
    } catch {
      return;
    }
    const resolved = realPathLeaf(path.join(linkedDir, 'created-later.ts'));
    expect(resolved).toBe(path.join(realDir, 'created-later.ts'));
  });
});
