import { describe, expect, it } from 'vitest';
import { folderKey } from '../workspace/files/folder-key';
import { activeTarget } from './active-target';

const P = 'G:\\r\\a.txt';

describe('activeTarget', () => {
  it('file tab targets either side', () => {
    expect(activeTarget({ kind: 'file', path: P })).toEqual({
      path: P,
      key: folderKey(P),
      side: 'either',
    });
  });

  it('scoped diff targets its side', () => {
    expect(activeTarget({ kind: 'diff', path: P, diffScope: 'staged' })?.side).toBe('staged');
    expect(activeTarget({ kind: 'diff', path: P, diffScope: 'unstaged' })?.side).toBe('unstaged');
  });

  it('unscoped diff targets either', () => {
    expect(activeTarget({ kind: 'diff', path: '/r/a.txt' })).toEqual({
      path: '/r/a.txt',
      key: '/r/a.txt',
      side: 'either',
    });
  });

  it('commit-diff, review, web, git-history target nothing', () => {
    for (const kind of ['commit-diff', 'review', 'web', 'git-history'] as const) {
      expect(activeTarget({ kind, path: P })).toBeNull();
    }
  });

  it('null doc targets nothing', () => {
    expect(activeTarget(null)).toBeNull();
  });
});
