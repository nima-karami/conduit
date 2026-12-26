import { describe, expect, it } from 'vitest';
import type { CommitNode, FileDiffDTO } from '../../workspace/protocol';
import { type ParsedPatchFile, parsePatch } from '../../workspace/source-control/patch-parse';
import {
  commitChangesFromFiles,
  conciseSourceLabel,
  filterCommitsForPicker,
  isPastedSha,
  patchChangesFromFiles,
  reviewModeStatusLabel,
  reviewSourceLabel,
} from './review-commit';

const textDiff = (over: Partial<FileDiffDTO>): FileDiffDTO => ({
  path: 'x',
  head: '',
  work: '',
  binary: false,
  ...over,
});

describe('commitChangesFromFiles', () => {
  it('derives kind=A for an added file (empty head), counting added lines', () => {
    const [c] = commitChangesFromFiles([textDiff({ path: 'a.txt', head: '', work: 'one\ntwo\n' })]);
    expect(c.path).toBe('a.txt');
    expect(c.kind).toBe('A');
    expect(c.added).toBe(2);
    expect(c.removed).toBe(0);
    expect(c.staged).toBe(false);
  });

  it('derives kind=D for a deleted file (empty work), counting removed lines', () => {
    const [c] = commitChangesFromFiles([
      textDiff({ path: 'gone.txt', head: 'a\nb\nc\n', work: '' }),
    ]);
    expect(c.kind).toBe('D');
    expect(c.added).toBe(0);
    expect(c.removed).toBe(3);
  });

  it('derives kind=M for a modified file, counting both added and removed lines', () => {
    const [c] = commitChangesFromFiles([
      textDiff({ path: 'm.txt', head: 'a\nb\nc\n', work: 'a\nB\nc\nd\n' }),
    ]);
    expect(c.kind).toBe('M');
    expect(c.added).toBeGreaterThan(0);
    expect(c.removed).toBeGreaterThan(0);
  });

  it('uses image.status for image diffs and does not count text lines', () => {
    const img = textDiff({
      path: 'pic.png',
      image: { status: 'added', work: { dataUrl: 'data:', bytes: 1 } },
    });
    const [c] = commitChangesFromFiles([img]);
    expect(c.kind).toBe('A');
    expect(c.added).toBe(0);
    expect(c.removed).toBe(0);
  });

  it('treats binary files as zero-count modifications by default', () => {
    const [c] = commitChangesFromFiles([
      textDiff({ path: 'b.bin', head: 'x', work: 'y', binary: true }),
    ]);
    expect(c.kind).toBe('M');
    expect(c.added).toBe(0);
    expect(c.removed).toBe(0);
  });

  it('prefers host counts over recomputing the diff', () => {
    const changes = commitChangesFromFiles([
      textDiff({ path: 'big.lock', head: 'a\nb', work: 'c\nd', counts: { added: 7, removed: 5 } }),
    ]);
    expect(changes[0]).toMatchObject({ added: 7, removed: 5, kind: 'M' });
  });

  it('falls back to computing when counts are absent', () => {
    const changes = commitChangesFromFiles([
      textDiff({ path: 'x.ts', head: 'a\nb\nc', work: 'a\nX\nc' }),
    ]);
    expect(changes[0]).toMatchObject({ added: 1, removed: 1 });
  });

  it('maps every file in order, one ChangeDTO per file', () => {
    const out = commitChangesFromFiles([
      textDiff({ path: 'a', head: '', work: 'x\n' }),
      textDiff({ path: 'b', head: 'y\n', work: '' }),
    ]);
    expect(out.map((c) => c.path)).toEqual(['a', 'b']);
  });
});

