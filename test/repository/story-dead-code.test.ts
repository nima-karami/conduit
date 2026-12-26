import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import config from '../../.fallowrc.json';

it('exports used only by Storybook are reported as unused', () => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-story-dead-code-'));
  try {
    mkdirSync(join(root, 'packages/client'), { recursive: true });
    mkdirSync(join(root, 'tools/storybook/stories/components'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'story-dead-code' }));
    writeFileSync(
      join(root, '.fallowrc.json'),
      JSON.stringify({
        entry: [
          'packages/client/index.tsx',
          'tools/storybook/stories/components/parts.stories.tsx',
          'tools/storybook/preview.tsx',
        ],
        ignorePatterns: config.ignorePatterns,
      }),
    );
    writeFileSync(
      join(root, 'packages/client/index.tsx'),
      "import { Used } from './parts'; console.log(<Used />);",
    );
    writeFileSync(
      join(root, 'packages/client/parts.tsx'),
      'export const Used = () => <div />; export const OnlyInStory = () => <span />; export const OnlyInPreview = () => <main />;',
    );
    writeFileSync(
      join(root, 'tools/storybook/stories/components/parts.stories.tsx'),
      "import { Used, OnlyInStory } from '../../../../packages/client/parts'; console.log(<Used />, <OnlyInStory />);",
    );
    writeFileSync(
      join(root, 'tools/storybook/preview.tsx'),
      "import { OnlyInPreview } from '../../packages/client/parts'; console.log(<OnlyInPreview />);",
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
    expect(result.stdout + result.stderr).toContain('OnlyInPreview');
    expect(result.stdout + result.stderr).not.toMatch(/\bUsed\b/);
  } finally {
    rmSync(root, { recursive: true });
  }
});
