import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, THEMES } from '../../packages/workspace/themes/registry';

const REPO = join(__dirname, '../..');
const THEMES_DIR = join(REPO, 'packages/client/themes');
// A theme id as a whole word, so a longer name that contains one does not count.
const NAMED = new RegExp(`(?<![\\w])(${THEMES.map((t) => t.id).join('|')})(?![\\w])`, 'i');

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name === 'node_modules' || path === THEMES_DIR) return [];
    if (path === join(REPO, 'packages/workspace/themes')) return [];
    if (entry.isDirectory()) return sources(path);
    return /\.(css|tsx?|html)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

/** Comments may name a theme to say why; code and selectors may not. */
const code = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

describe('theme names (ADR 0010)', () => {
  it('appear only in the themes folder and the registry', () => {
    const files = [
      ...sources(join(REPO, 'packages/client')),
      ...sources(join(REPO, 'packages/workspace')),
      ...sources(join(REPO, 'packages/ui')),
      ...sources(join(REPO, 'apps')),
    ];
    const found = files.flatMap((file) =>
      code(readFileSync(file, 'utf8'))
        .split('\n')
        .filter((line) => NAMED.test(line))
        .map((line) => `${relative(REPO, file)}: ${line.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it('every theme has its stylesheet, imported', () => {
    const index = readFileSync(join(THEMES_DIR, 'index.css'), 'utf8');
    for (const { id } of THEMES) expect(index).toContain(`@import "./${id}/theme.css";`);
    expect(THEMES.map((t) => t.id)).toContain(DEFAULT_THEME);
  });
});
