import { describe, expect, it } from 'vitest';
import { showsCenterEmptyState } from './center-empty-state';

describe('showsCenterEmptyState', () => {
  it('shows on a fresh profile with nothing open', () => {
    expect(showsCenterEmptyState(0, null)).toBe(true);
  });

  it('yields to a local session or an open doc', () => {
    expect(showsCenterEmptyState(1, null)).toBe(false);
    expect(showsCenterEmptyState(0, 'doc-1')).toBe(false);
  });
});