describe('patchChangesFromFiles', () => {
  const patchFile = (over: Partial<ParsedPatchFile>): ParsedPatchFile => ({
    head: '',
    work: '',
    binary: false,
    changeKind: 'M',
    counts: { added: 0, removed: 0 },
    hunks: [],
    ...over,
    path: over.path ?? 'x',
    key: over.key ?? over.path ?? 'x',
  });

  it('presves rename badges', () => {
    const [c] = patchChangesFromFiles([
      patchFile({
        path: 'new.txt',
        oldPath: 'old.txt',
        changeKind: 'R',
        counts: { added: 1, removed: 1 },
      }),
    ]);
    expect(c).toMatchObject({ path: 'new.txt', kind: 'R', added: 1, removed: 1, staged: false });
  });

  // Keys come from parsePatch, so these go through it rather than hand-built files.
  const parsed = (text: string): ParsedPatchFile[] => {
    const r = parsePatch(text);
    if (!r.ok) throw new Error(r.reason);
    return r.files;
  };
  const bare = (path: string, added: number) =>
    `--- a/${path}\n+++ b/${path}\n@@ -1 +1,${added} @@\n-old\n${'+x\n'.repeat(added)}`;

  it('disambiguates duplicate paths so both rows survive', () => {
    const out = patchChangesFromFiles(parsed(bare('a.ts', 1) + bare('a.ts', 2)));
    expect(out.map((c) => c.path)).toEqual(['a.ts', 'a.ts (2)']);
  });

  it('keeps a real file named like a suffix distinct from a duplicate-path key', () => {
    const out = patchChangesFromFiles(
      parsed(bare('f.ts', 1) + bare('f.ts', 1) + bare('f.ts (2)', 1)),
    );
    expect(out.map((c) => c.path)).toEqual(['f.ts', 'f.ts (2)', 'f.ts (2) (2)']);
  });

  it('maps copy and mode-only to M', () => {
    const [copy] = patchChangesFromFiles([
      patchFile({ path: 'copy.txt', changeKind: 'C', counts: { added: 5, removed: 0 } }),
    ]);
    const [mode] = patchChangesFromFiles([
      patchFile({ path: 'script.sh', changeKind: 'T', counts: { added: 0, removed: 0 } }),
    ]);
    expect(copy.kind).toBe('M');
    expect(mode.kind).toBe('M');
  });
});

describe('reviewSourceLabel', () => {
  it('labels an absent source as the working tree', () => {
    expect(reviewSourceLabel(undefined)).toBe('Reviewing working tree');
  });

  it('labels a working source as the working tree', () => {
    expect(reviewSourceLabel({ kind: 'working' })).toBe('Reviewing working tree');
  });

  it('labels a commit source with its short sha and subject', () => {
    expect(
      reviewSourceLabel({ kind: 'commit', sha: 'abcdef1234567890', subject: 'Fix the thing' }),
    ).toBe('Reviewing commit abcdef1: Fix the thing');
  });

  it('omits the subject when none is given', () => {
    expect(reviewSourceLabel({ kind: 'commit', sha: 'abcdef1234567890' })).toBe(
      'Reviewing commit abcdef1',
    );
  });

  it('labels a range source as "Comparing <base> to <head>"', () => {
    expect(
      reviewSourceLabel({
        kind: 'range',
        base: { kind: 'branch', ref: 'main' },
        head: { kind: 'working' },
      }),
    ).toBe('Comparing main to Working tree');
  });

  it('labels a tag↔remote-branch range by their ref names', () => {
    expect(
      reviewSourceLabel({
        kind: 'range',
        base: { kind: 'tag', ref: 'v1.0.0' },
        head: { kind: 'branch', ref: 'origin/main', remote: true },
      }),
    ).toBe('Comparing v1.0.0 to origin/main');
  });

  it('labels a patch source as "Diff from <handle>"', () => {
    expect(reviewSourceLabel({ kind: 'patch', files: [], handle: 'claude-1' })).toBe(
      'Diff from claude-1',
    );
    expect(reviewSourceLabel({ kind: 'patch', files: [] })).toBe('Diff from agent');
  });
});

describe('conciseSourceLabel', () => {
  it('labels an absent source as "Working tree"', () => {
    expect(conciseSourceLabel(undefined)).toBe('Working tree');
  });

  it('labels a working source as "Working tree"', () => {
    expect(conciseSourceLabel({ kind: 'working' })).toBe('Working tree');
  });

  it('labels a commit source as "<sha7> <subject>" (no truncation here)', () => {
    expect(
      conciseSourceLabel({ kind: 'commit', sha: 'abcdef1234567890', subject: 'Fix the thing' }),
    ).toBe('abcdef1 Fix the thing');
  });

  it('labels a commit source as just the sha7 when there is no subject', () => {
    expect(conciseSourceLabel({ kind: 'commit', sha: 'abcdef1234567890' })).toBe('abcdef1');
  });

  it('labels a range source as "<base>…<head>"', () => {
    expect(
      conciseSourceLabel({
        kind: 'range',
        base: { kind: 'branch', ref: 'main' },
        head: { kind: 'commit', sha: 'abcdef1234567890' },
      }),
    ).toBe('main…abcdef1');
  });

  it('labels a tag↔remote-branch range by their ref names', () => {
    expect(
      conciseSourceLabel({
        kind: 'range',
        base: { kind: 'tag', ref: 'v1.0.0' },
        head: { kind: 'branch', ref: 'origin/main', remote: true },
      }),
    ).toBe('v1.0.0…origin/main');
  });

  it('labels a patch source by title or handle', () => {
    expect(conciseSourceLabel({ kind: 'patch', files: [], title: 'My diff' })).toBe('My diff');
    expect(conciseSourceLabel({ kind: 'patch', files: [], handle: 'claude-1' })).toBe(
      'Diff from claude-1',
    );
  });
});

