import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uniqueDestPath } from './conflict';
import { fsImport } from './fs-import';

describe('uniqueDestPath', () => {
  it('returns the plain path when nothing collides', () => {
    expect(uniqueDestPath('/d', 'a.txt', () => false)).toBe(join('/d', 'a.txt'));
  });

  it('suffixes "(n)" before the extension on collision', () => {
    const taken = new Set([join('/d', 'a.txt'), join('/d', 'a (1).txt')]);
    expect(uniqueDestPath('/d', 'a.txt', (p) => taken.has(p))).toBe(join('/d', 'a (2).txt'));
  });

  it('treats a leading-dot dotfile as having no extension', () => {
    const taken = new Set([join('/d', '.env')]);
    expect(uniqueDestPath('/d', '.env', (p) => taken.has(p))).toBe(join('/d', '.env (1)'));
  });

  it('suffixes a folder name (no extension)', () => {
    const taken = new Set([join('/d', 'sub')]);
    expect(uniqueDestPath('/d', 'sub', (p) => taken.has(p))).toBe(join('/d', 'sub (1)'));
  });
});

describe('fsImport', () => {
  let root: string;
  let outside: string;
  let bin: string;
  const io = { trash: async (item: string) => renameSync(item, join(bin, 'trashed')) };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'conduit-imp-root-'));
    outside = mkdtempSync(join(tmpdir(), 'conduit-imp-src-'));
    bin = mkdtempSync(join(tmpdir(), 'conduit-imp-bin-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  });

  it('keeps the old name intact if access ends while the new item is staged', async () => {
    const src = join(outside, 'a');
    writeFileSync(src, 'new');
    writeFileSync(join(root, 'a'), 'old');
    let staged = false;
    const roots = () => {
      staged ||= readdirSync(root).length > 1;
      return staged ? [] : [root];
    };
    expect(await fsImport([src], root, roots, io, { onConflict: 'replace' })).toMatchObject({
      ok: false,
    });
    expect(staged).toBe(true);
    expect(readdirSync(root)).toEqual(['a']);
    expect(readFileSync(join(root, 'a'), 'utf8')).toBe('old');
    expect(readFileSync(src, 'utf8')).toBe('new');
  });

  it('copies an external file into a target dir inside a root', async () => {
    const src = join(outside, 'note.txt');
    writeFileSync(src, 'hello');
    const res = await fsImport([src], root, () => [root], io);
    expect(res.ok).toBe(true);
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('hello');
    // The original is left untouched (copy, never move).
    expect(readFileSync(src, 'utf8')).toBe('hello');
  });

  it('de-dupes the name instead of clobbering an existing file', async () => {
    writeFileSync(join(root, 'note.txt'), 'original');
    const src = join(outside, 'note.txt');
    writeFileSync(src, 'incoming');
    const res = await fsImport([src], root, () => [root], io);
    expect(res.ok).toBe(true);
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('original');
    expect(readFileSync(join(root, 'note (1).txt'), 'utf8')).toBe('incoming');
  });

  it('copies a folder recursively', async () => {
    const dir = join(outside, 'pkg');
    writeFileSync(join(mkdtempSync(join(outside, 'x-')), 'ignore'), '');
    mkdirSync(dir);
    writeFileSync(join(dir, 'a.ts'), 'A');
    const res = await fsImport([dir], root, () => [root], io);
    expect(res.ok).toBe(true);
    expect(readdirSync(join(root, 'pkg'))).toContain('a.ts');
  });

  it('refuses to import outside any workspace root', async () => {
    const src = join(outside, 'note.txt');
    writeFileSync(src, 'x');
    const res = await fsImport([src], outside, () => [root], io); // target outside the root
    expect(res.ok).toBe(false);
  });

  it('errors when there is no open workspace', async () => {
    const res = await fsImport([join(outside, 'a')], root, () => [], io);
    expect(res.ok).toBe(false);
  });

  const put = (file: string, text: string) => {
    writeFileSync(file, text);
    return file;
  };
  const text = (...parts: string[]) => readFileSync(join(...parts), 'utf8');

  it('puts what it replaces in the trash', async () => {
    put(join(root, 'a'), 'old');
    const src = put(join(outside, 'a'), 'new');
    const done = await fsImport([src], root, () => [root], io, { onConflict: 'replace' });
    expect(done).toEqual({ ok: true, paths: [join(root, 'a')] });
    expect([text(root, 'a'), text(bin, 'trashed'), text(src)]).toEqual(['new', 'old', 'new']);
  });

  it('leaves the item there alone when the new one cannot be read or the trash refuses', async () => {
    put(join(root, 'a'), 'old');
    const replace = { onConflict: 'replace' } as const;
    expect(await fsImport([join(outside, 'a')], root, () => [root], io, replace)).toMatchObject({
      ok: false,
    });
    const src = put(join(outside, 'a'), 'new');
    const full = { trash: () => Promise.reject(new Error('no trash')) };
    expect(await fsImport([src], root, () => [root], full, replace)).toEqual({
      ok: false,
      error: 'no trash',
    });
    expect(readdirSync(root)).toEqual(['a']);
    expect(text(root, 'a')).toBe('old');
  });

  it('never replaces an item with itself, a folder that holds it, or a project', async () => {
    mkdirSync(join(root, 'dir', 'dir'), { recursive: true });
    const src = put(join(root, 'a'), 'mine');
    const replace = { onConflict: 'replace' } as const;
    expect((await fsImport([src], root, () => [root], io, replace)).ok).toBe(false);
    const inner = join(root, 'dir', 'dir');
    expect((await fsImport([inner], root, () => [root], io, replace)).ok).toBe(false);
    mkdirSync(join(outside, 'dir'));
    const roots = [root, join(root, 'dir')];
    expect((await fsImport([join(outside, 'dir')], root, () => roots, io, replace)).ok).toBe(false);
    expect(readdirSync(root).sort()).toEqual(['a', 'dir']);
    expect(text(src)).toBe('mine');
    expect(readdirSync(bin)).toEqual([]);
  });

  it('puts no folder inside itself, and makes none for it', async () => {
    const dir = join(root, 'dir');
    mkdirSync(dir);
    const done = await fsImport([dir], join(dir, 'new'), () => [root], io);
    expect(done).toEqual({ ok: false, error: 'Cannot put a folder inside itself.' });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('says that a name is taken, and changes nothing', async () => {
    put(join(root, 'a'), 'old');
    const src = put(join(outside, 'a'), 'new');
    const done = await fsImport([src], root, () => [root], io, { onConflict: 'error' });
    expect(done).toMatchObject({ ok: false, code: 'EEXIST' });
    expect(text(root, 'a')).toBe('old');
  });

  it('gives each its own name when many arrive at once', async () => {
    const all = Array.from({ length: 8 }, (_, n) => {
      mkdirSync(join(outside, `${n}`));
      return put(join(outside, `${n}`, 'a'), `${n}`);
    });
    const done = await Promise.all(all.map((src) => fsImport([src], root, () => [root], io)));
    expect(done.every((d) => d.ok)).toBe(true);
    const found = readdirSync(root).map((name) => text(root, name));
    expect(found.sort()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7']);
  });

  it.skipIf(process.platform === 'win32')(
    'copies what a dropped link leads to, and keeps the links inside a folder',
    async () => {
      mkdirSync(join(outside, 'pkg'));
      put(join(outside, 'pkg', 'real'), 'text');
      symlinkSync('real', join(outside, 'pkg', 'link'));
      mkdirSync(join(outside, 'other'));
      put(join(outside, 'other', 'real'), 'text');
      symlinkSync(join('other', 'real'), join(outside, 'top'));
      const sources = [join(outside, 'top'), join(outside, 'pkg')];
      expect((await fsImport(sources, root, () => [root], io)).ok).toBe(true);
      expect([text(root, 'top'), text(root, 'pkg', 'link')]).toEqual(['text', 'text']);
    },
  );
});
