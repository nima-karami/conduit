import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertPassword,
  createFromSecrets,
  createKeychain,
  deleteKeychain,
} from '../../tools/mac-keychain.mjs';

const CERT = Buffer.from('certificate');
const SHA256 = createHash('sha256').update(CERT).digest('hex');
const SHA1 = createHash('sha1').update(CERT).digest('hex');
const PASSWORD = 'correct-horse-battery';
const OWN_LIST = ['/Users/me/Library/login.keychain-db', '/Users/me/My Work/b.keychain-db'];
const ON_GITHUB = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
// These tests also run on GitHub, so each says which machine it stands for.
const ON_OWN_MAC = {};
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
  failJoin = false,
} = {}) {
  let searchList = [...OWN_LIST];
  const calls: { args: string[]; input: string }[] = [];
  let importedP12 = '';
  let p12Bytes = '';
  return {
    calls,
    searchList: () => searchList,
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
        // macOS may edit the list itself, so nothing here leaves it as a restore should.
        searchList = [keychain, ...searchList.toReversed()];
        importedP12 = /^import "([^"]+)"/m.exec(input)?.[1] ?? '';
        if (existsSync(importedP12)) p12Bytes = readFileSync(importedP12, 'utf8');
        if (exit) throw new Error(`security -i exited ${exit}: ${stderr(input)}`);
        return options?.output === 'stderr' ? stderr(input) : '';
      }
      if (args[0] === 'find-certificate') return PEM;
      if (args[0] === 'find-identity') return identity ? `1) ${SHA1.toUpperCase()} "Conduit"` : '';
      if (args[0] === 'list-keychains') {
        if (!args.includes('-s')) return searchList.map((path) => `    "${path}"\n`).join('');
        searchList = args.slice(args.indexOf('-s') + 1);
        if (failJoin && searchList.includes(keychain)) throw new Error('list-keychains failed');
      }
      if (args[0] === 'delete-keychain') {
        rmSync(keychain);
      }
      return '';
    },
  };
}

const create = (mac: ReturnType<typeof fakeSecurity>, env: Record<string, string> = ON_OWN_MAC) =>
  createKeychain({
    ...{ keychain, p12: '/x.p12', password: PASSWORD, sha256: SHA256 },
    ...{ run: mac.run, env },
  });

describe('the keychain search list', () => {
  it('gets the keychain last on a GitHub runner, and is put back exactly on delete', () => {
    const mac = fakeSecurity();
    create(mac, ON_GITHUB);
    expect(mac.searchList()).toEqual([...OWN_LIST, keychain]);
    deleteKeychain(keychain, mac.run);
    expect(mac.searchList()).toEqual(OWN_LIST);
    expect(existsSync(`${keychain}.search-list.json`)).toBe(false);
  });

  it.each([
    ['joining the list', { failJoin: true }, /list-keychains failed/],
    ['importing the certificate', { identity: false }, /identity/],
  ])('is put back when %s fails', (_, fault, message) => {
    const mac = fakeSecurity(fault);
    expect(() => create(mac, ON_GITHUB)).toThrow(message);
    expect(mac.searchList()).toEqual(OWN_LIST);
    expect(existsSync(keychain)).toBe(false);
  });

  it('gets the keychain of a release, which comes from the secrets', () => {
    const signingFile = join(dir, 'mac-signing.json');
    writeFileSync(signingFile, JSON.stringify({ sha256: SHA256 }));
    const mac = fakeSecurity();
    const secrets = { MAC_CSC_LINK: 'cDEy', MAC_CSC_KEY_PASSWORD: PASSWORD };
    createFromSecrets({
      ...{ keychain, signingFile, run: mac.run },
      env: { ...ON_GITHUB, ...secrets },
    });
    expect(mac.searchList()).toEqual([...OWN_LIST, keychain]);
  });

  it.each([
    ['an own Mac', ON_OWN_MAC],
    ['a self-hosted runner', { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' }],
  ])('is never read or changed on %s', (_, env) => {
    const mac = fakeSecurity();
    create(mac, env);
    deleteKeychain(keychain, mac.run);
    expect(mac.calls.filter((c) => c.args[0] === 'list-keychains')).toEqual([]);
  });
});

describe('temporary Mac keychain', () => {
  it('never puts a password in an argument list', () => {
    const mac = fakeSecurity();
    create(mac);
    const script = mac.calls.find((c) => c.args[0] === '-i')?.input ?? '';
    expect(script).toContain(PASSWORD);
    expect(script).toContain('set-key-partition-list');
    expect(JSON.stringify(mac.calls.map((c) => c.args))).not.toContain(PASSWORD);
  });

  it('touches no other keychain and no trust setting', () => {
    const mac = fakeSecurity();
    create(mac);
    const lines = mac.calls.flatMap((c) => (c.input || c.args.join(' ')).trim().split('\n'));
    for (const line of lines.filter((l) => l !== '-i')) expect(line).toContain(keychain);
    expect(lines.join('\n')).not.toMatch(/login|default-keychain|list-keychains|trust/);
  });

  it('refuses an existing keychain and leaves it alone', () => {
    writeFileSync(keychain, 'mine');
    const mac = fakeSecurity();
    expect(() => create(mac)).toThrow(/already exists/);
    expect(readFileSync(keychain, 'utf8')).toBe('mine');
  });

  it('deletes the keychain when the import produced no usable identity', () => {
    const mac = fakeSecurity({ identity: false });
    expect(() => create(mac)).toThrow(/identity/);
    expect(existsSync(keychain)).toBe(false);
  });

  // `security` may quote the failing line back, so the worst case is the whole script.
  it.each([0, 1])('reports what security said without the passwords (exit %i)', (exit) => {
    const mac = fakeSecurity({ identity: false, exit, stderr: (script) => `bad line: ${script}` });
    let caught: unknown;
    try {
      create(mac);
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
