import { X509Certificate } from 'node:crypto';
import {
  chmodSync,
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
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run as realRun } from '../../apps/desktop/packaging/mac-signature.mjs';
import { PREVIEWS, releaseReadiness } from './mac-environment.mjs';
import {
  createCertificate,
  createThrowaway,
  p12Sha256,
  storeSecrets,
} from './mac-signing-cert.mjs';

const OPENSSL = '/usr/bin/openssl';
const PASSWORD = 'correct-horse-battery';

let dir = '';
let repoRoot = '';
let backup = '';
let signingFile = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mac-cert-'));
  repoRoot = join(dir, 'repo');
  mkdirSync(join(repoRoot, 'apps/desktop/packaging'), { recursive: true });
  mkdirSync(join(dir, 'temp'));
  backup = join(dir, 'conduit.p12');
  signingFile = join(repoRoot, 'apps/desktop/packaging/mac-signing.json');
  vi.stubEnv('TMPDIR', join(dir, 'temp'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const ENVIRONMENT = 'repos/owner/app/environments/mac-signing';
const PROTECTED = {
  protection_rules: [
    {
      type: 'required_reviewers',
      reviewers: [{ type: 'User', reviewer: { id: 7, login: 'owner' } }],
    },
    { type: 'branch_policy' },
  ],
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
};
const FOR_PREVIEWS = 'repos/owner/app/environments/mac-preview-signing';
const ONLY_MAIN = [{ name: 'main', type: 'branch' }];
const UNAPPROVED = { ...PROTECTED, protection_rules: [{ type: 'branch_policy' }] };
const checks = (context: string) => ({
  type: 'required_status_checks',
  parameters: { required_status_checks: [{ context }] },
});
const CHECKED_MAIN = [{ type: 'pull_request' }, checks('all-checks')];
const V_TAGS = [{ name: 'v*', type: 'tag' }];

/** `applies: false` is a GitHub that accepts the settings but doesn't keep them. */
function fakeGitHub({
  environment = null as object | null,
  policies = [] as object[],
  repoSecrets = '',
  envSecrets = '',
  applies = true,
  main = [] as object[],
} = {}) {
  let state = environment;
  const rules = [...policies];
  return (args: string[], input?: string) => {
    if (args[0] === 'secret') {
      if (args[1] !== 'list') return '';
      return args.includes('--env') ? envSecrets : repoSecrets;
    }
    const path = args.find((a) => a.startsWith('repos/') || a.startsWith('users/'));
    if (path === 'repos/owner/app/rules/branches/main') return JSON.stringify(main);
    if (path === 'users/owner') return JSON.stringify({ id: 7, type: 'User' });
    if (args.includes('PUT')) {
      const body = JSON.parse(input ?? '');
      const reviewers = body.reviewers.map((r: { type: string; id: number }) => ({
        type: r.type,
        reviewer: { id: r.id, login: 'owner' },
      }));
      state = {
        protection_rules: applies ? [{ type: 'required_reviewers', reviewers }] : [],
        deployment_branch_policy: body.deployment_branch_policy,
      };
      return '{}';
    }
    if (args.includes('POST')) {
      rules.push(JSON.parse(input ?? ''));
      return '{}';
    }
    if (!state) throw new Error('gh api exited 1: gh: Not Found (HTTP 404)');
    return JSON.stringify(
      path === ENVIRONMENT || path === FOR_PREVIEWS ? state : { branch_policies: rules },
    );
  };
}

function owner({
  answer = 'store',
  passwords = [PASSWORD, PASSWORD],
  github = fakeGitHub(),
  fail = (_command: string, _args: string[]): boolean => false,
} = {}) {
  const calls: { command: string; args: string[]; input?: string }[] = [];
  const output: string[] = [];
  const typed = [...passwords];
  return {
    calls,
    output,
    secrets: () =>
      calls.filter((c) => c.command === 'gh' && c.args[0] === 'secret' && c.args[1] !== 'list'),
    changes: () =>
      calls.filter((c) => c.command === 'gh' && /PUT|POST|set|delete/.test(c.args.join(' '))),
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
        if (command === 'gh') return github(args, options?.input);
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

  // macOS's LibreSSL creates its files with the umask, OpenSSL 3 on Linux with 0600.
  it('keeps the key private whatever mode openssl creates files with', async () => {
    const me = owner({ answer: 'no' });
    const modes: Record<string, number> = {};
    const run: typeof me.deps.run = (command, args, options) => {
      const flag = args[0] === 'req' ? '-keyout' : '-out';
      const file = args.includes(flag) ? args[args.indexOf(flag) + 1] : '';
      const isNew = file !== '' && !existsSync(file);
      const output = me.deps.run(command, args, options);
      if (file) {
        if (isNew) chmodSync(file, 0o644);
        modes[basename(file)] = statSync(file).mode & 0o777;
        chmodSync(file, 0o644);
      }
      return output;
    };
    await createCertificate({ backup }, { ...me.deps, run });
    expect(modes).toEqual({ 'key.pem': 0o600, 'out.p12': 0o600 });
    expect(statSync(backup).mode & 0o777).toBe(0o600);
  });

  it('keeps the password and key out of arguments, output and temp files', async () => {
    const me = owner();
    await createCertificate({ backup }, me.deps);
    const p12 = readFileSync(backup).toString('base64');
    const visible = JSON.stringify([me.calls.map((c) => c.args), me.output]);
    expect(visible).not.toContain(PASSWORD);
    expect(visible).not.toContain(p12);
    expect(me.secrets().map((c) => [c.args[2], c.input])).toEqual([
      ['MAC_CSC_LINK', p12],
      ['MAC_CSC_KEY_PASSWORD', PASSWORD],
    ]);
    expect(me.calls.some((c) => c.command === 'security')).toBe(false);
    expect(readdirSync(join(dir, 'temp'))).toEqual([]);
  });

  it('stores nothing without the explicit answer', async () => {
    const me = owner({ answer: 'y' });
    await createCertificate({ backup }, me.deps);
    expect(me.changes()).toEqual([]);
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
    expect(me.output.join('\n')).toMatch(/environment "mac-signing"/);
    expect(me.calls).toEqual([]);
    expect(existsSync(backup) || existsSync(signingFile)).toBe(false);
  });

  it('refuses to replace existing secrets', async () => {
    const me = owner({ github: fakeGitHub({ envSecrets: 'MAC_CSC_LINK\t2026-01-01\n' }) });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/MAC_CSC_LINK/);
    expect(me.secrets()).toEqual([]);
  });

  it('protects the environment before any secret, and says so before asking', async () => {
    const me = owner();
    await createCertificate({ backup }, me.deps);
    const [put, post, ...secrets] = me.changes();
    expect(put.args).toEqual(['api', '--method', 'PUT', ENVIRONMENT, '--input', '-']);
    expect(JSON.parse(put.input ?? '')).toEqual({
      reviewers: [{ type: 'User', id: 7 }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    });
    expect(post.args[3]).toBe(`${ENVIRONMENT}/deployment-branch-policies`);
    expect(JSON.parse(post.input ?? '')).toEqual({ name: 'v*', type: 'tag' });
    expect(secrets).toHaveLength(2);
    for (const { args } of secrets) expect(args.join(' ')).toContain('--env mac-signing');

    const asked = me.output.findIndex((line) => line.includes('Type "store"'));
    const before = me.output.slice(0, asked).join('\n');
    expect(before).toMatch(/environment "mac-signing"/);
    expect(before).toMatch(/approve/);
    expect(before).toMatch(/v\*/);
  });

  it('reuses a protected environment without changing it', async () => {
    const me = owner({ github: fakeGitHub({ environment: PROTECTED, policies: V_TAGS }) });
    await createCertificate({ backup }, me.deps);
    expect(me.changes()).toHaveLength(2);
    expect(me.secrets()).toHaveLength(2);
  });

  const reviewer = (login: string) => ({
    ...PROTECTED,
    protection_rules: [
      { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { id: 8, login } }] },
    ],
  });
  it.each([
    ['no reviewer', { ...PROTECTED, protection_rules: [] }, V_TAGS],
    ['another reviewer', reviewer('stranger'), V_TAGS],
    ['any branch', { ...PROTECTED, deployment_branch_policy: null }, V_TAGS],
    ['an extra branch', PROTECTED, [...V_TAGS, { name: 'main', type: 'branch' }]],
    ['branches named v*', PROTECTED, [{ name: 'v*', type: 'branch' }]],
  ])('stores nothing in an environment that allows %s', async (_, environment, policies) => {
    const me = owner({ github: fakeGitHub({ environment, policies }) });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/mac-signing/);
    expect(me.changes()).toEqual([]);
  });

  it('stores nothing when the new protection does not read back', async () => {
    const me = owner({ github: fakeGitHub({ applies: false }) });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/approve/);
    expect(me.secrets()).toEqual([]);
  });

  it('refuses while the repository itself holds such a secret', async () => {
    const me = owner({ github: fakeGitHub({ repoSecrets: 'MAC_CSC_LINK\t2026\n' }) });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/every workflow/);
    expect(me.changes()).toEqual([]);
  });

  it('takes the first secret back when the second cannot be stored', async () => {
    const me = owner({ fail: (c, args) => c === 'gh' && args[2] === 'MAC_CSC_KEY_PASSWORD' });
    await expect(createCertificate({ backup }, me.deps)).rejects.toThrow(/gh failed/);
    expect(me.secrets().at(-1)?.args.slice(0, 3)).toEqual(['secret', 'delete', 'MAC_CSC_LINK']);
  });

  it('stores an existing backup later, but only the recorded certificate', async () => {
    await createCertificate({ backup }, owner({ answer: 'no' }).deps);
    const later = owner({ passwords: [PASSWORD] });
    await storeSecrets({ backup }, later.deps);
    expect(later.secrets()).toHaveLength(2);

    const throwaway = join(dir, 'test.p12');
    createThrowaway({ out: throwaway }, owner().deps);
    const { password } = JSON.parse(readFileSync(`${throwaway}.json`, 'utf8'));
    const wrong = owner({ passwords: [password] });
    await expect(storeSecrets({ backup: throwaway }, wrong.deps)).rejects.toThrow(/mac-signing/);
    expect(wrong.secrets()).toEqual([]);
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
    expect(me.secrets()).toEqual([]);
    expect(() => createThrowaway({ out }, me.deps)).toThrow(/already exists/);
  });
});

