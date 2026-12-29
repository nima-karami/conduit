import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { loadPlaywright } from '../../test/e2e/load-playwright.mjs';
import { common } from '../build/browser-client.mjs';

// The unit tests of the signature checks once more, built as the browser client is and run in a real
// browser: it has another WebCrypto than Node, and takes jose's files by other rules.
// `node <this file> chrome` takes the Chrome that is installed.
const root = fileURLToPath(new URL('../../', import.meta.url));
const suite = 'packages/protocol/network/verify.test.ts';
const vitest = dirname(createRequire(import.meta.url).resolve('vitest/package.json'));

/** Vitest's own `expect`, and just enough around it to run one file in a page. */
const runner = `
import { chai, JestAsymmetricMatchers, JestChaiExpect, JestExtend } from '@vitest/expect';
for (const plugin of [JestExtend, JestChaiExpect, JestAsymmetricMatchers]) chai.use(plugin);
export const expect = chai.expect;
const before = [];
const tests = [];
let group = '';
export const beforeAll = (run) => void before.push(run);
export const describe = (name, run) => {
  group = name;
  run();
  group = '';
};
export const it = (name, run) => void tests.push({ name: group + ' > ' + name, run });
it.each = (rows) => (name, run) => {
  for (const row of rows) {
    const args = Array.isArray(row) ? row : [row];
    it(name.replace('%s', args[0]), () => run(...args));
  }
};
globalThis.runSuite = async () => {
  for (const run of before) await run();
  const failed = [];
  for (const { name, run } of tests) {
    try {
      await run();
    } catch (error) {
      failed.push(name + ': ' + error.message);
    }
  }
  return { count: tests.length, failed };
};`;

const { outputFiles } = await build({
  ...common('0.0.0'),
  entryPoints: [suite],
  absWorkingDir: root,
  outdir: 'out',
  plugins: [
    {
      name: 'runner',
      setup(b) {
        b.onResolve({ filter: /^vitest$/ }, () => ({ path: 'runner', namespace: 'runner' }));
        b.onLoad({ filter: /.*/, namespace: 'runner' }, () => ({
          contents: runner,
          resolveDir: vitest,
        }));
      },
    },
  ],
});
const script = outputFiles.find(({ path }) => path.endsWith('.js'));
assert(script, 'the suite was not built');

const browser = await loadPlaywright().chromium.launch({
  headless: true,
  channel: process.argv[2],
});
try {
  const page = await browser.newPage();
  // WebCrypto is there only on a secure origin, which localhost is.
  await page.route('http://localhost/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  await page.goto('http://localhost/');
  await page.addScriptTag({ content: script.text, type: 'module' });
  await page.waitForFunction(() => 'runSuite' in globalThis, null, { timeout: 10_000 });
  const { count, failed } = await page.evaluate(() => globalThis.runSuite());
  assert.deepEqual(failed, []);
  assert(count > 0, 'no test ran');
  console.log(`${suite} in Chromium ${browser.version()}: ${count} passed`);
} finally {
  await browser.close();
}
