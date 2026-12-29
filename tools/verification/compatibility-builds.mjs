import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveHcBinary } from '../../test/e2e/hc-binary.mjs';
import { checkMixes, MIXES } from './compatibility-mixes.mjs';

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
const artifacts = inventory();
const only = process.argv[3];
const mixes = MIXES.filter((mix) => !only || mix.label === only);
if (!mixes.length) throw Error(`No mix is called ${only}`);
const record = (results) =>
  writeFileSync(
    join(output, 'manifest.json'),
    JSON.stringify({ hcSha256, artifacts, results }, null, 2),
  );
record([]);

async function check({ web, cloud, engine, label }) {
  console.log('Checking', label);
  const evidence = join(output, label);
  mkdirSync(evidence, { mode: 0o700 });
  const child = spawn(
    process.execPath,
    [
      'tools/verification/network-runtime-proof.mjs',
      '--mode',
      'compatibility',
      '--output',
      evidence,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CLIENT_DIR: join(builds[web], 'client'),
        CLOUD_DIR: join(builds[cloud], 'network'),
        ENGINE_DIR: join(builds[engine], 'server'),
        TMPDIR: output,
      },
    },
  );
  const log = createWriteStream(join(evidence, 'proof.log'));
  for (const [from, to] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ])
    from.on('data', (chunk) => {
      log.write(chunk);
      to.write(chunk);
    });
  const [status] = await once(child, 'close');
  log.end();
  if (hcDigest() !== hcSha256 || JSON.stringify(artifacts) !== JSON.stringify(inventory()))
    throw Error('Build changed during verification');
  return status;
}

const results = await checkMixes(mixes, check, record);
console.log('0 is the last Stable, 1 is this commit');
for (const { mix, passed, seconds } of results)
  console.log(`${passed ? 'passed' : 'FAILED'}  ${mix}  ${seconds} s`);
if (results.some((result) => !result.passed)) process.exitCode = 1;
