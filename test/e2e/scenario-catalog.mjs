import { readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const suffix = '.e2e.mjs';
const e2eRoot = fileURLToPath(new URL('.', import.meta.url));

export function discoverScenarios(root = e2eRoot) {
  const byName = new Map();
  const seen = new Map();

  function scan(dir = '') {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = posix.join(dir, entry.name);
      if (entry.isDirectory() && (dir || entry.name === 'scenarios')) {
        scan(path);
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        const name = entry.name.slice(0, -suffix.length);
        const key = name.toLowerCase();
        if (seen.has(key)) {
          throw new Error(`Duplicate scenario ID ${name}: ${seen.get(key)} and ${path}`);
        }
        seen.set(key, path);
        byName.set(name, path);
      }
    }
  }

  scan();
  return new Map([...byName].sort(([first], [second]) => (first < second ? -1 : 1)));
}
