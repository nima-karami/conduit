import { LIBRARY_FILE_BYTES as mib } from '@conduit/protocol/network/library';
import { expect, it } from 'vitest';
import { apply } from './changes';
import type { Tree } from './git';

const put = (path: string, text = 'x') => ({
  kind: 'put' as const,
  path,
  previous: null,
  content: { text },
});
it.each(['git~1/file', '.g\u200bit/x', 'con.txt', 'folder./x', 'Lpt1', 'aux ', 'x:alternate'])(
  'rejects %s',
  (p) => {
    expect(() => apply(new Map(), [put('safe')])).not.toThrow();
    expect(() => apply(new Map(), [put(p)])).toThrow();
  },
);
it.each([
  ['A/b', 'a/c'],
  ['café', 'cafe\u0301'],
  ['a', 'A/b'],
])('rejects collisions in a resulting tree %s %s', (a, b) => {
  const tree: Tree = new Map();
  apply(tree, [put(a)]);
  expect(() => apply(tree, [put(b)])).toThrow();
});
it('permits 16 MiB changes and stops at 500 MiB without reporting hidden sizes', () => {
  const big = 'a'.repeat(mib);
  const files = Array.from({ length: 16 }, (_, i) => put(String(i), big));
  expect(apply(new Map(), files).size).toBe(16);
  expect(() => apply(new Map(), [...files, put('more')])).toThrow('limit');
  const tree: Tree = new Map();
  for (let i = 0; i < 499; i++)
    tree.set(String(i), { path: String(i), size: mib, oid: 'a'.repeat(64), kind: 'doc' });
  apply(tree, [put('last', big)]);
  expect(() => apply(tree, [put('more')])).toThrow(
    expect.objectContaining({ code: 'limit', current: undefined }),
  );
});
