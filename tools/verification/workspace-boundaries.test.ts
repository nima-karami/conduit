import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { bundleBoundaries } from '../build/bundle-boundaries.mjs';
import { imports, placementError, violation } from './workspace-boundaries.mjs';

describe('workspace boundaries', () => {
  it.each([
    'test/unit/demo.test.ts',
    'test/demo.test.ts',
    'apps/cloud/demo.spec.ts',
    'packages/ui/Demo.tsx',
    'test/e2e/demo.e2e.mjs',
  ])('rejects misplaced or undiscoverable files %s', (file) =>
    expect(placementError(file)).toBeTruthy(),
  );
  it.each([
    'apps/cloud/demo.test.ts',
    'packages/ui/demo.test.tsx',
    'test/e2e/scenarios/library/demo.e2e.mjs',
    'test/integration/cloud/demo.test.ts',
    'test/repository/layout.test.ts',
  ])('accepts %s', (file) => expect(placementError(file)).toBeNull());
  it('checks types, re-exports, lazy loads and CommonJS', () => {
    expect([
      ...imports(
        'demo.ts',
        `
    import type { A } from 'types';
    export { value } from 'other';
    export * from './barrel';
    type B = import('more').B;
    const c = require('./legacy');
    void import('./lazy');
  `,
      ),
    ]).toEqual(['types', 'other', './barrel', 'more', './legacy', './lazy']);
    expect(() => imports('demo.ts', 'import(userInput)')).toThrow(/computed/);
  });
  it.each([
    ['apps/engine/main.ts', 'apps/cloud/main.ts'],
    ['apps/engine/main.ts', 'apps/engine/main.test.ts'],
    ['packages/client/editor.ts', 'apps/desktop/main/fs.ts'],
    ['apps/desktop/main/main.ts', 'packages/client/editor.ts'],
    ['packages/client/browser.ts', 'node:fs'],
    ['packages/client/browser.ts', 'electron'],
    ['packages/client/browser.ts', 'packages/git/git-exec.ts'],
    ['packages/client/browser.ts', 'packages/future/private.ts'],
    ['apps/web/main.ts', 'packages/workspace/protocol.ts'],
    ['apps/web/main.ts', 'packages/future/private.ts'],
    ['apps/desktop/preload/index.ts', 'packages/client/bridge.ts'],
    ['apps/engine/index.ts', 'packages/client/bridge.ts'],
    ['apps/cloud/index.ts', 'packages/client/bridge.ts'],
    ['packages/workspace/index.ts', 'packages/client/bridge.ts'],
    ['packages/ui/index.ts', 'packages/client/bridge.ts'],
    ['packages/runtime/index.ts', 'packages/client/bridge.ts'],
    ['apps/web/index.tsx', 'node:fs'],
    ['apps/web/index.tsx', 'packages/runtime/hc-cli.ts'],
    ['packages/protocol/strict-json.ts', 'react'],
    ['packages/ui/copy.ts', 'apps/web/copy.ts'],
    ['apps/engine/main.ts', 'packages/test-support/terminal.ts'],
  ])('rejects %s → %s', (from, to) => expect(violation(from, to)).toBeTruthy());
  it.each([
    ['packages/client', 'workspace'],
    ['packages/client', 'assets'],
    ['packages/client', 'ui'],
    ['packages/client', 'protocol'],
    ['apps/web', 'client'],
    ['apps/web', 'protocol'],
    ['apps/web', 'ui'],
    ['apps/web', 'assets'],
  ])('allows %s to use %s', (from, target) => {
    expect(violation(`${from}/view.ts`, `packages/${target}/entry.ts`)).toBeNull();
  });
  it('allows shared protocols and renderer primitives', () => {
    expect(violation('apps/web/index.tsx', 'packages/protocol/git.ts')).toBeNull();
    expect(violation('packages/client/view.tsx', 'packages/ui/count.ts')).toBeNull();
  });
});

it('resolves test imports, private entry points and a privileged barrel from disk', () => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-imports-'));
  try {
    for (const dir of ['apps', 'packages/client', 'test', 'src', 'packages/demo'])
      mkdirSync(join(root, dir), { recursive: true });
    const put = (path: string, text: string) => writeFileSync(join(root, path), text);
    put('packages/client/package.json', '{"dependencies":{"@conduit/demo":"0.0.0"}}');
    put('packages/demo/package.json', '{"name":"@conduit/demo","exports":{}}');
    put('packages/demo/private.ts', 'export const secret=1');
    put('test/helper.ts', 'export const mock=1');
    put('packages/demo/barrel.ts', "export {readFile} from 'node:fs'");
    put(
      'packages/client/view.ts',
      "import '../../test/helper'; import '../demo/barrel';import '../demo/private'",
    );
    const url = pathToFileURL(
      join(process.cwd(), 'tools/verification/workspace-boundaries.mjs'),
    ).href;
    const result = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {check} from '${url}';try{check()}catch(error){console.log(error.message)}`,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    expect(result).toContain('Root directory src is forbidden');
    expect(result).toContain('test/helper.ts: test or build dependency');
    expect(result).toContain('packages/demo/barrel.ts → node:fs: privileged');
    expect(result).toContain('packages/demo/private.ts: private module');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ['apps/cloud/main.ts', 'web'],
  ['packages\\runtime\\hc-cli.ts', 'web'],
  ['test/unit/example.ts', 'web'],
  ['packages/client/bridge.ts', 'desktop/preload'],
  ['packages/client/bridge.ts', 'desktop/main'],
  ['packages/client/bridge.ts', 'engine'],
  ['packages/client/bridge.ts', 'cloud'],
])('blocks bundled input %s', async (input, owner) => {
  await expect(
    build({
      stdin: { contents: 'export const value=42;' },
      write: false,
      platform: owner === 'web' ? 'browser' : 'node',
      logLevel: 'silent',
      plugins: [
        {
          name: 'fixture',
          setup(plugin) {
            plugin.onEnd((result) => {
              if (result.metafile) result.metafile.inputs[input] = { bytes: 0, imports: [] };
            });
          },
        },
        bundleBoundaries(owner),
      ],
    }),
  ).rejects.toThrow('forbidden input ' + input.replaceAll('\\', '/'));
});
