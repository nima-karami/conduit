import { SEARCH_PATTERNS_MAX, SEARCH_TEXT_MAX } from '@conduit/workspace/content-search';
import { expect, it } from 'vitest';
import { searchMessages } from './messages';

const takes = (query: object) =>
  searchMessages.safeParse({
    type: 'contentSearch',
    root: '/w',
    sessionId: 's',
    requestId: 1,
    query,
  }).success;

it.each([
  ['text', SEARCH_TEXT_MAX],
  ['include', SEARCH_PATTERNS_MAX],
  ['exclude', SEARCH_PATTERNS_MAX],
])('takes a contentSearch %s of up to %d characters', (field, max) => {
  expect(takes({ text: 'a', [field]: 'a'.repeat(max) })).toBe(true);
  expect(takes({ text: 'a', [field]: 'a'.repeat(max + 1) })).toBe(false);
});
