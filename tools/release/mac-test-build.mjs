/**
 * Builds "Conduit Test", a separate app for testing updates on a Mac: docs/release/macos-signing.md.
 * The version is compiled into the server as well as packed, so this sets it in package.json before
 * compiling, as a release does, in a temporary copy of the working tree.
 *   node tools/release/mac-test-build.mjs --version 1.0.1 --feed http://127.0.0.1:8123/ \
 *     (--cert <throwaway.p12> | --unsigned) [--out <folder>]
 */
import { execFileSync } from 'node:child_process';
import {
  constants,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs as parseNodeArgs } from 'node:util';
import {
  readSigningRecord,
  run as runCommand,
} from '../../apps/desktop/packaging/mac-signature.mjs';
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

export function testBuildConfig(build, { feed, out }) {
  return {
    ...build,
    appId: 'com.nimakarami.conduit.test',
    productName: 'Conduit Test',
    // Electron names the profile folder after `name`, so this one keeps the real profile apart.
    extraMetadata: { name: 'conduit-test' },
    directories: { ...build.directories, output: out },
    mac: { ...build.mac, artifactName: 'Conduit-Test-${version}-mac-arm64.${ext}' },
    publish: { provider: 'generic', url: feed },
  };
}

function readThrowaway(cert, root) {
  const { sha256, password, throwaway } = JSON.parse(readFileSync(`${cert}.json`, 'utf8'));
  if (throwaway !== true) throw new Error(`${cert} is not marked as a throwaway certificate`);
  const signingFile = join(root, 'apps/desktop/packaging/mac-signing.json');
  if (existsSync(signingFile) && readSigningRecord(signingFile).sha256 === sha256) {
    throw new Error('Never sign a test build with the release certificate');
  }
  return { sha256, password };
}

export function compiledVersion(bundle) {
  return /^\/\/ package\.json\r?\nvar version\d* = "([^"]+)";/m.exec(bundle)?.[1];
}

/** A copy of the working tree, so a failed or interrupted build can't leave the checkout changed. */
function copyProject({ root, project, version, run }) {
  const listed = run('git', [
    ...['-C', root, 'ls-files', '-z'],
    ...['--cached', '--others', '--exclude-standard'],
  ]);
  const copy = (path) =>
    cpSync(join(root, path), join(project, path), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
  const files = new Set(
    listed.split('\0').filter((path) => path && !path.includes('node_modules')),
  );
  // Git also lists files deleted from the working tree, and ignores the fetched runtime.
  for (const path of [...files, 'apps/desktop/packaging/vendor'])
    if (existsSync(join(root, path))) copy(path);
  // A workspace has its own folder for a package whose version differs from the one at the top.
  for (const path of files) {
    if (basename(path) !== 'package.json') continue;
    const modules = join(dirname(path), 'node_modules');
    if (existsSync(join(root, modules)))
      symlinkSync(realpathSync(join(root, modules)), join(project, modules));
  }

  const file = join(project, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, `${JSON.stringify({ ...pkg, version }, null, 2)}\n`);
  return JSON.parse(readFileSync(join(project, pkg.build.extends), 'utf8'));
}

function checkPackedServer(out, version) {
  const server = 'mac-arm64/Conduit Test.app/Contents/Resources/runtime/server/main.js';
  const packed = compiledVersion(readFileSync(join(out, server), 'utf8'));
  if (packed !== version) {
    throw new Error(`The packed server has version ${packed ?? 'unknown'}, not ${version}`);
  }
}

export function buildTestApp(args, { root, platform, env, run = runCommand, compile, pack }) {
  if (platform !== 'darwin') throw new Error('Conduit Test can only be built on a Mac');
  const certificate = args.cert ? readThrowaway(args.cert, root) : null;
  const out = resolve(root, args.out);
  const clean = Object.entries(env).filter(([name]) => !/^(MAC_|CONDUIT_MAC_|CSC_)/.test(name));
  const buildEnv = { ...Object.fromEntries(clean), CSC_IDENTITY_AUTO_DISCOVERY: 'false' };

  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'conduit-test-build-')));
  const keychain = join(dir, 'signing.keychain-db');
  try {
    const project = join(dir, 'project');
    const build = copyProject({ root, project, version: args.version, run });
    compile(project, buildEnv);
    if (certificate) {
      createKeychain({ keychain, p12: args.cert, ...certificate, run, env });
      buildEnv.CONDUIT_MAC_KEYCHAIN = keychain;
      buildEnv.CONDUIT_MAC_SHA256 = certificate.sha256;
    }
    const config = join(dir, 'electron-builder.json');
    writeFileSync(config, JSON.stringify(testBuildConfig(build, { feed: args.feed, out })));
    pack(project, config, buildEnv);
    checkPackedServer(out, args.version);
  } finally {
    deleteKeychain(keychain, run);
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // With a handler, Ctrl-C ends the build first and the keychain is still deleted.
  process.on('SIGINT', () => process.exit(130));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const start = (command, args, project, env) =>
    execFileSync(command, args, { cwd: project, env, stdio: 'inherit' });
  buildTestApp(parseArgs(process.argv.slice(2)), {
    root,
    platform: process.platform,
    env: process.env,
    compile: (project, env) => start('npm', ['run', 'build'], project, env),
    pack: (project, config, env) =>
      start(
        process.execPath,
        [
          ...['node_modules/electron-builder/cli.js', '--mac', '--arm64'],
          ...['--publish', 'never', '--config', config],
        ],
        project,
        env,
      ),
  });
}
