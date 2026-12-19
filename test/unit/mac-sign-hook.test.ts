import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import signMacApp, { signingInput, signTargets } from '../../build/mac-sign.mjs';
import { checkReleaseApp, readSigningRecord } from '../../build/mac-signature.mjs';

const MACH_O = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]);
const hash = (algorithm: string, bytes: Buffer) =>
  createHash(algorithm).update(bytes).digest('hex');
const OURS = Buffer.from('our certificate');
const OTHER = Buffer.from('another certificate');
const SHA256 = hash('sha256', OURS);
const SHA1 = hash('sha1', OURS);
const KEYCHAIN = '/keys/conduit.keychain-db';
const SIGNED_ENV = { CONDUIT_MAC_KEYCHAIN: KEYCHAIN, CONDUIT_MAC_SHA256: SHA256 };
const pem = (der: Buffer) =>
  `-----BEGIN CERTIFICATE-----\n${der.toString('base64')}\n-----END CERTIFICATE-----\n`;

let dir = '';
let app = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mac-sign-'));
  app = join(dir, 'Conduit.app');
  for (const file of [
    'MacOS/Conduit',
    'Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
    'Frameworks/Electron Framework.framework/Versions/A/Libraries/libEGL.dylib',
    'Frameworks/Squirrel.framework/Versions/A/Squirrel',
    'Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt',
    'Frameworks/Conduit Helper.app/Contents/MacOS/Conduit Helper',
    'Resources/runtime/node',
    'Resources/runtime/hc/conduit-hc',
  ]) {
    put(`Contents/${file}`, MACH_O);
  }
  put('Contents/Resources/app-update.yml', 'provider: github\n');
  put('Contents/Resources/app.asar', 'not code');
  symlinkSync('A', join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/Current'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function put(file: string, content: string | Buffer) {
  mkdirSync(dirname(join(app, file)), { recursive: true });
  writeFileSync(join(app, file), content);
}

function context(platform = 'darwin') {
  return {
    electronPlatformName: platform,
    appOutDir: dir,
    packager: { appInfo: { productFilename: 'Conduit' } },
  };
}

/** Stands in for codesign and security: `leaf` decides which certificate a path carries. */
function fakeMac({ inKeychain = [OTHER, OURS], leaf = (_: string): Buffer | null => OURS } = {}) {
  const calls: { command: string; args: string[] }[] = [];
  return {
    calls,
    signed: () =>
      calls
        .filter((c) => c.command === 'codesign' && c.args.includes('--sign'))
        .map((c) => relative(dir, c.args[c.args.length - 1])),
    run(command: string, args: string[]) {
      calls.push({ command, args });
      if (command === 'security') return inKeychain.map(pem).join('');
      const extract = args.find((a) => a.startsWith('--extract-certificates='));
      const der = leaf(args[args.length - 1]);
      if (extract && der) writeFileSync(`${extract.split('=')[1]}0`, der);
      return '';
    },
  };
}

const updateFeed = () => existsSync(join(app, 'Contents/Resources/app-update.yml'));

describe('Mac signing input', () => {
  it('is off only when nothing is given', () => {
    expect(signingInput({})).toBeNull();
    // An absent GitHub value reaches the job as an empty string.
    expect(signingInput({ CONDUIT_MAC_KEYCHAIN: '', CONDUIT_MAC_SHA256: '' })).toBeNull();
    expect(signingInput(SIGNED_ENV)).toEqual({ keychain: KEYCHAIN, sha256: SHA256 });
  });

  it.each([
    { CONDUIT_MAC_KEYCHAIN: KEYCHAIN },
    { CONDUIT_MAC_SHA256: SHA256 },
    { CONDUIT_MAC_KEYCHAIN: KEYCHAIN, CONDUIT_MAC_SHA256: 'abc' },
  ])('refuses partial or malformed input %o', (env) => {
    expect(() => signingInput(env)).toThrow(/CONDUIT_MAC_SHA256/);
  });
});

