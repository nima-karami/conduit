import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const privatePath = /(?:\b[A-Za-z]:[\\/]|\/(?:home|Users)\/)/;
const email = /[\w.+-]+@([\w.-]+\.[A-Za-z]{2,})\b/g;
const secret = /['"`](?:ghp_|github_pat_|sk-|xox)[\w-]/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'out') return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(path) ? [path] : [];
  });
}

it('story files hold no personal paths, addresses or tokens', () => {
  const offenders = files('storybook').filter((file) => {
    const source = readFileSync(file, 'utf8');
    return (
      privatePath.test(source) ||
      secret.test(source) ||
      [...source.matchAll(email)].some((match) => match[1] !== 'example.com')
    );
  });
  expect(offenders).toEqual([]);
});
