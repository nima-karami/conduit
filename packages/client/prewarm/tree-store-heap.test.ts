import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { DirEntryDTO } from '@conduit/workspace/protocol';
import { expect, it } from 'vitest';
import { createTreeStore } from './tree-store';

setFlagsFromString('--expose-gc');
const collect: () => void = runInNewContext('gc');
function heap() {
  for (let i = 0; i < 3; i++) collect();
  return getHeapStatistics().used_heap_size;
}

/** As it arrives: one message for each folder, with nothing shared between them. */
const folder = (names: string[]): DirEntryDTO[] =>
  JSON.parse(JSON.stringify(names.map((name) => ({ name, kind: 'dir' }))));

it.each([
  { shape: 'many small folders', wide: 10 },
  { shape: 'few large ones', wide: 140 },
])('counts no less than the heap really holds: $shape', ({ wide }) => {
  const names = (at: string) =>
    Array.from({ length: wide }, (_, i) => `${at}-component-number-${i}.tsx`);
  const trees = createTreeStore();
  const before = heap();
  const releases = Array.from({ length: 10 }, (_, copy) => {
    const root = `machine/${copy}/home/person/projects/a-project`;
    const release = trees.hold(root);
    trees.set(root, root, folder(names('top')));
    for (const top of names('top')) {
      trees.set(root, `${root}/${top}`, folder(names('middle')));
      if (wide < 50)
        for (const middle of names('middle'))
          trees.set(root, `${root}/${top}/${middle}`, folder(names('deep')));
    }
    return release;
  });
  const real = heap() - before;
  expect(trees.bytes()).toBeGreaterThanOrEqual(real);
  // Far too high would throw away trees that fit.
  expect(trees.bytes()).toBeLessThan(real * 4);
  expect(releases).toHaveLength(10);
});
