import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUNDLED_BINARIES = [
  'Contents/Resources/runtime/node',
  'Contents/Resources/runtime/hc/conduit-hc',
];

export function run(command, args, { input, output = 'stdout' } = {}) {
  const result = spawnSync(command, args, {
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const status = result.status ?? result.signal;
    throw new Error(`${command} ${args[0]} exited ${status}: ${result.stderr.trim()}`);
  }
  return result[output];
}

const hash = (algorithm, der) => createHash(algorithm).update(der).digest('hex');

export function certificateHashes(pem) {
  const blocks = pem.matchAll(/-----BEGIN CERTIFICATE-----([^-]+)-----END CERTIFICATE-----/g);
  return [...blocks].map(([, body]) => {
    const der = Buffer.from(body, 'base64');
    return { sha256: hash('sha256', der), sha1: hash('sha1', der) };
  });
}

export function readSigningRecord(file) {
  if (!existsSync(file)) {
    throw new Error(`${file} is missing. Set up signing first: docs/release/macos-signing.md`);
  }
  const record = JSON.parse(readFileSync(file, 'utf8'));
  if (!/^[0-9a-f]{64}$/.test(record.sha256)) {
    throw new Error(`${file} needs the certificate's sha256 as 64 lowercase hex digits`);
  }
  return record;
}

export function leafSha256(target, run) {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-leaf-'));
  try {
    const prefix = join(dir, 'cert');
    run('codesign', ['--display', `--extract-certificates=${prefix}`, target]);
    if (!existsSync(`${prefix}0`)) throw new Error(`${target} is not signed by a certificate`);
    return hash('sha256', readFileSync(`${prefix}0`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkSignedApp({ app, sha256, run }) {
  const binaries = BUNDLED_BINARIES.map((file) => join(app, file));
  for (const binary of binaries) run('codesign', ['--verify', '--strict', binary]);
  run('codesign', ['--verify', '--deep', '--strict', app]);
  for (const target of [app, ...binaries]) {
    const found = leafSha256(target, run);
    if (found !== sha256) {
      throw new Error(`${target} is signed by another certificate: ${found}, expected ${sha256}`);
    }
  }
}

export function checkReleaseApp({ app, sha256, run }) {
  checkSignedApp({ app, sha256, run });
  if (!existsSync(join(app, 'Contents/Resources/app-update.yml'))) {
    throw new Error(`${app} has no app-update.yml, so it could never update`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apps = process.argv.slice(2);
  if (!apps.length)
    throw new Error('Usage: node apps/desktop/packaging/mac-signature.mjs <Conduit.app>...');
  const { sha256 } = readSigningRecord(join(import.meta.dirname, 'mac-signing.json'));
  for (const app of apps) {
    checkReleaseApp({ app, sha256, run });
    console.log(`${app}: app, node and conduit-hc are signed by ${sha256}`);
  }
}
