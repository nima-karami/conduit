import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import '../../helpers/clean-git-env';
import { createSourceIndex } from '../../../apps/engine/library/source-index';
import { runGitBin } from '../../../packages/git/git-exec';
import { LIBRARY_LIMITS } from '../../../packages/workspace/contracts/library';

// The store saves a source as its realpath, see docs/specs/archive/2026-12-11-library.md §3.
const sourceRoot = (prefix: string) =>
  fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

test('indexes the carve-out and ignores denied names, owner globs and nested gitignore rules', async () => {
  const root = sourceRoot('library-index-');
  try {
    const files = {
      '.claude/.credentials.json': 'private',
      '.claude/skills/x/SKILL.md': '---\nname: Skill X\n---',
      '.claude/other/no.md': 'private',
      '.env.local': 'private',
      id_ed25519: 'private',
      '.gitignore': '*.tmp\nlonely/\n',
      'dist/.gitignore': '!include.tmp\n/secret.md\n',
      'dist/include.tmp': 'kept',
      'dist/secret.md': 'private',
      'dist/hide.tmp': 'private',
      'lonely/file': 'private',
      'dist/owner.md': 'private',
    };
    for (const [rel, data] of Object.entries(files)) {
      const abs = path.join(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, data);
    }
    const index = await createSourceIndex({
      id: 's-12345678',
      name: 'Docs',
      kind: 'folder',
      path: root,
      exclude: ['**/owner.md'],
    });
    expect([...index.entries.keys()].sort()).toEqual([
      '',
      '.claude',
      '.claude/skills',
      '.claude/skills/x',
      '.claude/skills/x/SKILL.md',
      '.gitignore',
      'dist',
      'dist/.gitignore',
      'dist/include.tmp',
    ]);
    expect(index.entries.get('.claude/skills/x')).toMatchObject({ kind: 'skill', name: 'Skill X' });
    expect(index.status).toEqual({ state: 'ok', files: 4, capped: false });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('caps at 20,000 eligible files, regardless of ignored entries', async () => {
  const root = sourceRoot('library-cap-');
  try {
    for (let i = 0; i <= LIBRARY_LIMITS.indexPerSource; i++)
      fs.writeFileSync(path.join(root, `note-${i}`), '');
    const index = await createSourceIndex({
      id: 's-12345678',
      name: 'Docs',
      kind: 'folder',
      path: root,
      exclude: [],
    });
    expect(index.status).toEqual({
      state: 'ok',
      files: LIBRARY_LIMITS.indexPerSource,
      capped: true,
    });
    expect(index.entries.size).toBe(LIBRARY_LIMITS.indexPerSource + 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test('uses repository ignore rules for paths inside a Git worktree', async () => {
  const root = sourceRoot('library-git-');
  try {
    expect((await runGitBin('git', ['init', '--quiet'], { cwd: root })).ok).toBe(true);
    fs.writeFileSync(path.join(root, '.gitignore'), '*.secret\n');
    fs.writeFileSync(path.join(root, 'hidden.secret'), 'hidden');
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '\nexcluded.txt\n');
    fs.writeFileSync(path.join(root, 'excluded.txt'), 'hidden');
    fs.writeFileSync(path.join(root, 'note.txt'), 'visible');
    const index = await createSourceIndex({
      id: 's-12345678',
      name: 'Docs',
      kind: 'folder',
      path: root,
      exclude: [],
    });
    expect([...index.entries.keys()].sort()).toEqual(['', '.gitignore', 'note.txt']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
