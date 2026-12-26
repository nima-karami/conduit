import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'out') return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /(?<!\.test)\.tsx$/.test(entry.name) ? [path] : [];
  });

// Both draw their list with the system's widget; components/select-field.tsx and combo-field.tsx are ours.
it('no component uses a native <select> or <datalist>', () => {
  const found = sources(join(root, 'packages')).filter((path) =>
    /<(select|datalist)[\s/>]/.test(
      readFileSync(path, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, ''),
    ),
  );
  expect(found.map((path) => relative(root, path).replaceAll('\\', '/'))).toEqual([]);
});