describe('the certificate for Previews', () => {
  const store = async (github: ReturnType<typeof fakeGitHub>) => {
    await createCertificate({ backup }, owner({ answer: 'no' }).deps);
    const me = owner({ passwords: [PASSWORD], github });
    return { me, stored: storeSecrets({ backup, previews: true }, me.deps) };
  };

  it('goes to a place of its own that only main can use, and says that nobody approves', async () => {
    const { me, stored } = await store(fakeGitHub({ main: CHECKED_MAIN }));
    await stored;
    const [put, post, ...secrets] = me.changes();
    expect(put.args[3]).toBe(FOR_PREVIEWS);
    expect(JSON.parse(put.input ?? '')).toEqual({
      reviewers: [],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    });
    expect(JSON.parse(post.input ?? '')).toEqual({ name: 'main', type: 'branch' });
    expect(secrets).toHaveLength(2);
    for (const { args } of secrets) expect(args.join(' ')).toContain('--env mac-preview-signing');
    expect(me.output.join('\n')).toMatch(/wait for nobody/);
  });

  it.each([
    ['has no rules', []],
    ['needs no pull request', [checks('all-checks')]],
    ['needs no check', [{ type: 'pull_request' }]],
    ['needs only another check', [{ type: 'pull_request' }, checks('verify')]],
  ])('is not stored while main %s', async (_, main) => {
    const { me, stored } = await store(fakeGitHub({ main }));
    await expect(stored).rejects.toThrow(/main of owner\/app doesn't require/);
    expect(me.changes()).toEqual([]);
  });

  it('is not stored where another branch can use it', async () => {
    const policies = [...ONLY_MAIN, { name: '*', type: 'branch' }];
    const { me, stored } = await store(
      fakeGitHub({ main: CHECKED_MAIN, environment: UNAPPROVED, policies }),
    );
    await expect(stored).rejects.toThrow(/only the branch main/);
    expect(me.changes()).toEqual([]);
  });

  it('is not used any more once main lost its protection', () => {
    writeFileSync(signingFile, '{}');
    const ready = (main: object[]) => {
      const github = fakeGitHub({ main, environment: UNAPPROVED, policies: ONLY_MAIN });
      return releaseReadiness({
        repo: 'owner/app',
        signingFile,
        run: (_, args, o) => github(args, o?.input),
        place: PREVIEWS,
      });
    };
    expect(ready(CHECKED_MAIN)).toEqual({ ready: true });
    expect(() => ready([])).toThrow(/doesn't require/);
  });
});

describe('Mac release readiness', () => {
  const ready = (github: ReturnType<typeof fakeGitHub>) =>
    releaseReadiness({
      repo: 'owner/app',
      signingFile,
      run: (_, args, o) => github(args, o?.input),
    });

  it('is not ready, without an error, before the owner has set up signing', () => {
    const github = fakeGitHub({ environment: PROTECTED, policies: V_TAGS });
    expect(ready(github)).toMatchObject({
      ready: false,
      reason: expect.stringMatching(/mac-signing\.json/),
    });
    writeFileSync(signingFile, '{}');
    expect(ready(fakeGitHub())).toMatchObject({
      ready: false,
      reason: expect.stringMatching(/environment/),
    });
    expect(ready(github)).toMatchObject({ ready: true });
  });

  it('fails on an environment without its protection', () => {
    writeFileSync(signingFile, '{}');
    const open = fakeGitHub({ environment: { protection_rules: [] } });
    expect(() => ready(open)).toThrow(/approve/);
  });

  it('does not take a GitHub failure for a missing environment', () => {
    writeFileSync(signingFile, '{}');
    const down = () => {
      throw new Error('gh api exited 1: HTTP 502');
    };
    expect(() => ready(down)).toThrow(/502/);
  });
});
