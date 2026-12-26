import { describe, expect, it } from 'vitest';
import { shouldIgnoreWatchPath } from './watch-filter';

describe('shouldIgnoreWatchPath', () => {
  it('filters Git noise at any repository depth while preserving meaningful events', () => {
    for (const prefix of ['', 'repo/', 'group/repo/']) {
      expect(shouldIgnoreWatchPath(`${prefix}.git/index.lock`)).toBe(true);
      expect(shouldIgnoreWatchPath(`${prefix}.git/objects/ab/cdef`)).toBe(true);
      expect(shouldIgnoreWatchPath(`${prefix}.git/logs/HEAD`)).toBe(true);
      expect(shouldIgnoreWatchPath(`${prefix}.git/worktrees/wt/index.lock`)).toBe(true);
      expect(shouldIgnoreWatchPath(`${prefix}.git/HEAD`)).toBe(false);
      expect(shouldIgnoreWatchPath(`${prefix}.git/index`)).toBe(false);
      expect(shouldIgnoreWatchPath(`${prefix}.git/refs/heads/main`)).toBe(false);
    }
  });
  it('reacts to normal source edits', () => {
    expect(shouldIgnoreWatchPath('src/app.ts')).toBe(false);
    expect(shouldIgnoreWatchPath('webview\\components\\x.tsx')).toBe(false);
    expect(shouldIgnoreWatchPath('README.md')).toBe(false);
  });

  it('reacts to an unknown/empty filename (refresh to be safe)', () => {
    expect(shouldIgnoreWatchPath('')).toBe(false);
  });

  it('ignores heavy/derived directories anywhere in the path', () => {
    expect(shouldIgnoreWatchPath('node_modules/react/index.js')).toBe(true);
    expect(shouldIgnoreWatchPath('packages/a/node_modules/x.js')).toBe(true);
    expect(shouldIgnoreWatchPath('dist/bundle.js')).toBe(true);
    expect(shouldIgnoreWatchPath('coverage/lcov.info')).toBe(true);
    expect(shouldIgnoreWatchPath('node_modules/pkg/.git/HEAD')).toBe(true);
    expect(shouldIgnoreWatchPath('dist/vendor/.git/index')).toBe(true);
    expect(shouldIgnoreWatchPath('.git/refs/heads/build')).toBe(false);
    expect(shouldIgnoreWatchPath('group/repo/.git/refs/heads/dist')).toBe(false);
  });

  it('reacts to meaningful .git files (branch/commit/index)', () => {
    expect(shouldIgnoreWatchPath('.git/HEAD')).toBe(false);
    expect(shouldIgnoreWatchPath('.git/index')).toBe(false);
    expect(shouldIgnoreWatchPath('.git/refs/heads/main')).toBe(false);
    expect(shouldIgnoreWatchPath('.git/MERGE_HEAD')).toBe(false);
  });

  it('ignores .git object/log churn, locks, and watchman cookies', () => {
    expect(shouldIgnoreWatchPath('.git/objects/ab/cdef')).toBe(true);
    expect(shouldIgnoreWatchPath('.git/logs/HEAD')).toBe(true);
    expect(shouldIgnoreWatchPath('.git/index.lock')).toBe(true);
    expect(shouldIgnoreWatchPath('.git/worktrees/wt/index.lock')).toBe(true);
    expect(shouldIgnoreWatchPath('.git/.watchman-cookie-host-1')).toBe(true);
  });

  it('ignores editor swap/temp files', () => {
    expect(shouldIgnoreWatchPath('src/a.ts~')).toBe(true);
    expect(shouldIgnoreWatchPath('src/.a.ts.swp')).toBe(true);
    expect(shouldIgnoreWatchPath('x.tmp')).toBe(true);
  });

  it('ignores everything under .conduit/, which has its own watchers', () => {
    expect(shouldIgnoreWatchPath('.conduit/review-notes.json')).toBe(true);
    expect(shouldIgnoreWatchPath('.conduit\\review-notes.json')).toBe(true);
    expect(shouldIgnoreWatchPath('.conduit/plans/work.md')).toBe(true);
    expect(shouldIgnoreWatchPath('.conduit/plans/work.comments.json')).toBe(true);
    expect(shouldIgnoreWatchPath('.conduit')).toBe(true);
  });

  it('does not ignore a .conduit named deeper in the tree', () => {
    // Only the project root's own `.conduit/` has dedicated watchers.
    expect(shouldIgnoreWatchPath('packages/app/.conduit/plans/work.md')).toBe(false);
  });
});
