import { expect, test } from 'vitest';
import type { LibraryConfig } from '../../src/contracts/library';
import { ceilingFor, collectionsFor } from '../../src/library/access';

test('explicit assignments replace defaults and ceilings union collection ids', () => {
  const config: LibraryConfig = {
    rev: 3,
    collections: ['a', 'b'].map((id) => ({
      id,
      name: id,
      sources: [{ id, name: id, path: '/', kind: 'folder', exclude: [] }],
    })),
    machineDefaults: { machine: ['a'] },
    roleCollections: {},
  };
  const assignments = new Map([
    [
      'machine',
      new Map([
        ['one', []],
        ['two', ['b']],
        ['three', ['a', 'b']],
      ]),
    ],
  ]);
  const collect = (sessionId: string) =>
    collectionsFor(config, assignments, { machine: 'machine', sessionId }).map(({ id }) => id);
  expect(collect('one')).toEqual([]);
  expect(collect('two')).toEqual(['b']);
  expect(collect('unassigned')).toEqual(['a']);
  expect(
    ceilingFor(config, assignments, 'machine', {
      a: { state: 'ok', files: 2, capped: false },
      b: { state: 'ok', files: 3, capped: false },
    }),
  ).toBe(5);
});
