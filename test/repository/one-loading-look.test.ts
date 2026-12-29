import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

// see docs/plans/2026-12-26-water-loading-and-app-start.plan.md, decision 1
const CLIENT = join(__dirname, '../../packages/client');

const GONE: [what: string, pattern: RegExp][] = [
  ['Spinner', /\bSpinner\b|components\/spinner|['"]\.\/spinner['"]/],
  ['Bones', /\bBones\b|(className=|\.)["']?bones(__|\b)/],
  // A class name, as markup or as a selector: `skeleton()` is the loading component's own.
  ['a skeleton class', /className=[^\n]*skel|\.[\w-]*(__|-)skel(eton)?\b/],
  ['agents__bone', /agents__bone|agents-bone/],
  ['mermaid-loading', /mermaid-loading/],
  ['LoadingNotice', /LoadingNotice|loading-notice/],
  ['motion/loading', /motion\/loading|\bfrom ['"]\.\/loading['"]/],
];

const sources = readdirSync(CLIENT, { recursive: true, encoding: 'utf8' })
  .map((path) => path.replaceAll('\\', '/'))
  .filter(
    (path) =>
      /\.(tsx?|css)$/.test(path) && !path.startsWith('loading/') && !path.includes('node_modules/'),
  );

it('has one family of loading looks, the one in loading/', () => {
  expect(sources.length).toBeGreaterThan(100);
  const found = sources.flatMap((path) => {
    const file = join(CLIENT, path);
    const text = readFileSync(file, 'utf8');
    return GONE.filter(([, pattern]) => pattern.test(text)).map(
      ([what]) => `${relative(CLIENT, file).replaceAll('\\', '/')}: ${what}`,
    );
  });
  expect(found).toEqual([]);
});
