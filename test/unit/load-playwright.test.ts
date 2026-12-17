import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

const loader = pathToFileURL(resolve(__dirname, '../e2e/load-playwright.mjs')).href;
const harness = pathToFileURL(resolve(__dirname, '../e2e/harness.mjs')).href;

function run(source: string) {
  const env = { ...process.env };
  delete env.CONDUIT_HC_BINARY;
  execFileSync(process.execPath, ['--input-type=module', '--eval', source], { env });
}

it('loads the Playwright helper without resolving the Electron runtime', () => {
  expect(() =>
    run(`
      import { mock } from 'node:test';
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      mock.method(fs, 'existsSync', () => false);
      syncBuiltinESMExports();
      const { loadPlaywright } = await import(${JSON.stringify(loader)});
      assert.equal(typeof loadPlaywright, 'function');
    `),
  ).not.toThrow();
});

it('re-exports the same loader from the Electron harness', () => {
  expect(() =>
    run(`
      import assert from 'node:assert/strict';
      process.env.CONDUIT_HC_BINARY = process.execPath;
      const helper = await import(${JSON.stringify(loader)});
      const electron = await import(${JSON.stringify(harness)});
      assert.equal(electron.loadPlaywright, helper.loadPlaywright);
    `),
  ).not.toThrow();
});
