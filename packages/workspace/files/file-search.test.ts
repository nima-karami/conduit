import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { waitingIn } from '../workbench/place-new';
import { indexToSearchHits, SEARCH_IGNORE, walkFiles, walkFilesAsync } from './file-search';
import type { IndexedFile } from './path-resolve';

const trees: string[] = [];
afterEach(() => {
  for (const root of trees.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tmpTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fsearch-'));
  trees.push(root);
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(root, 'README.md'), '#');
  fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'x');
  fs.writeFileSync(path.join(root, 'src', 'util.ts'), 'y');
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'bloat.js'), 'z');
  return root;
}

describe('walkFiles', () => {
  it('the async host walk stays responsive and preserves the search results', async () => {
    const root = tmpTree();
    try {
      for (let i = 0; i < 300; i++) fs.mkdirSync(path.join(root, `empty-${i}`));
      let responsive = false;
      const tick = setTimeout(() => {
        responsive = true;
      }, 0);
      const hits = await walkFilesAsync(root);
      clearTimeout(tick);
      expect(responsive).toBe(true);
      expect(hits).toEqual(walkFiles(root));
      expect(await walkFilesAsync(root, 2)).toEqual(walkFiles(root, 2));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('lists files recursively with forward-slash rel paths', () => {
    const root = tmpTree();
    const rels = walkFiles(root)
      .map((h) => h.rel)
      .sort();
    expect(rels).toContain('README.md');
    expect(rels).toContain('src/index.ts');
    expect(rels).toContain('src/util.ts');
  });

  it('skips ignored directories like node_modules', () => {
    const root = tmpTree();
    const rels = walkFiles(root).map((h) => h.rel);
    expect(rels.some((r) => r.includes('node_modules'))).toBe(false);
    expect(SEARCH_IGNORE.has('node_modules')).toBe(true);
  });

  it('leaves out what is on its way to a new name, with all it holds', async () => {
    const root = tmpTree();
    fs.writeFileSync(waitingIn(path.join(root, 'src')), 'x');
    const folder = waitingIn(root);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'a.ts'), 'x');
    const rels = (await walkFilesAsync(root)).map((h) => h.rel).sort();
    expect(rels).toEqual(['README.md', 'src/index.ts', 'src/util.ts']);
  });

  it('prune skips repo dirs during the loose walk', async () => {
    const root = tmpTree();
    fs.mkdirSync(path.join(root, 'repoA', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(root, 'repoA', 'deep', 'a.ts'), 'a');
    fs.writeFileSync(path.join(root, 'notes.md'), 'n');
    const pruned: string[] = [];
    const prune = (abs: string) => {
      const hit = path.basename(abs) === 'repoA';
      if (hit) pruned.push(abs);
      return hit;
    };
    const rels = (await walkFilesAsync(root, 100, prune)).map((h) => h.rel).sort();
    expect(rels).toEqual(['README.md', 'notes.md', 'src/index.ts', 'src/util.ts']);
    expect(pruned).toEqual([path.join(root, 'repoA')]);
    expect((await walkFilesAsync(root, 100)).map((h) => h.rel)).toContain('repoA/deep/a.ts');
  });

  it('respects the cap', () => {
    const root = tmpTree();
    expect(walkFiles(root, 2).length).toBe(2);
  });

  it('returns absolute paths that exist', () => {
    const root = tmpTree();
    for (const h of walkFiles(root)) expect(fs.existsSync(h.abs)).toBe(true);
  });
});

describe('indexToSearchHits', () => {
  it('keeps rel forward-slash and rebuilds abs with native separators', () => {
    const index: IndexedFile[] = [
      { rel: 'src/index.ts', abs: '/repo/src/index.ts' },
      { rel: 'README.md', abs: '/repo/README.md' },
    ];
    const hits = indexToSearchHits(index, path.join('/repo'));
    expect(hits.map((h) => h.rel)).toEqual(['src/index.ts', 'README.md']);
    expect(hits[0].abs).toBe(path.join('/repo', 'src', 'index.ts'));
    expect(hits[1].abs).toBe(path.join('/repo', 'README.md'));
  });

  it('matches walkFiles abs paths for the same tree (parity with the BFS walk)', () => {
    const root = tmpTree();
    const walked = walkFiles(root)
      .map((h) => h.abs)
      .sort();
    const index: IndexedFile[] = walkFiles(root).map((h) => ({
      rel: h.rel,
      abs: h.abs.replace(/\\/g, '/'),
    }));
    const adapted = indexToSearchHits(index, root)
      .map((h) => h.abs)
      .sort();
    expect(adapted).toEqual(walked);
  });
});

it('applies optional filtering before the cap and reports retained directories', async () => {
  const root = tmpTree();
  const directories: string[] = [];
  const hits = await walkFilesAsync(root, 1, undefined, {
    ignore: new Set(),
    filter: async (_dir, entries) =>
      entries.filter((entry) => entry.isDirectory() || entry.name === 'bloat.js'),
    onDirectory: (dir) => directories.push(path.relative(root, dir)),
  });
  expect(hits.map(({ rel }) => rel)).toEqual(['node_modules/pkg/bloat.js']);
  expect(directories).toContain(path.join('node_modules', 'pkg'));
});

it('stops before visiting more directories when its filter aborts', async () => {
  const root = tmpTree();
  const controller = new AbortController();
  const visited: string[] = [];
  await expect(
    walkFilesAsync(root, undefined, undefined, {
      signal: controller.signal,
      filter: async (dir, entries) => {
        visited.push(dir);
        controller.abort();
        return entries;
      },
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(visited).toEqual([root]);
});
