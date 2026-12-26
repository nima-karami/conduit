import { expect, it } from 'vitest';
import { foldersOnlyOf } from './session-folders';

it('names only the folders that no other listed session has', () => {
  const sessions = [
    { id: 'a', home: '/one', roots: ['/both', '/two'] },
    { id: 'b', home: '/both', roots: [] },
  ];
  expect([...foldersOnlyOf(sessions, 'a')]).toEqual(['/one', '/two']);
  expect([...foldersOnlyOf(sessions, 'b')]).toEqual([]);
  expect([...foldersOnlyOf(sessions, 'gone')]).toEqual([]);
});
