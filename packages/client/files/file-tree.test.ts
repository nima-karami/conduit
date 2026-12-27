import { describe, expect, it } from 'vitest';
import { folderKey } from '../../workspace/files/folder-key';
import type { ChangeDTO, RepoChanges } from '../../workspace/protocol';
import {
  ancestorDirChain,
  buildChangeMap,
  buildRowChangeMap,
  expandLoaded,
  findFileByKey,
  findNode,
  isSearchActive,
  joinPath,
  nearestSurvivor,
  pathsToRefresh,
  resolveCreateTarget,
  type TreeNode,
} from './file-tree';

describe('ancestorDirChain', () => {
  it('returns the root for a direct child file', () => {
    expect(ancestorDirChain('/root/a.ts', '/root')).toEqual(['/root']);
  });

  it('lists root + each intermediate dir down to the file parent', () => {
    expect(ancestorDirChain('/root/src/lib/x.ts', '/root')).toEqual([
      '/root',
      '/root/src',
      '/root/src/lib',
    ]);
  });

  it('tolerates a trailing separator on the root and mixed slashes', () => {
    expect(ancestorDirChain('C:\\proj\\src\\x.ts', 'C:\\proj\\')).toEqual([
      'C:\\proj\\',
      'C:\\proj/src',
    ]);
  });

  it('returns [] when the file is not under the root', () => {
    expect(ancestorDirChain('/other/a.ts', '/root')).toEqual([]);
    expect(ancestorDirChain('/root', '/root')).toEqual([]);
  });

  // canonicalPath upper-cases the drive letter of every opened doc, while a session root keeps
  // the spelling it was opened with — so a tree open under `g:/r` never revealed (T2.1).
  it('matches a drive letter spelled in a different case, in the root spelling', () => {
    expect(ancestorDirChain('G:\\r\\src\\a.ts', 'g:/r')).toEqual(['g:/r', 'g:/r/src']);
    expect(ancestorDirChain('g:/r/src/a.ts', 'G:\\r')).toEqual(['G:\\r', 'G:\\r/src']);
  });

  it('does not treat a sibling sharing the root as a prefix as under it', () => {
    expect(ancestorDirChain('/r2/a.ts', '/r')).toEqual([]);
    expect(ancestorDirChain('G:\\r2\\a.ts', 'g:/r')).toEqual([]);
  });

  it('keeps POSIX paths case-sensitive', () => {
    expect(ancestorDirChain('/Root/a.ts', '/root')).toEqual([]);
  });
});

describe('findNode', () => {
  const tree: TreeNode[] = [
    {
      name: 'src',
      path: '/root/src',
      kind: 'dir',
      expanded: true,
      children: [{ name: 'x.ts', path: '/root/src/x.ts', kind: 'file', expanded: false }],
    },
    { name: 'a.ts', path: '/root/a.ts', kind: 'file', expanded: false },
  ];

  it('finds a top-level node', () => {
    expect(findNode(tree, '/root/a.ts')?.name).toBe('a.ts');
  });

  it('finds a nested node', () => {
    expect(findNode(tree, '/root/src/x.ts')?.name).toBe('x.ts');
  });

  it('returns undefined when absent', () => {
    expect(findNode(tree, '/root/nope.ts')).toBeUndefined();
  });
});

describe('findFileByKey', () => {
  const file = (path: string): TreeNode => ({ name: 'a.ts', path, kind: 'file', expanded: false });
  const winTree = (): TreeNode[] => [
    {
      name: 'src',
      path: 'G:\\r/src',
      kind: 'dir',
      expanded: true,
      children: [file('G:\\r/src/a.ts')],
    },
    file('G:\\r/a.ts'),
  ];

  it('finds a nested file by key across drive-case and separator spellings', () => {
    const hit = findFileByKey(winTree(), folderKey('g:/r/src/a.ts'));
    expect(hit?.path).toBe('G:\\r/src/a.ts');
    expect(findFileByKey(winTree(), folderKey('G:\\r\\a.ts'))?.path).toBe('G:\\r/a.ts');
  });

  it('returns undefined for a dir key', () => {
    expect(findFileByKey(winTree(), folderKey('G:\\r\\src'))).toBeUndefined();
  });

  it('does not descend into unloaded children', () => {
    const tree: TreeNode[] = [{ name: 'src', path: '/r/src', kind: 'dir', expanded: false }];
    expect(findFileByKey(tree, '/r/src/a.ts')).toBeUndefined();
  });

  it('POSIX is case-sensitive', () => {
    const tree = [file('/r/a.ts')];
    expect(findFileByKey(tree, '/r/a.ts')?.path).toBe('/r/a.ts');
    expect(findFileByKey(tree, '/R/a.ts')).toBeUndefined();
  });
});

