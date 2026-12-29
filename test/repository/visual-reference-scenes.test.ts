import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CONDUIT_NETWORK_SCENES } from '../e2e/visual/conduit-network-scenes.mjs';
import { NETWORK_SCENES } from '../e2e/visual/network-scenes.mjs';
import { SETTINGS_SCENES } from '../e2e/visual/settings-scenes.mjs';
import { LOADING_SCENES, MAC_APP_SCENES } from '../e2e/visual/shoot-selection.mjs';

const repo = join(__dirname, '../..');
const e2e = join(repo, 'test', 'e2e');

function sceneNames() {
  const shoot = readFileSync(join(e2e, 'visual', 'shoot.mjs'), 'utf8');
  // Only stable CLI scene IDs can stand for references.
  const registry = shoot.match(/^const SCENES = \{([\s\S]*?)^\};/m)?.[1] ?? '';
  const names = [...registry.matchAll(/^ {2}async '?([\w-]+)'?\(/gm)].map((match) => match[1]);
  return new Set([
    ...names,
    ...MAC_APP_SCENES,
    ...LOADING_SCENES,
    ...Object.keys(CONDUIT_NETWORK_SCENES),
    ...Object.keys(NETWORK_SCENES),
    ...Object.keys(SETTINGS_SCENES),
    ...(shoot.includes("await shot('empty')") ? ['empty'] : []),
  ]);
}

function checkReferences(root: string, scenes: ReadonlySet<string>, named = /./) {
  let files: import('node:fs').Dirent[];
  try {
    files = readdirSync(root, { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const missing = files
    .filter((entry) => entry.isFile() && /\.png$/i.test(entry.name) && named.test(entry.name))
    .filter((entry) => !scenes.has(entry.name.slice(0, -4)))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  if (missing.length) {
    throw new Error(
      `Add a matching scene in test/e2e/visual/shoot.mjs for:\n${missing.join('\n')}`,
    );
  }
}

it('has a screenshot scene for every design reference', () => {
  const scenes = sceneNames();
  expect(scenes.has('workspace')).toBe(true);
  expect(scenes.has('md-edit-page')).toBe(true);
  const reference = join(repo, 'docs/design/reference');
  expect(readdirSync(reference)).toContain('conduit-network');
  checkReferences(reference, scenes);
});

it('has a screenshot scene for every Settings picture of the approved look', () => {
  const reference = join(repo, 'design/reference/liquid-night');
  expect(readdirSync(reference)).toContain('settings-general.png');
  checkReferences(reference, sceneNames(), /^settings-/);
});

it('assigns each pending Settings scene to a slice of the plan', () => {
  const plan = readFileSync(join(repo, 'docs/plans/2026-12-29-settings.plan.md'), 'utf8');
  const slices = new Set(plan.split('\n').flatMap((line) => line.match(/^\| (\d+) \|/)?.[1] ?? []));
  for (const [id, scene] of Object.entries(SETTINGS_SCENES)) {
    if (scene.pending) expect(slices.has(scene.pending), id).toBe(true);
  }
});

it('reports an unmatched reference and accepts a matching scene or missing directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-visual-references-'));
  const target = join(root, 'desktop');
  try {
    const scenes = sceneNames();
    checkReferences(target, scenes);
    mkdirSync(target);
    checkReferences(root, scenes);
    writeFileSync(join(target, 'workspace.png'), '');
    checkReferences(root, scenes);
    const missing = join(target, 'workspace-offline.png');
    writeFileSync(missing, '');
    expect(() => checkReferences(root, scenes)).toThrow(missing);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('assigns each pending network reference to the slice that will capture it', () => {
  const plan = readFileSync(join(repo, 'docs/plans/2026-12-22-one-network.plan.md'), 'utf8');
  const slices = new Map(
    plan
      .split('\n')
      .filter((line) => line.startsWith('| NT'))
      .map((line) => {
        const columns = line.split('|').map((cell) => cell.trim());
        return [columns[1], columns.at(-3)];
      }),
  );
  const boards = readdirSync(join(repo, 'docs/design/reference/network'))
    .filter((file) => file.endsWith('.png'))
    .map((file) => file.slice(0, -4));
  expect(Object.keys(NETWORK_SCENES).sort()).toEqual(boards.sort());
  for (const [id, scene] of Object.entries(NETWORK_SCENES)) {
    if ('pending' in scene) {
      expect(slices.has(id), id).toBe(true);
      expect(scene.pending, id).toBe(slices.get(id));
    }
  }
});
