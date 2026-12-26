import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempRoots } from '../../../test/helpers/temp-roots';
import { fsCopy as copy, type DndOpts, fsMove as move } from './fs-dnd';

const { root, cleanup } = tempRoots('fsdnd-');
afterEach(cleanup);

const J = (...p: string[]) => path.join(...p);
let bin = '';
/** Stands in for the system's trash: an item there can be put back. */
const trash = async (item: string) => {
  bin = root();
  fs.renameSync(item, J(bin, path.basename(item)));
};
const fsMove = (from: string, to: string, roots: string[], opts?: DndOpts) =>
  move(from, to, roots, { trash }, opts);
const fsCopy = (from: string, to: string, roots: string[], opts?: DndOpts) =>
  copy(from, to, roots, { trash }, opts);

describe('fsMove — guarded move against a real temp dir', () => {
  it('moves a file and removes the source', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'hello');
    const res = await fsMove(J(r, 'a.ts'), J(r, 'sub', 'a.ts'), [r]);
    expect(res.ok).toBe(true);
    expect(fs.existsSync(J(r, 'a.ts'))).toBe(false);
    expect(fs.readFileSync(J(r, 'sub', 'a.ts'), 'utf8')).toBe('hello');
  });

  it('moves a folder recursively', async () => {
    const r = root();
    fs.mkdirSync(J(r, 'src', 'utils'), { recursive: true });
    fs.writeFileSync(J(r, 'src', 'utils', 'helper.ts'), 'export {}');
    const res = await fsMove(J(r, 'src'), J(r, 'lib'), [r]);
    expect(res.ok).toBe(true);
    expect(fs.existsSync(J(r, 'src'))).toBe(false);
    expect(fs.readFileSync(J(r, 'lib', 'utils', 'helper.ts'), 'utf8')).toBe('export {}');
  });

  it('creates intermediate parent directories', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'file.ts'), 'x');
    const res = await fsMove(J(r, 'file.ts'), J(r, 'a', 'b', 'c', 'file.ts'), [r]);
    expect(res.ok).toBe(true);
    expect(fs.existsSync(J(r, 'a', 'b', 'c', 'file.ts'))).toBe(true);
  });

  it('refuses when source is outside the workspace root', async () => {
    const r = root();
    const outside = root();
    fs.writeFileSync(J(outside, 'evil.ts'), 'x');
    const res = await fsMove(J(outside, 'evil.ts'), J(r, 'evil.ts'), [r]);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/outside the workspace/i);
    // Source is untouched
    expect(fs.existsSync(J(outside, 'evil.ts'))).toBe(true);
  });

  it('refuses when destination is outside the workspace root', async () => {
    const r = root();
    const outside = root();
    fs.writeFileSync(J(r, 'a.ts'), 'x');
    const res = await fsMove(J(r, 'a.ts'), J(outside, 'escaped.ts'), [r]);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/outside the workspace/i);
    // Source still exists
    expect(fs.existsSync(J(r, 'a.ts'))).toBe(true);
  });

  it('refuses when destination already exists (no silent overwrite)', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'original');
    fs.writeFileSync(J(r, 'b.ts'), 'existing');
    const res = await fsMove(J(r, 'a.ts'), J(r, 'b.ts'), [r]);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/already exists/i);
    // Neither file changed
    expect(fs.readFileSync(J(r, 'a.ts'), 'utf8')).toBe('original');
    expect(fs.readFileSync(J(r, 'b.ts'), 'utf8')).toBe('existing');
  });

  it('refuses when no workspace roots are provided', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'x');
    const res = await fsMove(J(r, 'a.ts'), J(r, 'b.ts'), []);
    expect(res.ok).toBe(false);
  });

  it('refuses a ../ escape attempt', async () => {
    const r = root();
    const other = root();
    fs.writeFileSync(J(r, 'a.ts'), 'x');
    // Try to move to ../other (escape the root via ..)
    const res = await fsMove(J(r, 'a.ts'), J(r, '..', path.basename(other), 'escaped.ts'), [r]);
    expect(res.ok).toBe(false);
  });
});

