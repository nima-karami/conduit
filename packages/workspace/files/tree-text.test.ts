import { expect, it } from 'vitest';
import type { DirEntryDTO } from '../protocol';
import { folderCost, folderEntries, folderText, listsFolder } from './tree-text';

const entries: DirEntryDTO[] = [
  { name: 'src', kind: 'dir' },
  { name: 'dist', kind: 'dir', ignored: true },
  { name: 'a b.ts', kind: 'file' },
  { name: '.env', kind: 'file', ignored: true },
  { name: 'odd\nname', kind: 'file' },
];

it('gives back the entries it was made of, in their order', () => {
  expect(folderEntries(folderText(entries))).toEqual(entries);
  expect(folderEntries(folderText([]))).toEqual([]);
});

it('finds a folder by its whole name only', () => {
  const text = folderText([
    { name: 'dsrc', kind: 'dir' },
    { name: 'src-old', kind: 'dir' },
    { name: 'lib', kind: 'file' },
    { name: 'src', kind: 'dir' },
    { name: 'dist', kind: 'dir', ignored: true },
  ]);
  expect(listsFolder(text, 'src')).toBe(true);
  expect(listsFolder(text, 'dist')).toBe(true);
  expect(listsFolder(text, 'dsrc')).toBe(true);
  expect(listsFolder(text, 'lib')).toBe(false);
  expect(listsFolder(text, 'old')).toBe(false);
  expect(listsFolder('', 'src')).toBe(false);
});

it('counts two bytes a character and something for the folder itself', () => {
  expect(folderCost('ab', 'fxyz') - folderCost('', '')).toBe(12);
  expect(folderCost('', '')).toBeGreaterThan(0);
});
