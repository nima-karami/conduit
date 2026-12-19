import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const PLAYWRIGHT_VERSION = '1.63.0';

function playwrightCandidates() {
  const candidates = [join(REPO, 'node_modules', 'playwright', 'index.js')];
  for (const root of [
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'npm-cache', '_npx'),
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
  return candidates;
}

/** Electron fixture acknowledgements rely on the same inspector transport as CI. */
export function loadPlaywright(candidates = playwrightCandidates()) {
  for (const entry of candidates) {
    const manifest = join(dirname(entry), 'package.json');
    if (
      existsSync(entry) &&
      existsSync(manifest) &&
      require(manifest).version === PLAYWRIGHT_VERSION
    )
      return require(entry);
  }
  throw new Error(
    `Playwright ${PLAYWRIGHT_VERSION} not found. Run \`npx playwright@${PLAYWRIGHT_VERSION} --version\` to populate the npx cache.`,
  );
}
