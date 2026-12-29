import type { DirEntryDTO } from '@conduit/workspace/protocol';
import { folderText } from '@conduit/workspace/tree-text';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { visibleOrder } from '../files/file-tree';
import { createTreeStore } from './tree-store';

const dirs = (...names: string[]): DirEntryDTO[] => names.map((name) => ({ name, kind: 'dir' }));
const files = (...names: string[]): DirEntryDTO[] => names.map((name) => ({ name, kind: 'file' }));
const wide = (n: number) => files(...Array.from({ length: n }, (_, i) => `file-${i}.ts`));

afterEach(() => vi.useRealTimers());

describe('one tree', () => {
  function open() {
    const trees = createTreeStore();
    const release = trees.hold('/p');
    trees.set('/p', '/p', [...dirs('src', 'lib'), ...files('a.ts')]);
    trees.set('/p', '/p/src', [...dirs('deep'), ...files('b.ts')]);
    return { trees, release };
  }

  it('shows an open folder, and knows a closed one', () => {
    const { trees } = open();
    expect(visibleOrder(trees.nodes('/p'))).toEqual(['/p/src', '/p/lib', '/p/a.ts']);
    expect(trees.entries('/p', '/p/src')).toHaveLength(2);
    expect(trees.entries('/p', '/p/lib')).toBeUndefined();
    trees.expand('/p', '/p/src');
    expect(visibleOrder(trees.nodes('/p'))).toContain('/p/src/b.ts');
    trees.collapse('/p', '/p/src');
    expect(visibleOrder(trees.nodes('/p'))).toHaveLength(3);
  });

  it('drops a list of a folder that was asked for before what is known of it', () => {
    const { trees } = open();
    const single = trees.now();
    const walk = trees.now();
    trees.fill('/p', [['src', folderText(files('new.ts'))]], walk);
    trees.set('/p', '/p/src', files('old.ts'), single);
    expect(trees.entries('/p', '/p/src')).toMatchObject([{ name: 'new.ts' }]);
    trees.set('/p', '/p/src', files('newest.ts'), trees.now());
    expect(trees.entries('/p', '/p/src')).toMatchObject([{ name: 'newest.ts' }]);
  });

  it('keeps what is open below a folder that closes, until all of it closes', () => {
    const { trees } = open();
    trees.set('/p', '/p/src/deep', files('c.ts'));
    trees.expand('/p', '/p/src');
    trees.expand('/p', '/p/src/deep');
    trees.collapse('/p', '/p/src');
    trees.expand('/p', '/p/src');
    expect(visibleOrder(trees.nodes('/p'))).toContain('/p/src/deep/c.ts');
    trees.collapseAll('/p');
    trees.expand('/p', '/p/src');
    expect(visibleOrder(trees.nodes('/p'))).not.toContain('/p/src/deep/c.ts');
  });

  it('a fresh list keeps what is open, and forgets what went or became a file', () => {
    const { trees } = open();
    trees.set('/p', '/p/src/deep', files('c.ts'));
    trees.expand('/p', '/p/src');
    trees.expand('/p', '/p/src/deep');
    trees.set('/p', '/p', [...dirs('src'), ...files('a.ts', 'new.ts')]);
    expect(visibleOrder(trees.nodes('/p'))).toEqual([
      '/p/src',
      '/p/src/deep',
      '/p/src/deep/c.ts',
      '/p/src/b.ts',
      '/p/a.ts',
      '/p/new.ts',
    ]);
    trees.set('/p', '/p', files('src'));
    expect(trees.entries('/p', '/p/src/deep')).toBeUndefined();
    trees.set('/p', '/p', dirs('src'));
    expect(trees.nodes('/p')[0].expanded).toBe(false);
  });

  it('a folder that could not be read is unknown, not empty', () => {
    const { trees } = open();
    trees.set('/p', '/p/src', null);
    expect(trees.entries('/p', '/p/src')).toBeUndefined();
    trees.set('/p', '/p/lib', []);
    expect(trees.entries('/p', '/p/lib')).toEqual([]);
  });

  it('takes no list for a folder that its parent does not have, or that is another project', () => {
    const { trees } = open();
    const bytes = trees.bytes();
    trees.set('/p', '/p/gone', files('x'));
    trees.set('/p', '/pq', files('x'));
    trees.set('/other', '/other', files('x'));
    expect(trees.bytes()).toBe(bytes);
  });

  it('tells its view only of what the view shows', () => {
    const { trees } = open();
    const told = vi.fn();
    trees.subscribe('/p', told);
    trees.set('/p', '/p/lib', files('x.ts'));
    trees.set('/p', '/p', [...dirs('src', 'lib'), ...files('a.ts')]);
    expect(told).not.toHaveBeenCalled();
    const before = trees.nodes('/p');
    expect(trees.nodes('/p')).toBe(before);
    trees.expand('/p', '/p/lib');
    trees.set('/p', '/p/lib', files('x.ts', 'y.ts'));
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('gives back exactly the bytes it took', () => {
    const { trees } = open();
    trees.set('/p', '/p/src/deep', wide(50));
    trees.set('/p', '/p/src/deep', wide(20));
    trees.set('/p', '/p/lib', null);
    trees.set('/p', '/p', []);
    trees.set('/p', '/p', null);
    expect(trees.bytes()).toBe(0);
  });
});

describe('the budget', () => {
  function fill(trees: ReturnType<typeof createTreeStore>, root: string, n = 100) {
    const release = trees.hold(root);
    trees.set(root, root, wide(n));
    return release;
  }
  const size = (() => {
    const trees = createTreeStore();
    fill(trees, '/a');
    return trees.bytes();
  })();

  it('lets the tree go that was looked at longest ago', () => {
    const trees = createTreeStore(size * 2.5);
    for (const root of ['/a', '/b']) fill(trees, root)();
    trees.hold('/a')();
    fill(trees, '/c')();
    expect(trees.roots().sort()).toEqual(['/a', '/c']);
    expect(trees.bytes()).toBeLessThanOrEqual(size * 2.5);
  });

  it('never takes a tree off the screen, and then keeps nothing else', () => {
    const trees = createTreeStore(size * 1.5);
    fill(trees, '/old')();
    fill(trees, '/a');
    expect(trees.hasRoom()).toBe(true);
    const close = fill(trees, '/b');
    expect(trees.hasRoom()).toBe(false);
    expect(trees.roots()).toEqual(['/a', '/b']);
    close();
    expect(trees.roots()).toEqual(['/a']);
  });

  it('is held until the last view lets go', () => {
    const trees = createTreeStore(size / 2);
    const first = fill(trees, '/a');
    const second = trees.hold('/a');
    first();
    first();
    expect(trees.nodes('/a')).toHaveLength(100);
    second();
    expect(trees.roots()).toEqual([]);
  });

  it('forgets a tree an hour after it left the screen', () => {
    vi.useFakeTimers();
    const trees = createTreeStore();
    const release = fill(trees, '/a');
    vi.advanceTimersByTime(2 * 60 * 60_000);
    release();
    vi.advanceTimersByTime(59 * 60_000);
    expect(trees.nodes('/a')).toHaveLength(100);
    vi.advanceTimersByTime(2 * 60_000);
    expect(trees.roots()).toEqual([]);
    expect(trees.bytes()).toBe(0);
  });

  it('drops a tree no listed session has, whichever comes first', () => {
    const trees = createTreeStore();
    fill(trees, '/a')();
    fill(trees, '/b')();
    const shown = fill(trees, '/c');
    trees.list(['/b']);
    expect(trees.roots().sort()).toEqual(['/b', '/c']);
    shown();
    expect(trees.roots()).toEqual(['/b']);
  });

  it('erases what is on screen as well when access goes', () => {
    const trees = createTreeStore();
    fill(trees, '/a')();
    const shown = fill(trees, '/b');
    fill(trees, '/c')();
    const told = vi.fn();
    trees.subscribe('/b', told);
    trees.erase((root) => root !== '/c');
    expect(trees.nodes('/b')).toEqual([]);
    expect(told).toHaveBeenCalled();
    shown();
    expect(trees.roots()).toEqual(['/c']);
  });
});