describe('joinPath', () => {
  it('joins with a forward slash and trims trailing separators', () => {
    expect(joinPath('/a/b', 'c.ts')).toBe('/a/b/c.ts');
    expect(joinPath('/a/b/', 'c.ts')).toBe('/a/b/c.ts');
    expect(joinPath('C:\\a\\b\\', 'c.ts')).toBe('C:\\a\\b/c.ts');
  });
});

describe('pathsToRefresh', () => {
  it('returns just the root when nothing is expanded', () => {
    const roots: TreeNode[] = [{ name: 'src', path: '/root/src', kind: 'dir', expanded: false }];
    expect(pathsToRefresh(roots, '/root')).toEqual(['/root']);
  });

  it('includes the root plus every expanded, loaded directory (depth-first)', () => {
    const roots: TreeNode[] = [
      {
        name: 'src',
        path: '/root/src',
        kind: 'dir',
        expanded: true,
        children: [
          {
            name: 'inner',
            path: '/root/src/inner',
            kind: 'dir',
            expanded: true,
            children: [],
          },
        ],
      },
      { name: 'lib', path: '/root/lib', kind: 'dir', expanded: false },
    ];
    expect(pathsToRefresh(roots, '/root')).toEqual(['/root', '/root/src', '/root/src/inner']);
  });

  it('skips an expanded directory that has not been loaded yet (no children)', () => {
    const roots: TreeNode[] = [{ name: 'src', path: '/root/src', kind: 'dir', expanded: true }];
    expect(pathsToRefresh(roots, '/root')).toEqual(['/root']);
  });
});

describe('isSearchActive', () => {
  it('returns false for empty string', () => {
    expect(isSearchActive('')).toBe(false);
  });
  it('returns false for whitespace-only string', () => {
    expect(isSearchActive('   ')).toBe(false);
  });
  it('returns true for non-empty non-whitespace string', () => {
    expect(isSearchActive('foo')).toBe(true);
    expect(isSearchActive('  bar  ')).toBe(true);
  });
});

describe('expandLoaded', () => {
  it('expands only directories that already have children (loaded)', () => {
    const roots: TreeNode[] = [
      { name: 'loaded', path: '/root/loaded', kind: 'dir', expanded: false, children: [] },
      { name: 'unloaded', path: '/root/unloaded', kind: 'dir', expanded: false },
    ];
    const result = expandLoaded(roots);
    expect(result[0].expanded).toBe(true);
    expect(result[1].expanded).toBe(false);
  });

  it('expands recursively into loaded children', () => {
    const roots: TreeNode[] = [
      {
        name: 'outer',
        path: '/root/outer',
        kind: 'dir',
        expanded: false,
        children: [
          {
            name: 'inner',
            path: '/root/outer/inner',
            kind: 'dir',
            expanded: false,
            children: [],
          },
        ],
      },
    ];
    const result = expandLoaded(roots);
    expect(result[0].expanded).toBe(true);
    expect(result[0].children?.[0].expanded).toBe(true);
  });

  it('does not mutate original nodes', () => {
    const roots: TreeNode[] = [
      { name: 'src', path: '/root/src', kind: 'dir', expanded: false, children: [] },
    ];
    const result = expandLoaded(roots);
    expect(roots[0].expanded).toBe(false);
    expect(result[0].expanded).toBe(true);
  });
});

describe('resolveCreateTarget', () => {
  it('targets an active directory itself', () => {
    expect(resolveCreateTarget({ path: '/root/src', kind: 'dir' }, '/root')).toBe('/root/src');
  });
  it("targets an active file's parent directory (D1)", () => {
    expect(resolveCreateTarget({ path: '/root/src/a.ts', kind: 'file' }, '/root')).toBe(
      '/root/src',
    );
  });
  it('falls back to projectPath when nothing is active', () => {
    expect(resolveCreateTarget(null, '/root')).toBe('/root');
  });
});

const change = (path: string, kind: ChangeDTO['kind'], staged = false): ChangeDTO => ({
  path,
  kind,
  staged,
  added: 0,
  removed: 0,
});

