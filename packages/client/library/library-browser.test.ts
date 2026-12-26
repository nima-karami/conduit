import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createSourcePolicy } from '../../../apps/engine/library/never-served';
import type { LibraryConfig, LibrarySource } from '../../workspace/contracts/library';
import {
  agentPath,
  collectionFileCount,
  collectionReaders,
  locateSource,
  matchingExclude,
  roleCanRead,
  roleCollectionNames,
  rowExclude,
  setRoleCollection,
  toggleExclude,
} from './library-browser';

const source: LibrarySource = {
  id: 's-12345678',
  name: 'Docs',
  path: '/docs',
  kind: 'folder',
  exclude: ['**/*.tmp'],
};
const notes = { id: 'c-12345678', name: 'Notes', sources: [source] };
const skills = { id: 'c-87654321', name: 'Skills', sources: [] };
const config: LibraryConfig = {
  rev: 1,
  collections: [notes, skills],
  roleCollections: { worker: [skills.id], lead: [notes.id], 'p-reviewer': [notes.id] },
};

it('finds built-in and custom readers, and separates readable and unreadable collections', () => {
  const roles = [
    { id: 'worker', name: 'Worker' },
    { id: 'p-reviewer', name: 'Reviewer' },
    { id: 'lead', name: 'Lead' },
  ];
  expect(collectionReaders(config, roles, notes.id).map(({ name }) => name)).toEqual([
    'Lead',
    'Reviewer',
  ]);
  expect(config.collections.filter(({ id }) => roleCanRead(config, 'worker', id))).toEqual([
    skills,
  ]);
  expect(config.collections.filter(({ id }) => !roleCanRead(config, 'worker', id))).toEqual([
    notes,
  ]);
  expect(
    collectionFileCount(notes, { [source.id]: { state: 'ok', files: 42, capped: false } }),
  ).toBe(42);
});

it('builds agent paths from names and relative paths, including after locating a source', () => {
  expect(agentPath(notes, source, 'rounds/design.md')).toBe('Notes/Docs/rounds/design.md');
  expect(agentPath(notes, source, '')).toBe('Notes/Docs');
  const located = locateSource(source, '/moved/docs');
  expect(located).toEqual({ ...source, path: '/moved/docs' });
  expect(agentPath(notes, located, '')).toBe('Notes/Docs');
});

it('adds folder and file patterns, then removes only the new pattern on Undo', () => {
  const folder = rowExclude('rounds', true);
  expect(folder).toBe('/rounds/**');
  expect(rowExclude('rounds/design.md', false)).toBe('/rounds/design.md');
  const excluded = toggleExclude(source, folder, true);
  expect(excluded.exclude).toEqual(['**/*.tmp', '/rounds/**']);
  expect(matchingExclude(excluded, 'rounds')).toBe(folder);
  expect(matchingExclude(excluded, 'rounds/design.md')).toBe(folder);
  expect(matchingExclude(excluded, 'preview.tmp')).toBe('**/*.tmp');
  expect(toggleExclude(excluded, folder, false)).toEqual(source);
});

it('shows alphabetical collection names and applies role toggles independently', () => {
  const changed = setRoleCollection(config, 'worker', notes.id, true);
  expect(changed?.roleCollections.lead).toEqual([notes.id]);
  expect(roleCollectionNames(changed ?? undefined, 'worker')).toBe('Notes, Skills');
  expect(roleCollectionNames(config, 'observer')).toBe('None');
  expect(changed && setRoleCollection(changed, 'worker', notes.id, false)).toEqual(config);
});

it('anchors file patterns to one path and preserves literal comment and negation prefixes', () => {
  const root = resolve('library-test-fixture');
  const names = ['README.md', '#draft.md', '!todo.md'];
  const exclude = names.map((name) => rowExclude(name, false));
  expect(exclude).toEqual(['/README.md', '/#draft.md', '/!todo.md']);
  const trailingSpace = 'notes.md ';
  const policy = createSourcePolicy(root, [...exclude, rowExclude(trailingSpace, false)]);
  expect(policy.staticReason(resolve(root, trailingSpace))).toBe('excluded');
  expect(policy.staticReason(resolve(root, trailingSpace.trim()))).toBeUndefined();
  for (const name of names) {
    expect(policy.staticReason(resolve(root, name))).toBe('excluded');
    expect(policy.staticReason(resolve(root, 'nested', name))).toBeUndefined();
    expect(matchingExclude({ ...source, exclude }, `nested/${name}`)).toBeUndefined();
  }
});
