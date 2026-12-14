import { expect, test } from 'vitest';
import { formatLibraryPath, parseLibraryPath } from '../../src/library/library-path';

test('round trips library paths and normalizes Windows separators only on formatting', () => {
  expect(formatLibraryPath('Notes', 'Work', 'a\\b.md')).toBe('Notes/Work/a/b.md');
  expect(parseLibraryPath('Notes/Work/a/b.md')).toEqual(['Notes', 'Work', 'a/b.md']);
});

test.each([
  '/a/b',
  'a/b/..',
  'a/b/./c',
  'a/b/%2f',
  'a/b/%255c',
  'a/b/c:d',
  'a/b//c',
  'a/b/\u0000',
  '\\\\host\\share',
])('rejects unsafe path %j', (p) => expect(parseLibraryPath(p)).toBeNull());