describe('buildChangeMap', () => {
  it('returns an empty map for no changes', () => {
    expect(buildChangeMap([])).toEqual(new Map());
  });

  it('maps each changed file to its kind', () => {
    const m = buildChangeMap([
      change('a.ts', 'M'),
      change('b.ts', 'A'),
      change('c.ts', 'D'),
      change('d.ts', 'U'),
    ]);
    expect(m.get('a.ts')).toBe('M');
    expect(m.get('b.ts')).toBe('A');
    expect(m.get('c.ts')).toBe('D');
    expect(m.get('d.ts')).toBe('U');
  });

  it('rolls up to ancestor folders', () => {
    const m = buildChangeMap([change('src/components/Button.tsx', 'M')]);
    expect(m.get('src/components/Button.tsx')).toBe('M');
    expect(m.get('src/components')).toBe('M');
    expect(m.get('src')).toBe('M');
  });

  it('does not add a dot for unchanged entries', () => {
    const m = buildChangeMap([change('changed.ts', 'A')]);
    expect(m.has('other.ts')).toBe(false);
    expect(m.has('some/folder')).toBe(false);
  });

  it('MM precedence: unstaged kind wins over staged for the same path', () => {
    // Porcelain MM: one staged entry (A) and one unstaged entry (M) for the same path.
    const m = buildChangeMap([change('file.ts', 'A', true), change('file.ts', 'M', false)]);
    expect(m.get('file.ts')).toBe('M');
  });

  it('MM precedence: first entry kept when both are staged (degenerate case)', () => {
    const m = buildChangeMap([change('file.ts', 'A', true), change('file.ts', 'M', true)]);
    expect(m.get('file.ts')).toBe('A');
  });

  it('folder kind follows highest-priority descendant (D > M > A > U)', () => {
    const m = buildChangeMap([change('pkg/a.ts', 'A'), change('pkg/b.ts', 'D')]);
    // D has higher priority than A, so the folder rolls up to D.
    expect(m.get('pkg')).toBe('D');
  });

  it('a rename ranks below a modification and above an add', () => {
    const m = buildChangeMap([
      change('a/new.ts', 'R'),
      change('a/x.ts', 'A'),
      change('b/new.ts', 'R'),
      change('b/y.ts', 'M'),
    ]);
    expect([m.get('a'), m.get('b')]).toEqual(['R', 'M']);
  });

  it('a folder with only added descendants gets A', () => {
    const m = buildChangeMap([change('lib/util.ts', 'A'), change('lib/types.ts', 'A')]);
    expect(m.get('lib')).toBe('A');
  });

  it('normalizes backslash paths to forward slashes', () => {
    const m = buildChangeMap([change('src\\utils\\helper.ts', 'M')]);
    expect(m.get('src/utils/helper.ts')).toBe('M');
    expect(m.get('src/utils')).toBe('M');
    expect(m.get('src')).toBe('M');
  });
});

describe('nearestSurvivor', () => {
  it('prefers the next row after the vanished one', () => {
    expect(nearestSurvivor(['a', 'b', 'c'], 'b', new Set(['a', 'c']))).toBe('c');
  });

  it('skips rows that vanished with it', () => {
    expect(nearestSurvivor(['a', 'b', 'c', 'd'], 'b', new Set(['a', 'd']))).toBe('d');
  });

  it('falls back to the closest preceding row', () => {
    expect(nearestSurvivor(['a', 'b', 'c'], 'c', new Set(['a']))).toBe('a');
  });

  it('returns null when nothing survives', () => {
    expect(nearestSurvivor(['a', 'b'], 'a', new Set())).toBeNull();
  });

  it('returns null when the row was never in the order', () => {
    expect(nearestSurvivor(['a', 'b'], 'z', new Set(['a']))).toBeNull();
  });
});

describe('buildRowChangeMap', () => {
  const ch = (path: string, kind: ChangeDTO['kind'] = 'M'): ChangeDTO =>
    ({ path, kind, staged: false }) as ChangeDTO;
  const repo = (root: string, changes: ChangeDTO[]): RepoChanges => ({
    root,
    name: root.split('/').pop() ?? root,
    tag: 'home',
    changes,
    lines: true,
    refreshedAt: 1,
  });

  it('repoChanges keyed by folded absolute path, ancestors up to repo root', () => {
    const m = buildRowChangeMap({
      repoChanges: [repo('/w/rmb', [ch('src/deep/index.ts'), ch('a.txt', 'A')])],
    });
    expect(m.get('/w/rmb/src/deep/index.ts')).toBe('M');
    expect(m.get('/w/rmb/src/deep')).toBe('M');
    expect(m.get('/w/rmb/src')).toBe('M');
    expect(m.get('/w/rmb/a.txt')).toBe('A');
    expect(m.has('/w/rmb')).toBe(false);
    expect(m.has('/w')).toBe(false);
  });

  it('attached src/index.ts gets no dot from a home-repo change at src/index.ts', () => {
    const m = buildRowChangeMap({
      repoChanges: [repo('/w/rmb', [ch('src/index.ts')])],
    });
    expect(m.has('/w/ci-image/src/index.ts')).toBe(false);
    expect(m.has('/w/ci-image/src')).toBe(false);
    expect(m.get('/w/rmb/src/index.ts')).toBe('M');
  });

  it('repoChanges undefined → empty', () => {
    expect(buildRowChangeMap({ repoChanges: undefined }).size).toBe(0);
  });

  it('C:\\R vs c:/r key equality', () => {
    const m = buildRowChangeMap({ repoChanges: [repo('C:\\R', [ch('Src\\X.ts')])] });
    expect(m.get('c:/r/src/x.ts')).toBe('M');
    expect(m.get('c:/r/src')).toBe('M');
  });
});
