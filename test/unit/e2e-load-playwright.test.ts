import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadPlaywright } from '../e2e/load-playwright.mjs';

it('chooses the pinned Playwright version when the cache contains a newer version', () => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-playwright-test-'));
  try {
    const fixture = (version: string) => {
      const path = join(root, version);
      mkdirSync(path);
      writeFileSync(join(path, 'package.json'), JSON.stringify({ version }));
      const entry = join(path, 'index.js');
      writeFileSync(entry, `module.exports = ${JSON.stringify(version)};`);
      return entry;
    };
    const newer = fixture('1.65.2');
    const pinned = fixture('1.63.0');
    expect(loadPlaywright([newer, pinned])).toBe('1.63.0');
    expect(() => loadPlaywright([newer])).toThrow('playwright@1.63.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