describe('reviewModeStatusLabel', () => {
  it('announces the working tree for an absent/working source', () => {
    expect(reviewModeStatusLabel(undefined)).toBe('Reviewing working tree');
    expect(reviewModeStatusLabel({ kind: 'working' })).toBe('Reviewing working tree');
  });

  it('announces a commit source by its short sha', () => {
    expect(reviewModeStatusLabel({ kind: 'commit', sha: 'abcdef1234567890' })).toBe(
      'Reviewing commit abcdef1',
    );
  });

  it('announces a range source as "Comparing <base> to <head>"', () => {
    expect(
      reviewModeStatusLabel({
        kind: 'range',
        base: { kind: 'branch', ref: 'main' },
        head: { kind: 'working' },
      }),
    ).toBe('Comparing main to Working tree');
  });

  it('announces a patch source by title or handle', () => {
    expect(reviewModeStatusLabel({ kind: 'patch', files: [], title: 'My diff' })).toBe('My diff');
    expect(reviewModeStatusLabel({ kind: 'patch', files: [], handle: 'claude-1' })).toBe(
      'Diff from claude-1',
    );
  });
});

const node = (over: Partial<CommitNode>): CommitNode => ({
  sha: '0000000000000000000000000000000000000000',
  parents: [],
  refs: [],
  author: 'Ada',
  date: 0,
  subject: 'subject',
  ...over,
});

describe('filterCommitsForPicker', () => {
  const commits = [
    node({ sha: 'aaaaaaa1111', subject: 'Add login form', author: 'Ada Lovelace' }),
    node({ sha: 'bbbbbbb2222', subject: 'Fix logout bug', author: 'Grace Hopper' }),
    node({ sha: 'ccccccc3333', subject: 'Refactor router', author: 'Ada Lovelace' }),
  ];

  it('returns everything for an empty / whitespace query', () => {
    expect(filterCommitsForPicker(commits, '')).toHaveLength(3);
    expect(filterCommitsForPicker(commits, '   ')).toHaveLength(3);
  });

  it('matches on a sha PREFIX (not a mid-sha substring)', () => {
    expect(filterCommitsForPicker(commits, 'aaa').map((c) => c.sha)).toEqual(['aaaaaaa1111']);
    expect(filterCommitsForPicker(commits, '1111')).toHaveLength(0);
  });

  it('matches on a subject substring, case-insensitively', () => {
    expect(filterCommitsForPicker(commits, 'LOGIN').map((c) => c.subject)).toEqual([
      'Add login form',
    ]);
  });

  it('matches on an author substring, case-insensitively', () => {
    expect(filterCommitsForPicker(commits, 'ada').map((c) => c.author)).toEqual([
      'Ada Lovelace',
      'Ada Lovelace',
    ]);
  });
});

describe('isPastedSha', () => {
  it('returns null below 7 hex chars', () => {
    expect(isPastedSha('abcdef')).toBeNull();
  });

  it('accepts exactly 7 hex chars (lowercased)', () => {
    expect(isPastedSha('ABCDEF1')).toBe('abcdef1');
  });

  it('accepts a full 40-char sha', () => {
    expect(isPastedSha('a'.repeat(40))).toBe('a'.repeat(40));
  });

  it('accepts a full SHA-256 id', () => {
    expect(isPastedSha('A'.repeat(64))).toBe('a'.repeat(64));
  });

  it('returns null above 64 chars', () => {
    expect(isPastedSha('a'.repeat(65))).toBeNull();
  });

  it('returns null for non-hex characters', () => {
    expect(isPastedSha('xyz1234')).toBeNull();
  });

  it('trims surrounding whitespace before testing', () => {
    expect(isPastedSha('  abcdef1234  ')).toBe('abcdef1234');
  });
});