describe('fsCopy — guarded copy against a real temp dir', () => {
  it('copies a file and keeps the source', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'hello');
    const res = await fsCopy(J(r, 'a.ts'), J(r, 'sub', 'a.ts'), [r]);
    expect(res.ok).toBe(true);
    // Source still exists
    expect(fs.readFileSync(J(r, 'a.ts'), 'utf8')).toBe('hello');
    // Destination created
    expect(fs.readFileSync(J(r, 'sub', 'a.ts'), 'utf8')).toBe('hello');
  });

  it('copies a folder recursively and keeps the source', async () => {
    const r = root();
    fs.mkdirSync(J(r, 'src', 'utils'), { recursive: true });
    fs.writeFileSync(J(r, 'src', 'index.ts'), 'src');
    fs.writeFileSync(J(r, 'src', 'utils', 'helper.ts'), 'helper');
    const res = await fsCopy(J(r, 'src'), J(r, 'backup'), [r]);
    expect(res.ok).toBe(true);
    // Source intact
    expect(fs.existsSync(J(r, 'src', 'utils', 'helper.ts'))).toBe(true);
    // Destination has full tree
    expect(fs.readFileSync(J(r, 'backup', 'index.ts'), 'utf8')).toBe('src');
    expect(fs.readFileSync(J(r, 'backup', 'utils', 'helper.ts'), 'utf8')).toBe('helper');
  });

  it('refuses when source is outside the workspace root', async () => {
    const r = root();
    const outside = root();
    fs.writeFileSync(J(outside, 'evil.ts'), 'x');
    const res = await fsCopy(J(outside, 'evil.ts'), J(r, 'evil.ts'), [r]);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/outside the workspace/i);
  });

  it('refuses when destination is outside the workspace root', async () => {
    const r = root();
    const outside = root();
    fs.writeFileSync(J(r, 'a.ts'), 'x');
    const res = await fsCopy(J(r, 'a.ts'), J(outside, 'escaped.ts'), [r]);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/outside the workspace/i);
    expect(fs.existsSync(J(outside, 'escaped.ts'))).toBe(false);
  });

  it('refuses when destination already exists (no silent overwrite)', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'new');
    fs.writeFileSync(J(r, 'b.ts'), 'keep');
    const res = await fsCopy(J(r, 'a.ts'), J(r, 'b.ts'), [r]);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/already exists/i);
    expect(fs.readFileSync(J(r, 'b.ts'), 'utf8')).toBe('keep');
  });

  it('refuses when no workspace roots are provided', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'x');
    const res = await fsCopy(J(r, 'a.ts'), J(r, 'b.ts'), []);
    expect(res.ok).toBe(false);
  });
});

describe('onConflict policy (move/copy)', () => {
  it('reports a discriminable EEXIST on the default error policy', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'src');
    fs.writeFileSync(J(r, 'sub-a.ts'), 'dst');
    fs.mkdirSync(J(r, 'sub'));
    fs.writeFileSync(J(r, 'sub', 'a.ts'), 'dst');
    const res = await fsMove(J(r, 'a.ts'), J(r, 'sub', 'a.ts'), [r]);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.code).toBe('EEXIST');
    expect(fs.existsSync(J(r, 'a.ts'))).toBe(true); // untouched
  });

  it('replace overwrites the destination', async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'new');
    fs.mkdirSync(J(r, 'sub'));
    fs.writeFileSync(J(r, 'sub', 'a.ts'), 'old');
    const res = await fsMove(J(r, 'a.ts'), J(r, 'sub', 'a.ts'), [r], { onConflict: 'replace' });
    expect(res.ok).toBe(true);
    expect(fs.readFileSync(J(r, 'sub', 'a.ts'), 'utf8')).toBe('new');
    expect(fs.existsSync(J(r, 'a.ts'))).toBe(false);
  });

  it("rename writes a non-colliding 'name (1)' destination and returns it", async () => {
    const r = root();
    fs.writeFileSync(J(r, 'a.ts'), 'new');
    fs.mkdirSync(J(r, 'sub'));
    fs.writeFileSync(J(r, 'sub', 'a.ts'), 'old');
    const res = await fsCopy(J(r, 'a.ts'), J(r, 'sub', 'a.ts'), [r], { onConflict: 'rename' });
    expect(res.ok).toBe(true);
    expect(res.ok && res.path).toContain('a (1).ts');
    expect(fs.readFileSync(J(r, 'sub', 'a (1).ts'), 'utf8')).toBe('new');
    expect(fs.readFileSync(J(r, 'sub', 'a.ts'), 'utf8')).toBe('old'); // original kept
  });

  it('refuses to replace a folder that contains the source', async () => {
    const r = root();
    fs.mkdirSync(J(r, 'outer', 'inner'), { recursive: true });
    fs.writeFileSync(J(r, 'outer', 'inner', 'x.ts'), 'x');
    // Try to "replace" outer with inner (inner is inside outer) — must refuse, no data loss.
    const res = await fsMove(J(r, 'outer', 'inner'), J(r, 'outer'), [r], { onConflict: 'replace' });
    expect(res.ok).toBe(false);
    expect(fs.existsSync(J(r, 'outer', 'inner', 'x.ts'))).toBe(true);
  });
});

