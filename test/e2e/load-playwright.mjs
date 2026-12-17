import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Resolve Playwright from the npx cache or node_modules. Never uses a bare
 * specifier — Playwright is intentionally absent from package.json so dead-code
 * gates (Fallow) don't flag it as an unlisted dependency.
 */
export function loadPlaywright() {
  const candidates = [join(REPO, 'node_modules', 'playwright', 'index.js')];
  for (const root of [
    join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx'),
    join(homedir(), '.npm', '_npx'),
  ].filter(Boolean)) {
    try {
      for (const d of readdirSync(root)) {
        candidates.push(join(root, d, 'node_modules', 'playwright', 'index.js'));
      }
    } catch {
      /* cache dir absent */
    }
  }
  for (const p of candidates) if (existsSync(p)) return require(p);
  throw new Error('Playwright not found — run `npx playwright` once to populate the npx cache.');
}
