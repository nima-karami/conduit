import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import config from '../../.fallowrc.json';

it('an export used only by a story is reported as unused', () => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-story-dead-code-'));
  try {
    mkdirSync(join(root, 'webview'));
    mkdirSync(join(root, 'storybook'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'story-dead-code' }));
    writeFileSync(
      join(root, '.fallowrc.json'),
      JSON.stringify({
        entry: ['webview/index.tsx', 'storybook/story.tsx'],
        ignorePatterns: config.ignorePatterns,
      }),
    );
    writeFileSync(
      join(root, 'webview/index.tsx'),
      "import { Used } from './parts'; console.log(<Used />);",
    );
    writeFileSync(
      join(root, 'webview/parts.tsx'),
      'export const Used = () => <div />; export const OnlyInStory = () => <span />;',
    );
    writeFileSync(
      join(root, 'storybook/story.tsx'),
      "import { Used, OnlyInStory } from '../webview/parts'; console.log(<Used />, <OnlyInStory />);",
    );
    const binary = resolve(
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'fallow.cmd' : 'fallow',
    );
    const result = spawnSync(binary, ['--skip', 'health', '--no-cache'], {
      cwd: root,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    if (result.error) throw result.error;
    expect(result.stdout + result.stderr).toContain('OnlyInStory');
    expect(result.stdout + result.stderr).not.toMatch(/\bUsed\b/);
  } finally {
    rmSync(root, { recursive: true });
  }
});