describe('a workspace root', () => {
  const replace = { onConflict: 'replace' } as const;
  const setup = () => {
    const [a, b] = [root(), root()];
    fs.mkdirSync(J(a, 'inner'));
    fs.writeFileSync(J(a, 'keep.ts'), 'keep');
    fs.writeFileSync(J(b, 'f.ts'), 'f');
    return { a, b };
  };

  it('is never moved, by its own name or through a link to its parent', async () => {
    const { a, b } = setup();
    const alias = J(root(), 'alias');
    fs.symlinkSync(path.dirname(a), alias, 'junction');
    const aliased = J(alias, path.basename(a));
    for (const from of [a, `${a}${path.sep}`, aliased])
      expect(await fsMove(from, J(b, 'x'), [a, b, alias]), from).toMatchObject({ ok: false });
    expect(fs.readFileSync(J(a, 'keep.ts'), 'utf8')).toBe('keep');
  });

  it('is never replaced, nor is a folder that holds one', async () => {
    const { a, b } = setup();
    const roots = [a, b, J(a, 'inner', 'deep')];
    fs.mkdirSync(J(a, 'inner', 'deep'));
    for (const run of [fsMove, fsCopy])
      for (const to of [a, J(a, 'inner')])
        expect(await run(J(b, 'f.ts'), to, roots, replace)).toMatchObject({ ok: false });
    expect(fs.existsSync(J(a, 'inner', 'deep'))).toBe(true);
    expect(fs.readFileSync(J(b, 'f.ts'), 'utf8')).toBe('f');
    expect(await fsMove(J(a, 'inner'), J(b, 'inner'), roots)).toMatchObject({ ok: false });
  });

  it('can be copied', async () => {
    const { a, b } = setup();
    expect(await fsCopy(a, J(b, 'a'), [a, b])).toMatchObject({ ok: true });
  });
});

it('puts what it replaces in the trash, and replaces nothing when that fails', async () => {
  const r = root();
  fs.writeFileSync(J(r, 'new.ts'), 'new');
  fs.writeFileSync(J(r, 'old.ts'), 'old');
  const opts = { onConflict: 'replace' } as const;
  const full = async () => {
    throw new Error('No trash here');
  };
  for (const run of [move, copy])
    expect(await run(J(r, 'new.ts'), J(r, 'old.ts'), [r], { trash: full }, opts)).toEqual({
      ok: false,
      error: 'No trash here',
    });
  expect(fs.readFileSync(J(r, 'old.ts'), 'utf8')).toBe('old');
  expect(await fsMove(J(r, 'new.ts'), J(r, 'old.ts'), [r], opts)).toMatchObject({ ok: true });
  expect(fs.readFileSync(J(r, 'old.ts'), 'utf8')).toBe('new');
  expect(fs.readFileSync(J(bin, 'old.ts'), 'utf8')).toBe('old');
});

it('refuses to replace something inside the folder it moves', async () => {
  const r = root();
  fs.mkdirSync(J(r, 'outer', 'inner'), { recursive: true });
  for (const run of [fsMove, fsCopy])
    expect(
      await run(J(r, 'outer'), J(r, 'outer', 'inner'), [r], { onConflict: 'replace' }),
    ).toMatchObject({ ok: false });
  expect(fs.existsSync(J(r, 'outer', 'inner'))).toBe(true);
});

