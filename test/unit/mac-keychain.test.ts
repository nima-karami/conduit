import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertPassword, createFromSecrets, createKeychain } from '../../tools/mac-keychain.mjs';

const CERT = Buffer.from('certificate');
const SHA256 = createHash('sha256').update(CERT).digest('hex');
const SHA1 = createHash('sha1').update(CERT).digest('hex');
const PASSWORD = 'correct-horse-battery';
const PEM = `-----BEGIN CERTIFICATE-----\n${CERT.toString('base64')}\n-----END CERTIFICATE-----\n`;

let dir = '';
let keychain = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mac-keychain-'));
  keychain = join(dir, 'signing.keychain-db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fakeSecurity({
  identity = true,
  stderr = (_script: string): string => '',
  exit = 0,
} = {}) {
  const calls: { args: string[]; input: string }[] = [];
  let importedP12 = '';
  let p12Bytes = '';
  return {
    calls,
    imported: () => ({ path: importedP12, bytes: p12Bytes }),
    run(
      _command: string,
      args: string[],
      options?: { input?: string; output?: 'stdout' | 'stderr' },
    ) {
      const input = options?.input ?? '';
      calls.push({ args, input });
      if (args[0] === '-i') {
        writeFileSync(keychain, '');
        importedP12 = /^import "([^"]+)"/m.exec(input)?.[1] ?? '';
        if (existsSync(importedP12)) p12Bytes = readFileSync(importedP12, 'utf8');
        if (exit) throw new Error(`security -i exited ${exit}: ${stderr(input)}`);
        return options?.output === 'stderr' ? stderr(input) : '';
      }
      if (args[0] === 'find-certificate') return PEM;
      if (args[0] === 'find-identity') return identity ? `1) ${SHA1.toUpperCase()} "Conduit"` : '';
      if (args[0] === 'delete-keychain') rmSync(keychain);
      return '';
    },
  };
}

describe('temporary Mac keychain', () => {
  it('never puts a password in an argument list', () => {
    const mac = fakeSecurity();
    createKeychain({ keychain, p12: '/x.p12', password: PASSWORD, sha256: SHA256, run: mac.run });
    const script = mac.calls.find((c) => c.args[0] === '-i')?.input ?? '';
    expect(script).toContain(PASSWORD);
    expect(script).toContain('set-key-partition-list');
    expect(JSON.stringify(mac.calls.map((c) => c.args))).not.toContain(PASSWORD);
  });

  it('touches no other keychain and no trust setting', () => {
    const mac = fakeSecurity();
    createKeychain({ keychain, p12: '/x.p12', password: PASSWORD, sha256: SHA256, run: mac.run });
    const lines = mac.calls.flatMap((c) => (c.input || c.args.join(' ')).trim().split('\n'));
    for (const line of lines.filter((l) => l !== '-i')) expect(line).toContain(keychain);
    expect(lines.join('\n')).not.toMatch(/login|default-keychain|list-keychains|trust/);
  });

  it('refuses an existing keychain and leaves it alone', () => {
    writeFileSync(keychain, 'mine');
    const mac = fakeSecurity();
    expect(() =>
      createKeychain({ keychain, p12: '/x.p12', password: PASSWORD, sha256: SHA256, run: mac.run }),
    ).toThrow(/already exists/);
    expect(readFileSync(keychain, 'utf8')).toBe('mine');
  });

  it('deletes the keychain when the import produced no usable identity', () => {
    const mac = fakeSecurity({ identity: false });
    expect(() =>
      createKeychain({ keychain, p12: '/x.p12', password: PASSWORD, sha256: SHA256, run: mac.run }),
    ).toThrow(/identity/);
    expect(existsSync(keychain)).toBe(false);
  });

  // `security` may quote the failing line back, so the worst case is the whole script.
  it.each([0, 1])('reports what security said without the passwords (exit %i)', (exit) => {
    const mac = fakeSecurity({ identity: false, exit, stderr: (script) => `bad line: ${script}` });
    let caught: unknown;
    try {
      createKeychain({ keychain, p12: '/x.p12', password: PASSWORD, sha256: SHA256, run: mac.run });
    } catch (error) {
      caught = error;
    }
    const script = mac.calls.find((c) => c.args[0] === '-i')?.input ?? '';
    const own = /^create-keychain -p (\S+)/.exec(script)?.[1] ?? 'missing';
    const shown = inspect(caught, { depth: 10, showHidden: true });
    expect(shown).toContain('bad line: create-keychain');
    expect(shown).not.toContain(PASSWORD);
    expect(shown).not.toContain(own);
  });

  it.each(['short', 'has a space in it here', 'has"quote"in-it-here', 'line\nbreak-in-password'])(
    'refuses password %j',
    (password) => {
      expect(() => assertPassword(password)).toThrow(/password/i);
    },
  );

  it('imports the secrets and removes the decoded certificate file', () => {
    const signingFile = join(dir, 'mac-signing.json');
    writeFileSync(signingFile, JSON.stringify({ commonName: 'C', sha256: SHA256, notAfter: 'x' }));
    const mac = fakeSecurity();
    const env = {
      MAC_CSC_LINK: Buffer.from('p12 bytes').toString('base64'),
      MAC_CSC_KEY_PASSWORD: PASSWORD,
    };
    expect(createFromSecrets({ keychain, signingFile, env, run: mac.run })).toBe(SHA256);
    expect(mac.imported().bytes).toBe('p12 bytes');
    expect(existsSync(mac.imported().path)).toBe(false);
  });

  it('refuses to run with one of the two secrets', () => {
    const env = { MAC_CSC_LINK: 'abc' };
    expect(() =>
      createFromSecrets({ keychain, signingFile: 'x', env, run: fakeSecurity().run }),
    ).toThrow(/MAC_CSC_KEY_PASSWORD/);
  });
});
