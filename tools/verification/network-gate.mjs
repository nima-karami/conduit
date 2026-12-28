import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const suites = {
  client: [
    'packages/client/host',
    'apps/web/browser-entry.test.ts',
    'apps/web/localhost.test.ts',
    'apps/web/preview.test.ts',
  ],
  deployment: [
    'test/integration/cloud/conduit-network-deploy.test.ts',
    'apps/engine/network/identity/module.test.ts',
    'apps/engine/network/identity/key-store.test.ts',
  ],
  engine: [
    'apps/engine/network/session/terminal.test.ts',
    'apps/engine/network/session/launch.test.ts',
    'apps/engine/library/reader.test.ts',
    'apps/engine/library/conduit-network-engine-materialize.test.ts',
    'apps/engine/library/compose.test.ts',
    'apps/engine/conduit-mcp/conduit-network-engine-mcp.test.ts',
    'apps/engine/network/session/relay-integration.test.ts',
    'apps/engine/network/session/relay.test.ts',
    'apps/engine/library/apply/materializer.test.ts',
    'apps/engine/runtime/size-owner.test.ts',
    'test/integration/engine/network-git-guard.test.ts',
  ],
  server: ['test/integration/cloud'],
  library: ['test/integration/cloud/network-library.test.ts', 'apps/cloud/library'],
};
const name = process.argv[2];
if (!Object.hasOwn(suites, name)) throw new Error('Unknown network component');
const tests = suites[name];
function check(pkg, entry, args) {
  const binary = join(dirname(require.resolve(`${pkg}/package.json`)), entry);
  const child = spawnSync(process.execPath, [binary, ...args], { stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
}
check('@biomejs/biome', 'bin/biome', [
  'check',
  'tsconfig.network.json',
  'apps/cloud',
  'apps/web',
  'packages/protocol',
  'tools/verification/network-gate.mjs',
  'tools/build/build-network.mjs',
  ...(name === 'deployment'
    ? [
        'tools/verification/network-deployment-proof.mjs',
        'tools/verification/network-runtime-proof.mjs',
        'tools/verification/network-owner-proof.mjs',
        'tools/verification/network-engine-fixture.mjs',
        'tools/verification/network-library-proof.mjs',
        'tools/verification/network-orchestration-proof.mjs',
        'tools/verification/network-temporary-proof.mjs',
        'tools/verification/network-view-proof.mjs',
      ]
    : []),
  ...tests,
]);
check('typescript', 'bin/tsc', ['-p', 'tsconfig.network.json']);
for (const test of tests) check('vitest', 'vitest.mjs', ['run', test]);
if (name === 'server') {
  const result = spawnSync(
    process.execPath,
    ['tools/build/build-network.mjs', 'server', '--out', 'out/network'],
    { stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (name === 'deployment') {
  const proof = spawnSync(
    process.execPath,
    ['--experimental-strip-types', 'tools/verification/network-deployment-proof.mjs'],
    { stdio: 'inherit' },
  );
  if (proof.error) throw proof.error;
  if (proof.status !== 0) process.exit(proof.status ?? 1);
}
