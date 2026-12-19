import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MAC_APP_SCENES } from '../e2e/visual/shoot-selection.mjs';

const repo = join(__dirname, '..', '..');
const e2e = join(repo, 'test', 'e2e');

function sceneNames() {
  const shoot = readFileSync(join(e2e, 'visual', 'shoot.mjs'), 'utf8');
  const guestLinks = readFileSync(join(e2e, 'guest-links-ui-flow.mjs'), 'utf8');
  // Only stable CLI scene IDs can stand for references. Links IDs come from the
  // literal names passed to visual(), which prefixes them when it calls capture().
  const registry = shoot.match(/^const SCENES = \{([\s\S]*?)^\};/m)?.[1] ?? '';
  const names = [...registry.matchAll(/^ {2}async '?([\w-]+)'?\(/gm)].map((match) => match[1]);
  const links = [
    ...`${shoot}\n${guestLinks}`.matchAll(/\bawait visual\([\s\S]*?,\s*'([\w-]+)'[,]?\s*\);/g),
  ].map((match) => `links-${match[1]}`);
  return new Set([
    ...names,
    ...links,
    ...MAC_APP_SCENES,
    ...(shoot.includes("await shot('empty')") ? ['empty'] : []),
  ]);
}

function checkReferences(root: string, scenes: ReadonlySet<string>) {
  let files: import('node:fs').Dirent[];
  try {
    files = readdirSync(root, { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const missing = files
    .filter((entry) => entry.isFile() && /\.png$/i.test(entry.name))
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
  expect(scenes.has('links-panel-person-connected')).toBe(true);
  checkReferences(join(repo, 'design', 'reference'), scenes);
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
