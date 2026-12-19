import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT_NOT_RUN } from '../e2e/platform.mjs';
import { MAC_APP_SCENES, selectMacAppScenes } from '../e2e/visual/shoot-selection.mjs';
import { updateMessages } from '../e2e/visual/update-messages.mjs';

const repo = join(__dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(repo, ...path), 'utf8');
const others = ['linux', 'win32'] as const;

describe('Mac app scene selection', () => {
  it('runs all of them on a Mac by default, and only the named ones when named', () => {
    expect(selectMacAppScenes([], 'darwin')).toEqual({ scenes: MAC_APP_SCENES, refused: [] });
    expect(selectMacAppScenes(['mac-shortcuts', 'update-card-ready'], 'darwin')).toEqual({
      scenes: ['mac-shortcuts', 'update-card-ready'],
      refused: [],
    });
    expect(selectMacAppScenes(['links-all'], 'darwin').scenes).toEqual([]);
  });

  it.each(others)('adds nothing to the default run on %s', (platform) => {
    expect(selectMacAppScenes([], platform)).toEqual({ scenes: [], refused: [] });
    expect(selectMacAppScenes(['workspace'], platform)).toEqual({ scenes: [], refused: [] });
  });

  it.each(others)('runs update-* and refuses every mac-* scene on %s', (platform) => {
    const { refused } = selectMacAppScenes(MAC_APP_SCENES, platform);
    expect(refused).toEqual(MAC_APP_SCENES.filter((name) => name.startsWith('mac-')));
    expect(refused).toHaveLength(4);
    const updates = MAC_APP_SCENES.filter((name) => name.startsWith('update-'));
    expect(selectMacAppScenes(updates, platform)).toEqual({ scenes: updates, refused: [] });
  });

  it('reports a named mac-* scene as not run, with its own exit code', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        "data:text/javascript,Object.defineProperty(process,'platform',{value:'linux'})",
        join(repo, 'test', 'e2e', 'visual', 'shoot.mjs'),
        'update-card-ready',
        'mac-shortcuts',
      ],
      {
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
        // Should the refusal ever be lost, no app can start from here.
        env: { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: '/nonexistent' },
      },
    );
    expect(result.stderr).toContain('NOT RUN mac-shortcuts');
    expect(result.status).toBe(EXIT_NOT_RUN);
  });
});

it('implements every listed scene, in the listed order', () => {
  const registry = read('test', 'e2e', 'visual', 'mac-app-scenes.mjs').match(
    /^const SCENES = \{([\s\S]*?)^\};/m,
  )?.[1];
  const names = [...(registry ?? '').matchAll(/^ {2}(?:async )?'([\w-]+)'/gm)].map((m) => m[1]);
  expect(names).toEqual(MAC_APP_SCENES);
});

it('shows the wording the updater sends', () => {
  const updater = read('electron', 'updater.ts').replace(
    /\$\{installing \? '([^']+)' : 'update'\}/,
    '$1',
  );
  for (const platform of ['darwin', 'linux'] as const)
    for (const message of Object.values(updateMessages(platform)))
      expect(updater).toContain(message);
});