describe('a move or copy that fails', () => {
  const replace = { onConflict: 'replace' } as const;
  const setup = () => {
    const r = root();
    fs.writeFileSync(J(r, 'old.ts'), 'old');
    fs.mkdirSync(J(r, 'src'));
    fs.writeFileSync(J(r, 'src', 'a.ts'), 'a');
    return r;
  };
  const names = (dir: string) => fs.readdirSync(dir).sort();

  it('leaves the item it would replace, and no empty folder, when there is no source', async () => {
    const r = setup();
    const trashed = vi.fn(trash);
    for (const run of [move, copy]) {
      const to = (name: string) => run(J(r, 'gone'), J(r, name), [r], { trash: trashed }, replace);
      expect(await to('old.ts')).toMatchObject({ ok: false });
      expect(await to('new/deep/x.ts')).toMatchObject({ ok: false });
    }
    expect(trashed).not.toHaveBeenCalled();
    expect(names(r)).toEqual(['old.ts', 'src']);
  });

  it.skipIf(process.platform === 'win32')(
    'leaves everything as it was when the source stops half way',
    async () => {
      const r = setup();
      execFileSync('mkfifo', [J(r, 'src', 'pipe')]);
      expect(await fsCopy(J(r, 'src'), J(r, 'old.ts'), [r], replace)).toMatchObject({ ok: false });
      expect(await fsCopy(J(r, 'src'), J(r, 'new', 'copy'), [r])).toMatchObject({ ok: false });
      expect(names(r)).toEqual(['old.ts', 'src']);
      expect(fs.readFileSync(J(r, 'old.ts'), 'utf8')).toBe('old');
    },
  );

  it('puts a moved folder back when the target cannot go to the trash', async () => {
    const r = setup();
    const full = async () => {
      throw new Error('No trash here');
    };
    expect(await move(J(r, 'src'), J(r, 'old.ts'), [r], { trash: full }, replace)).toEqual({
      ok: false,
      error: 'No trash here',
    });
    expect(names(r)).toEqual(['old.ts', 'src']);
    expect(names(J(r, 'src'))).toEqual(['a.ts']);
  });

  it('says that the target is in the trash when only the last step failed', async () => {
    const r = setup();
    const takes = async (item: string) => {
      await trash(item);
      // Someone puts a folder there in the same moment.
      fs.mkdirSync(item);
      fs.writeFileSync(J(item, 'theirs'), '');
    };
    const result = await move(J(r, 'src'), J(r, 'old.ts'), [r], { trash: takes }, replace);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/is in the trash/) });
    expect(names(J(r, 'src'))).toEqual(['a.ts']);
    expect(names(J(r, 'old.ts'))).toEqual(['theirs']);
  });
});

it('counts a link that leads nowhere as taken', async () => {
  const r = root();
  fs.writeFileSync(J(r, 'a.ts'), 'a');
  fs.symlinkSync(J(r, 'nowhere'), J(r, 'link.ts'), 'junction');
  for (const run of [fsMove, fsCopy])
    expect(await run(J(r, 'a.ts'), J(r, 'link.ts'), [r])).toMatchObject({ code: 'EEXIST' });
  expect(await fsCopy(J(r, 'a.ts'), J(r, 'link.ts'), [r], { onConflict: 'rename' })).toEqual({
    ok: true,
    path: J(r, 'link (1).ts'),
  });
  expect(fs.readlinkSync(J(r, 'link.ts'))).toContain('nowhere');
});

it('looks again at what it moved before it gets its new name, and puts it back when refused', async () => {
  const r = root();
  fs.mkdirSync(J(r, 'src'));
  const seen: string[][] = [];
  const inspect = async (staged: string) => {
    seen.push(fs.readdirSync(staged));
    return 'Not this one';
  };
  fs.writeFileSync(J(r, 'src', 'late'), '');
  for (const run of [move, copy])
    expect(await run(J(r, 'src'), J(r, 'new', 'dst'), [r], { trash, inspect })).toEqual({
      ok: false,
      error: 'Not this one',
    });
  expect(seen).toEqual([['late'], ['late']]);
  expect(fs.readdirSync(r)).toEqual(['src']);
});

it('overwrites nothing that took the name while the item was on its way', async () => {
  const r = root();
  fs.writeFileSync(J(r, 'a.ts'), 'mine');
  const inspect = async () => {
    fs.writeFileSync(J(r, 'b.ts'), 'theirs');
    return null;
  };
  for (const run of [move, copy]) {
    expect(await run(J(r, 'a.ts'), J(r, 'b.ts'), [r], { trash, inspect })).toMatchObject({
      ok: false,
    });
    expect(fs.readFileSync(J(r, 'b.ts'), 'utf8')).toBe('theirs');
    fs.rmSync(J(r, 'b.ts'));
  }
  expect(fs.readdirSync(r)).toEqual(['a.ts']);
});