describe('Mac signing hook', () => {
  it('signs inside-out and the app last, without following symlinks', async () => {
    const mac = fakeMac();
    await signMacApp(context(), { env: SIGNED_ENV, run: mac.run, log: () => {} });
    const frameworks = 'Conduit.app/Contents/Frameworks';
    expect(mac.signed()).toEqual([
      `${frameworks}/Electron Framework.framework/Versions/A/Libraries/libEGL.dylib`,
      `${frameworks}/Squirrel.framework/Versions/A/Resources/ShipIt`,
      `${frameworks}/Electron Framework.framework`,
      `${frameworks}/Squirrel.framework`,
      `${frameworks}/Conduit Helper.app`,
      'Conduit.app/Contents/Resources/runtime/node',
      'Conduit.app/Contents/Resources/runtime/hc/conduit-hc',
      'Conduit.app',
    ]);
  });

  it('signs with the matching certificate from the given keychain, then verifies', async () => {
    const mac = fakeMac();
    await signMacApp(context(), { env: SIGNED_ENV, run: mac.run, log: () => {} });
    const codesign = mac.calls.filter((c) => c.command === 'codesign').map((c) => c.args);
    const signing = codesign.filter((args) => args.includes('--sign'));
    for (const args of signing) {
      expect(args[args.indexOf('--sign') + 1]).toBe(SHA1);
      expect(args[args.indexOf('--keychain') + 1]).toBe(KEYCHAIN);
      // The hardened runtime would block JIT code in node, which loses its entitlements here.
      expect(args).not.toContain('--options');
    }
    const lastSign = codesign.lastIndexOf(signing[signing.length - 1]);
    const verify = codesign.findIndex((a) => a.includes('--verify') && a.includes('--deep'));
    expect(verify).toBeGreaterThan(lastSign);
    expect(updateFeed()).toBe(true);
  });

  it('fails before signing when the keychain lacks the expected certificate', async () => {
    const mac = fakeMac({ inKeychain: [OTHER] });
    await expect(
      signMacApp(context(), { env: SIGNED_ENV, run: mac.run, log: () => {} }),
    ).rejects.toThrow(/no certificate/i);
    expect(mac.signed()).toEqual([]);
  });

  it.each(['node', 'hc/conduit-hc'])(
    'fails before signing when runtime/%s is missing',
    async (file) => {
      rmSync(join(app, 'Contents/Resources/runtime', file));
      const mac = fakeMac();
      await expect(
        signMacApp(context(), { env: SIGNED_ENV, run: mac.run, log: () => {} }),
      ).rejects.toThrow(file);
      expect(mac.signed()).toEqual([]);
    },
  );

  it('fails when a signed file carries another certificate', async () => {
    const mac = fakeMac({ leaf: (path) => (path.endsWith('conduit-hc') ? OTHER : OURS) });
    await expect(
      signMacApp(context(), { env: SIGNED_ENV, run: mac.run, log: () => {} }),
    ).rejects.toThrow(/conduit-hc.*another certificate/);
  });

  it('removes the update feed from an unsigned build and signs nothing', async () => {
    const mac = fakeMac();
    await signMacApp(context(), { env: {}, run: mac.run, log: () => {} });
    expect(updateFeed()).toBe(false);
    expect(mac.calls).toEqual([]);
  });

  it('keeps the feed and fails on partial input', async () => {
    const env = { CONDUIT_MAC_KEYCHAIN: KEYCHAIN };
    await expect(signMacApp(context(), { env, log: () => {} })).rejects.toThrow(/together/);
    expect(updateFeed()).toBe(true);
  });

  it.each(['win32', 'linux'])('does nothing for %s', async (platform) => {
    const mac = fakeMac();
    await signMacApp(context(platform), { env: SIGNED_ENV, run: mac.run, log: () => {} });
    expect(mac.calls).toEqual([]);
    expect(updateFeed()).toBe(true);
  });

  it('finds 64-bit universal binaries', () => {
    put('Contents/Resources/universal', Buffer.from([0xca, 0xfe, 0xba, 0xbf, 0, 0, 0, 2]));
    expect(signTargets(app)).toContain(join(app, 'Contents/Resources/universal'));
  });

  it('finds only real code', () => {
    put('Contents/Resources/script.sh', '#!/bin/sh\n');
    put('Contents/Resources/empty', '');
    expect(signTargets(app).map((p) => relative(app, p))).not.toContain(
      'Contents/Resources/script.sh',
    );
    expect(signTargets(app)).toHaveLength(8);
  });
});

describe('Mac release check', () => {
  const check = (leaf: (path: string) => Buffer | null) =>
    checkReleaseApp({ app, sha256: SHA256, run: fakeMac({ leaf }).run });

  it('accepts the app, node and conduit-hc signed by the committed certificate', () => {
    expect(() => check(() => OURS)).not.toThrow();
  });

  it.each(['Conduit.app', 'runtime/node', 'conduit-hc'])('rejects an unsigned %s', (file) => {
    expect(() => check((path) => (path.endsWith(file) ? null : OURS))).toThrow(/not signed/);
  });

  it('rejects an app that was built without its update feed', () => {
    rmSync(join(app, 'Contents/Resources/app-update.yml'));
    expect(() => check(() => OURS)).toThrow(/app-update\.yml/);
  });

  it('explains a missing or malformed fingerprint file', () => {
    const file = join(dir, 'mac-signing.json');
    expect(() => readSigningRecord(file)).toThrow(/MACOS-SIGNING/);
    writeFileSync(file, '{"sha256":"nope"}');
    expect(() => readSigningRecord(file)).toThrow(/sha256/);
  });
});
