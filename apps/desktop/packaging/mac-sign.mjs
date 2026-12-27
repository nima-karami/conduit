// electron-builder can't see an untrusted identity, so this afterPack hook signs instead.
// See docs/specs/archive/2026-12-18-mac-app.md §1.
import { closeSync, existsSync, openSync, readdirSync, readSync, rmSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import {
  BUNDLED_BINARIES,
  certificateHashes,
  checkSignedApp,
  run as runCommand,
} from './mac-signature.mjs';

const NESTED_BUNDLE = /\.(app|framework|xpc)$/;
const MACH_O_MAGIC = new Set(['cffaedfe', 'cefaedfe', 'cafebabe', 'cafebabf']);

export function signingInput(env) {
  const keychain = env.CONDUIT_MAC_KEYCHAIN || '';
  const sha256 = env.CONDUIT_MAC_SHA256 || '';
  if (!keychain && !sha256) return null;
  if (!keychain || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(
      'Set CONDUIT_MAC_KEYCHAIN and CONDUIT_MAC_SHA256 (64 lowercase hex digits) together, or neither',
    );
  }
  return { keychain, sha256 };
}

function isMachO(file) {
  const magic = Buffer.alloc(4);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, magic, 0, 4, 0);
  } finally {
    closeSync(fd);
  }
  return MACH_O_MAGIC.has(magic.toString('hex'));
}

/** Signing a bundle signs its main executable, so that file isn't a target of its own. */
function isMainExecutable(file) {
  const parts = file.split(sep);
  const name = parts.pop();
  const bundle = parts.findLast((part) => NESTED_BUNDLE.test(part));
  if (bundle?.replace(NESTED_BUNDLE, '') !== name) return false;
  const inside = parts.slice(parts.lastIndexOf(bundle) + 1).join('/');
  return inside === 'Contents/MacOS' || /^Versions\/[^/]+$/.test(inside);
}

function findCode(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return NESTED_BUNDLE.test(entry.name) ? [...findCode(path), path] : findCode(path);
    }
    return entry.isFile() && isMachO(path) && !isMainExecutable(path) ? [path] : [];
  });
}

/** Everything to sign: frameworks, helper apps, bundled binaries, then the app that seals them. */
export function signTargets(app) {
  const stage = (path) => {
    const [, area, top] = relative(app, path).split(sep);
    if (area !== 'Frameworks') return 2;
    return top.endsWith('.app') ? 1 : 0;
  };
  const depth = (path) => relative(app, path).split(sep).length;
  const bundled = BUNDLED_BINARIES.map((file) => join(app, file));
  const found = findCode(join(app, 'Contents')).filter((path) => !bundled.includes(path));
  found.sort((a, b) => stage(a) - stage(b) || depth(b) - depth(a) || (a < b ? -1 : 1));
  return [...found, ...bundled, app];
}

function signApp({ app, keychain, sha256, run }) {
  for (const file of BUNDLED_BINARIES) {
    if (!existsSync(join(app, file))) throw new Error(`Can't sign: ${basename(app)} lacks ${file}`);
  }
  const certificates = certificateHashes(
    run('security', ['find-certificate', '-a', '-p', keychain]),
  );
  const identity = certificates.find((certificate) => certificate.sha256 === sha256)?.sha1;
  if (!identity) throw new Error(`No certificate with SHA-256 ${sha256} in ${keychain}`);

  // codesign refuses files that carry Finder metadata.
  run('xattr', ['-cr', app]);
  const sign = ['--force', '--sign', identity, '--keychain', keychain, '--timestamp=none'];
  for (const target of signTargets(app)) run('codesign', [...sign, target]);
  checkSignedApp({ app, sha256, run });
}

export default async function signMacApp(
  context,
  { env = process.env, run = runCommand, log = console.log } = {},
) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const input = signingInput(env);
  if (!input) {
    // macOS refuses an update to an unsigned app, so it must not look for one.
    rmSync(join(app, 'Contents/Resources/app-update.yml'), { force: true });
    log('No Mac signing input: this build is unsigned and has no update feed');
    return;
  }
  signApp({ app, ...input, run });
  log(`Signed ${basename(app)} with ${input.sha256}`);
}
