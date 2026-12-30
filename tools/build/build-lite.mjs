import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { bundleBoundaries } from './bundle-boundaries.mjs';

const platform = `${process.platform}-${process.arch}`;
const pins = JSON.parse(readFileSync('packages/runtime/runtime-pins.json'))[platform];
if (!pins) throw Error(`Conduit doesn't run on ${platform} yet`);
const { version } = JSON.parse(readFileSync('package.json'));
const vendor = process.env.CONDUIT_LITE_VENDOR || 'apps/desktop/packaging/vendor';
const out = resolve(process.argv[2] || 'dist/lite');
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(out, '.stage-'));
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
try {
  const ext = process.platform === 'win32' ? '.exe' : '';
  for (const [key, file] of [
    ['node', 'node'],
    ['hc', 'conduit-hc'],
  ]) {
    const pin = pins[key];
    let expected = pin.archive ? pin.binSha256 : pin.sha256;
    if (!expected) {
      const [archive, binary] = readFileSync(join(vendor, `${key}.sha256`), 'utf8')
        .trim()
        .split('\n');
      if (archive !== pin.sha256 || !binary)
        throw Error('Refresh the pinned runtime before building Lite');
      expected = binary;
    }
    if (hash(join(vendor, key, file + ext)) !== expected) throw Error(`Unexpected ${key} build`);
  }
  for (const [src, dest] of [
    [join(vendor, 'node', `node${ext}`), `runtime/node${ext}`],
    [join(vendor, 'node/LICENSE'), 'licenses/node/LICENSE'],
    [join(vendor, 'hc'), 'runtime/hc'],
    ['apps/engine/resources/conduit-mcp', 'conduit-mcp'],
    ['tools/installer/install.sh', 'install.sh'],
    ['tools/installer/install.ps1', 'install.ps1'],
    ['THIRD_PARTY_NOTICES.txt', 'THIRD_PARTY_NOTICES.txt'],
  ])
    cpSync(src, join(dir, dest), { recursive: true });
  await build({
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    plugins: [bundleBoundaries('engine')],
    outdir: dir,
    entryPoints: {
      conduit: 'apps/engine/cli/main.ts',
      install: 'apps/engine/cli/install.ts',
      'update-worker': 'apps/engine/cli/update-worker.ts',
      'runtime/server/main': 'apps/engine/main.ts',
      'runtime/server/supervise': 'apps/engine/supervise.ts',
      'runtime/server/folder-process': 'apps/engine/workbench/folders/folder-process.ts',
      'runtime/server/search-worker': 'apps/engine/library/search-worker.ts',
      'runtime/server/content-search-worker':
        'packages/workspace/workbench/content-search-worker.ts',
      'runtime/server/terminal-lines-worker': 'apps/engine/workbench/find/terminal-lines-worker.ts',
      'runtime/server/instance-names': 'packages/workspace/runtime/instance-names.ts',
    },
  });
  const name = `conduit-lite-${version}-${platform}.tar.gz`;
  const archive = join(out, name);
  execFileSync('tar', ['-czf', archive, '-C', dir, '.']);
  const sha256 = hash(archive);
  writeFileSync(
    join(out, `conduit-lite-${platform}.json`),
    `${JSON.stringify({ version, files: { [platform]: { name, sha256 } } })}\n`,
  );
  writeFileSync(`${archive}.sha256`, `${sha256}  ${name}\n`);
  console.log(archive);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
