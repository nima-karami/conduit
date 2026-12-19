import { X509Certificate } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run as realRun } from '../../build/mac-signature.mjs';
import {
  createCertificate,
  createThrowaway,
  p12Sha256,
  storeSecrets,
} from '../../tools/mac-signing-cert.mjs';

const OPENSSL = '/usr/bin/openssl';
const PASSWORD = 'correct-horse-battery';

let dir = '';
let repoRoot = '';
let backup = '';
let signingFile = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mac-cert-'));
  repoRoot = join(dir, 'repo');
  mkdirSync(join(repoRoot, 'build'), { recursive: true });
  mkdirSync(join(dir, 'temp'));
  backup = join(dir, 'conduit.p12');
  signingFile = join(repoRoot, 'build/mac-signing.json');
  vi.stubEnv('TMPDIR', join(dir, 'temp'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function owner({
  answer = 'store',
  passwords = [PASSWORD, PASSWORD],
  secrets = '',
  fail = (_command: string, _args: string[]): boolean => false,
} = {}) {
  const calls: { command: string; args: string[]; input?: string }[] = [];
  const output: string[] = [];
  const typed = [...passwords];
  return {
    calls,
    output,
    gh: () => calls.filter((c) => c.command === 'gh' && c.args[1] !== 'list'),
    deps: {
      repoRoot,
      repo: 'owner/app',
      openssl: OPENSSL,
      log: (line: string) => void output.push(line),
      ask: async (question: string) => {
        output.push(question);
        return answer;
      },
      askHidden: async (question: string) => {
        output.push(question);
        return typed.shift() ?? '';
      },
      run(command: string, args: string[], options?: { input?: string }) {
        calls.push({ command, args, input: options?.input });
        if (fail(command, args)) throw new Error(`${command} failed`);
        if (command === 'gh') return args[1] === 'list' ? secrets : '';
        return realRun(command, args, options);
      },
    },
  };
}

describe.skipIf(!existsSync(OPENSSL))('Mac signing certificate', () => {
  it('creates a 20-year code-signing certificate, its backup and its fingerprint', async () => {
    const me = owner();
    await createCertificate({ backup }, me.deps);
    const record = JSON.parse(readFileSync(signingFile, 'utf8'));
    expect(p12Sha256(backup, PASSWORD, me.deps)).toBe(record.sha256);
    expect(statSync(backup).mode & 0o777).toBe(0o600);

    const pem = realRun(OPENSSL, ['pkcs12', '-in', backup, '-nokeys', '-passin', 'stdin'], {
      input: `${PASSWORD}\n`,
    });
    const cert = new X509Certificate(pem);
    expect(cert.keyUsage).toEqual(['1.3.6.1.5.5.7.3.3']);
    const years = (Date.parse(cert.validTo) - Date.now()) / (365.25 * 24 * 3600 * 1000);
    expect(years).toBeGreaterThan(19.9);
    expect(record.notAfter).toBe(new Date(cert.validTo).toISOString());
  });

  it('keeps the password and key out of arguments, output and temp files', async () => {
    const me = owner();
    await createCertificate({ backup }, me.deps);
    const p12 = readFileSync(backup).toString('base64');
    const visible = JSON.stringify([me.calls.map((c) => c.args), me.output]);
    expect(visible).not.toContain(PASSWORD);
    expect(visible).not.toContain(p12);
    expect(me.gh().map((c) => [c.args[2], c.input])).toEqual([
      ['MAC_CSC_LINK', p12],
      ['MAC_CSC_KEY_PASSWORD', PASSWORD],
    ]);
    expect(me.calls.some((c) => c.command === 'security')).toBe(false);
    expect(readdirSync(join(dir, 'temp'))).toEqual([]);
  });

  it('stores nothing without the explicit answer', async () => {
    const me = owner({ answer: 'y' });
    await createCertificate({ backup }, me.deps);
    expect(me.gh()).toEqual([]);
    expect(existsSync(backup)).toBe(true);
  });

  it('refuses to overwrite a backup or a recorded fingerprint', async () => {
    const me = owner();
    writeFileSync(backup, 'mine');
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/already exists/);
    expect(readFileSync(backup, 'utf8')).toBe('mine');
    rmSync(backup);
    writeFileSync(signingFile, 'mine');
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/already exists/);
    expect(readFileSync(signingFile, 'utf8')).toBe('mine');
    expect(existsSync(backup)).toBe(false);
    expect([me.calls, me.output]).toEqual([[], []]);
  });

  it('refuses a backup inside the public repository', async () => {
    const inside = join(repoRoot, 'conduit.p12');
    await expect(createCertificate({ backup: inside }, owner().deps)).rejects.toThrow(/repository/);
  });

  it('refuses mismatched passwords before creating anything', async () => {
    const me = owner({ passwords: [PASSWORD, `${PASSWORD}x`] });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/match/);
    expect(me.calls).toEqual([]);
  });

  it('leaves no files behind when generation fails', async () => {
    const me = owner({ fail: (_, args) => args[0] === 'pkcs12' });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/failed/);
    expect(existsSync(backup)).toBe(false);
    expect(existsSync(signingFile)).toBe(false);
    expect(readdirSync(join(dir, 'temp'))).toEqual([]);
  });

  it('writes and asks nothing in a dry run', async () => {
    const me = owner();
    await createCertificate({ backup, dryRun: true }, me.deps);
    expect(me.output.join('\n')).toContain(backup);
    expect(me.calls).toEqual([]);
    expect(existsSync(backup) || existsSync(signingFile)).toBe(false);
  });

  it('refuses to replace existing secrets', async () => {
    const me = owner({ secrets: 'MAC_CSC_LINK\t2026-01-01\n' });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/MAC_CSC_LINK/);
    expect(me.gh()).toEqual([]);
  });

  it('takes the first secret back when the second cannot be stored', async () => {
    const me = owner({ fail: (c, args) => c === 'gh' && args[2] === 'MAC_CSC_KEY_PASSWORD' });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/gh failed/);
    expect(me.gh().at(-1)?.args.slice(0, 3)).toEqual(['secret', 'delete', 'MAC_CSC_LINK']);
  });

  it('stores an existing backup later, but only the recorded certificate', async () => {
    await createCertificate({ backup }, owner({ answer: 'no' }).deps);
    const later = owner({ passwords: [PASSWORD] });
    await storeSecrets({ backup }, later.deps);
    expect(later.gh()).toHaveLength(2);

    const throwaway = join(dir, 'test.p12');
    createThrowaway({ out: throwaway }, owner().deps);
    const { password } = JSON.parse(readFileSync(`${throwaway}.json`, 'utf8'));
    const wrong = owner({ passwords: [password] });
    await expect(storeSecrets({ backup: throwaway }, wrong.deps)).rejects.toThrow(/mac-signing/);
    expect(wrong.gh()).toEqual([]);
  });

  it('makes a throwaway certificate without recording it or touching GitHub', () => {
    const me = owner();
    const out = join(dir, 'test.p12');
    createThrowaway({ out }, me.deps);
    const sidecar = JSON.parse(readFileSync(`${out}.json`, 'utf8'));
    expect(sidecar.throwaway).toBe(true);
    expect(p12Sha256(out, sidecar.password, me.deps)).toBe(sidecar.sha256);
    expect(statSync(`${out}.json`).mode & 0o777).toBe(0o600);
    expect(me.output.join('\n')).not.toContain(sidecar.password);
    expect(existsSync(signingFile)).toBe(false);
    expect(me.gh()).toEqual([]);
    expect(() => createThrowaway({ out }, me.deps)).toThrow(/already exists/);
  });
});
