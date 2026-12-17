import { describe, expect, it } from 'vitest';
import { showsCenterEmptyState } from '../../webview/center-empty-state';

describe('showsCenterEmptyState', () => {
  it('shows on a fresh profile with nothing open', () => {
    expect(showsCenterEmptyState(0, null, false)).toBe(true);
  });

  it('yields to a linked machine session opened with no local session', () => {
    expect(showsCenterEmptyState(0, null, true)).toBe(false);
  });

  it('yields to a local session or an open doc', () => {
    expect(showsCenterEmptyState(1, null, false)).toBe(false);
    expect(showsCenterEmptyState(0, 'doc-1', false)).toBe(false);
  });
});
