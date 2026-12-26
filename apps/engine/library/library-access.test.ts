import { expect, test } from 'vitest';
import type { LibraryConfig } from '../../../packages/workspace/contracts/library';
import { collectionsForRole } from './access';

test.each([
  ['lead', ['a', 'b']],
  ['worker', ['b']],
  ['observer', []],
  ['deleted-role', []],
  ['constructor', []],
  [null, []],
] as const)('selects only the collections of role %s', (role, ids) => {
  const config: LibraryConfig = {
    rev: 3,
    collections: ['a', 'b'].map((id) => ({ id, name: id, sources: [] })),
    roleCollections: { lead: ['a', 'b'], worker: ['b'], observer: [] },
  };
  expect(collectionsForRole(config, role).map(({ id }) => id)).toEqual(ids);
});
