import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveHcBinary } from '../../test/e2e/hc-binary.mjs';

const previous = process.argv[2];
if (!previous)
  throw Error('Pass a trusted baseline build directory containing client/, network/ and server/.');
const builds = [resolve(previous), resolve('out')];
if (builds[0] === builds[1]) throw Error('Baseline and candidate directories must differ');
const scratch = resolve('.autoloop', 'compatibility');
mkdirSync(scratch, { recursive: true, mode: 0o700 });
const output = mkdtempSync(join(scratch, 'run-'));
console.log('Compatibility evidence', output);
function fingerprint(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(
    (e) => e.isFile() && !e.name.endsWith('.map'),
  );
  if (!files.length) throw Error('Missing build in ' + dir);
  return Object.fromEntries(
    files
      .map((e) => {
        const path = join(e.parentPath, e.name);
        return [
          path.slice(dir.length + 1),
          createHash('sha256').update(readFileSync(path)).digest('hex'),
        ];
      })
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}
const inventory = () =>
  builds.map((root) =>
    Object.fromEntries(['client', 'network', 'server'].map((d) => [d, fingerprint(join(root, d))])),
  );
const hcDigest = () => createHash('sha256').update(readFileSync(resolveHcBinary())).digest('hex');
const hcSha256 = hcDigest();
const artifacts = inventory(),
  passed = [];
const record = () =>
  writeFileSync(
    join(output, 'manifest.json'),
    JSON.stringify({ hcSha256, artifacts, passed }, null, 2),
  );
record();
for (const web of [0, 1])
  for (const cloud of [0, 1])
    for (const engine of [0, 1]) {
      const label = 'web' + web + '-cloud' + cloud + '-engine' + engine;
      console.log('Checking', label);
      const result = spawnSync(
        process.execPath,
        [
          'tools/verification/network-runtime-proof.mjs',
          '--mode',
          'compatibility',
          '--output',
          join(output, label),
        ],
        {
          stdio: 'inherit',
          env: {
            ...process.env,
            CLIENT_DIR: join(builds[web], 'client'),
            CLOUD_DIR: join(builds[cloud], 'network'),
            ENGINE_DIR: join(builds[engine], 'server'),
            TMPDIR: output,
          },
        },
      );
      if (result.error) throw result.error;
      if (result.status !== 0) throw Error('Compatibility failure: ' + label);
      if (hcDigest() !== hcSha256 || JSON.stringify(artifacts) !== JSON.stringify(inventory()))
        throw Error('Build changed during verification');
      passed.push(label);
      record();
    }
