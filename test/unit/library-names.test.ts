import { expect, test } from 'vitest';
import {
  newCollectionId,
  newSourceId,
  uniqueSourceName,
  validateName,
} from '../../src/library/names';

test('validates path segments and allocates case-insensitively unique names', () => {
  expect(['', '.secret', 'foo:bar', 'a/b', 'a\\b', 'a\n'].map(validateName)).toEqual(
    Array(6).fill(false),
  );
  expect(validateName('My Notes')).toBe(true);
  expect(uniqueSourceName('Notes', ['notes', 'notes-2'])).toBe('Notes-3');
  expect(newCollectionId()).toMatch(/^c-[0-9a-f]{8}$/);
  expect(newSourceId()).toMatch(/^s-[0-9a-f]{8}$/);
});
