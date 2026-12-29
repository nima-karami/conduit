import { expect, it } from 'vitest';
import { isMade, nextPreview } from './preview-version.mjs';

it.each([
  ['the first after a Stable', ['v0.84.0'], '0.85.0-preview.1', 'v0.84.0'],
  [
    'the next number, counted as a number',
    ['v0.84.0', 'v0.85.0-preview.9', 'v0.85.0-preview.10'],
    '0.85.0-preview.11',
    'v0.84.0',
  ],
  [
    'a new count after the next Stable',
    ['v0.84.0', 'v0.85.0-preview.12', 'v0.85.0'],
    '0.86.0-preview.1',
    'v0.85.0',
  ],
  [
    'the same count after a patch',
    ['v0.85.0', 'v0.86.0-preview.3', 'v0.85.2', 'v0.85.10'],
    '0.86.0-preview.4',
    'v0.85.10',
  ],
])('gives %s', (_name, tags, version, stable) => {
  expect(nextPreview([...tags, '', 'other', 'v1', 'v9.9.9-beta.1'])).toEqual({ version, stable });
});

it('refuses to guess without a Stable', () => {
  expect(() => nextPreview(['v0.85.0-preview.1'])).toThrow('No Stable tag');
});

it('makes no second Preview of the same commit', () => {
  const refs = [['a1', 'v0.85.0-preview.1'], ['b2', 'v0.85.0'], ['']];
  expect(['a1', 'b2', 'c3'].map((commit) => isMade(refs, commit))).toEqual([true, false, false]);
});
