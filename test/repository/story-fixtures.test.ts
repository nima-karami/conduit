import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { isTestSource } from '../../tools/storybook/checks/components.mjs';

const privatePath = /(?:\b[A-Za-z]:[\\/]|\/(?:home|Users)\/)/;
const email = /[\w.+-]+@([\w.-]+\.[A-Za-z]{2,})\b/g;
const secret = /['"`](?:ghp_|github_pat_|sk-|xox)[\w-]/;

function isFixtureFile(file: string) {
  const name = basename(file);
  return (
    /\.(?:tsx?|mjs|json)$/.test(name) &&
    !isTestSource(name) &&
    !['package-lock.json', 'npm-shrinkwrap.json'].includes(name)
  );
}

function hasPrivateData(source: string) {
  return (
    privatePath.test(source) ||
    secret.test(source) ||
    [...source.matchAll(email)].some((match) => match[1] !== 'example.com')
  );
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'out') return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return isFixtureFile(path) ? [path] : [];
  });
}

it('story files hold no personal paths, addresses or tokens', () => {
  const offenders = files('tools/storybook').filter((file) =>
    hasPrivateData(readFileSync(file, 'utf8')),
  );
  expect(offenders).toEqual([]);
});

it('identifies planted private data in TypeScript, JavaScript and JSON fixtures', () => {
  const samples = [
    ["const path = '/home/example/project';", 'example.ts'],
    ["export const secret = 'ghp_example';", 'example.mjs'],
    ['{"email":"alex@example.org"}', 'blocked-fixture.json'],
  ] as const;
  expect(isFixtureFile('tools/storybook/package-lock.json')).toBe(false);
  expect(isFixtureFile('tools/storybook/checks/story-coverage.test.ts')).toBe(false);
  for (const [source, file] of samples) {
    expect(isFixtureFile(file) && hasPrivateData(source)).toBe(true);
  }
});
