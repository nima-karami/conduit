import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [output, vendor, tree = 'HEAD'] = process.argv.slice(2);
assert(
  output && vendor,
  'Pass a fixture output directory and the existing pinned runtime vendor directory',
);
const dir = resolve(output);
const repo = process.cwd();
const env = { ...process.env, CONDUIT_LITE_VENDOR: resolve(vendor) };
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
mkdirSync(dir);
const source = join(dir, 'source');
const sourceArchive = join(dir, 'source.tar');
mkdirSync(source);
try {
  execFileSync('git', ['archive', '--format=tar', '-o', sourceArchive, tree]);
  execFileSync('tar', ['-xf', sourceArchive, '-C', source]);
  symlinkSync(join(repo, 'node_modules'), join(source, 'node_modules'), 'dir');
  const manifest = join(source, 'package.json');
  const original = JSON.parse(readFileSync(manifest, 'utf8'));
  const [major, minor, patch] = original.version.split('.').map(Number);
  assert([major, minor, patch].every(Number.isInteger), 'Expected a released version number');
  const next = `${major}.${minor}.${patch + 1}`;
  for (const [label, version] of [
    ['original', original.version],
    ['update', next],
  ]) {
    writeFileSync(manifest, JSON.stringify({ ...original, version }, null, 2));
    execFileSync(process.execPath, ['tools/build/build-lite.mjs', join(dir, label)], {
      cwd: source,
      env,
      stdio: 'inherit',
    });
  }
  writeFileSync(
    join(dir, 'build.json'),
    JSON.stringify({
      head,
      original: original.version,
      update: next,
    }),
  );
} finally {
  rmSync(sourceArchive, { force: true });
  rmSync(source, { recursive: true, force: true });
}
