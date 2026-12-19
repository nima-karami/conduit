/**
 * Builds "Conduit Test", a separate app for testing updates on a Mac: docs/MACOS-SIGNING.md.
 *   node tools/mac-test-build.mjs --version 1.0.1 --feed http://127.0.0.1:8123/ \
 *     (--cert <throwaway.p12> | --unsigned) [--out <folder>]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs as parseNodeArgs } from 'node:util';
import { readSigningRecord, run as runCommand } from '../build/mac-signature.mjs';
import { createKeychain, deleteKeychain } from './mac-keychain.mjs';

export function parseArgs(argv) {
  const { values } = parseNodeArgs({
    args: argv,
    options: {
      version: { type: 'string' },
      feed: { type: 'string' },
      cert: { type: 'string' },
      unsigned: { type: 'boolean' },
      out: { type: 'string' },
    },
  });
  const { version = '', feed = '', cert = null, unsigned = false } = values;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('--version needs a version such as 1.0.1');
  if (!/^https?:\/\/./.test(feed)) throw new Error('--feed needs an http or https address');
  if (Boolean(cert) === unsigned) throw new Error('Give either --cert <file.p12> or --unsigned');
  return { version, feed, cert, out: values.out ?? `dist/mac-test/${version}` };
}

export function testBuildConfig(build, { version, feed, out }) {
  return {
    ...build,
    appId: 'com.nimakarami.conduit.test',
    productName: 'Conduit Test',
    // Electron names the profile folder after `name`, so this one keeps the real profile apart.
    extraMetadata: { name: 'conduit-test', version },
    directories: { ...build.directories, output: out },
    mac: { ...build.mac, artifactName: 'Conduit-Test-${version}-mac-arm64.${ext}' },
    publish: { provider: 'generic', url: feed },
  };
}

function readThrowaway(cert, root) {
  const { sha256, password, throwaway } = JSON.parse(readFileSync(`${cert}.json`, 'utf8'));
  if (throwaway !== true) throw new Error(`${cert} is not marked as a throwaway certificate`);
  const signingFile = join(root, 'build/mac-signing.json');
  if (existsSync(signingFile) && readSigningRecord(signingFile).sha256 === sha256) {
    throw new Error('Never sign a test build with the release certificate');
  }
  return { sha256, password };
}

export function buildTestApp(args, { root, platform, env, run = runCommand, build }) {
  if (platform !== 'darwin') throw new Error('Conduit Test can only be built on a Mac');
  const certificate = args.cert ? readThrowaway(args.cert, root) : null;
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const clean = Object.entries(env).filter(([name]) => !/^(MAC_|CONDUIT_MAC_|CSC_)/.test(name));
  const buildEnv = { ...Object.fromEntries(clean), CSC_IDENTITY_AUTO_DISCOVERY: 'false' };

  const dir = mkdtempSync(join(tmpdir(), 'conduit-test-build-'));
  const keychain = join(dir, 'signing.keychain-db');
  try {
    if (certificate) {
      createKeychain({ keychain, p12: args.cert, ...certificate, run });
      buildEnv.CONDUIT_MAC_KEYCHAIN = keychain;
      buildEnv.CONDUIT_MAC_SHA256 = certificate.sha256;
    }
    const config = join(dir, 'electron-builder.json');
    writeFileSync(config, JSON.stringify(testBuildConfig(pkg.build, args)));
    build(config, buildEnv);
  } finally {
    deleteKeychain(keychain, run);
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // With a handler, Ctrl-C ends the build first and the keychain is still deleted.
  process.on('SIGINT', () => process.exit(130));
  const root = fileURLToPath(new URL('..', import.meta.url));
  const cli = join(root, 'node_modules/electron-builder/cli.js');
  buildTestApp(parseArgs(process.argv.slice(2)), {
    root,
    platform: process.platform,
    env: process.env,
    build: (config, env) =>
      execFileSync(
        process.execPath,
        [cli, '--mac', '--arm64', '--publish', 'never', '--config', config],
        { cwd: root, env, stdio: 'inherit' },
      ),
  });
}
