import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import pins from '../../build/runtime-pins.json';
import {
  createAgentProbe,
  createBootstrapper,
  createRuntimeEndpointProbe,
  machineMetaOf,
} from '../../server/network/bootstrap';
import type { SshExecOptions, SshExecResult } from '../../server/network/ssh-exec';
import { HC_PINNED_VERSION } from '../../src/contracts/hc';
import { LINK_PROTOCOL } from '../../src/contracts/link-protocol';
import { FAMILY_PROBE } from '../../src/network/remote-scripts';

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

// The bootstrap runs against a fake exec that decodes each RemoteCommand the real builders made.
// Decoding is what makes these tests exact: the fake sees the same scripts and base64 values a
// remote shell would, and answers as the remote would.

const created: string[] = [];
afterEach(() => {
  for (const d of created.splice(0)) rmSync(d, { recursive: true, force: true });
});

function scratch(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'bootstrap-test-'));
  created.push(d);
  return d;
}

/** The shell words of a POSIX-quoted line: single quotes, with '\'' as an escaped quote. */
function words(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inWord = false;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      cur += text.slice(i + 1, close);
      inWord = true;
      i = close + 1;
    } else if (c === '\\') {
      cur += text[i + 1];
      inWord = true;
      i += 2;
    } else if (c === ' ') {
      if (inWord) out.push(cur);
      cur = '';
      inWord = false;
      i += 1;
    } else {
      cur += c;
      inWord = true;
      i += 1;
    }
  }
  if (inWord) out.push(cur);
  return out;
}

type Kind =
  | 'family'
  | 'probe'
  | 'download'
  | 'receiveFile'
  | 'receiveTree'
  | 'finalize'
  | 'copyNode'
  | 'ensure'
  | 'unknown';

interface Decoded {
  kind: Kind;
  /** The decoded base64 values, in order. */
  values: string[];
  script: string;
}

function decode(command: string): Decoded {
  const b64 = (v: string) => Buffer.from(v, 'base64').toString('utf8');
  if (command === FAMILY_PROBE) return { kind: 'family', values: [], script: command };
  const ps = command.startsWith('powershell ');
  if (ps) {
    const script = Buffer.from(command.split('-EncodedCommand ')[1] ?? '', 'base64').toString(
      'utf16le',
    );
    const values = [...script.matchAll(/'([A-Za-z0-9+/=]+)'/g)].map((m) => b64(m[1] ?? ''));
    const kind: Kind = script.includes('Copy-Item -LiteralPath $src')
      ? 'copyNode'
      : script.includes('Invoke-WebRequest')
        ? 'download'
        : script.includes('$manText')
          ? 'receiveTree'
          : script.includes('$path = Arg 0')
            ? 'receiveFile'
            : script.includes('Move-Item -LiteralPath $tmp')
              ? 'finalize'
              : script.includes('--ensure-server')
                ? 'ensure'
                : script.includes('Get-ChildItem')
                  ? 'probe'
                  : 'unknown';
    return { kind, values, script };
  }
  const t = words(command);
  const script = t[2] ?? '';
  const values = t.slice(4).map(b64);
  const kind: Kind = script.includes('KillUserProcesses')
    ? 'probe'
    : script.includes('cp "$SRC" "$TMP/$NAME"')
      ? 'copyNode'
      : script.includes('CONDUIT_RENAMES')
        ? 'download'
        : script.includes('CONDUIT_MANIFEST')
          ? 'receiveTree'
          : script.includes('cat > "$P.part"')
            ? 'receiveFile'
            : script.includes('mv "$TMP" "$FINAL"')
              ? 'finalize'
              : script.includes('--ensure-server')
                ? 'ensure'
                : 'unknown';
  return { kind, values, script };
}

const ok = (stdout = ''): SshExecResult => ({ code: 0, stdout, stderr: '', failure: null });
const result = (line: unknown): SshExecResult => ok(`CONDUIT_RESULT ${JSON.stringify(line)}\n`);
const sshFail: SshExecResult = {
  code: null,
  stdout: '',
  stderr: '',
  failure: { code: 'ssh_unreachable', detail: 'Connection timed out' },
};

interface Probe {
  os?: 'linux' | 'windows' | 'macos' | 'other';
  mac?: { desktopProfile: boolean; guiLogin: boolean };
  arch?: 'x64' | 'arm64' | 'other';
  installed?: string[];
  agents?: string[];
  recorded?: { version: string; linkMajor: number } | null;
  userData?: string;
  linger?: boolean | null;
  kup?: boolean | null;
}

function probeLine(p: Probe = {}): SshExecResult {
  return result({
    ok: true,
    os: p.os ?? 'linux',
    mac: p.mac,
    arch: p.arch ?? 'x64',
    home: '/home/u',
    userData: p.userData ?? '/home/u/.config/conduit',
    freeBytes: 10 ** 12,
    kup: p.kup ?? false,
    linger: p.linger ?? false,
    systemdRun: true,
    installed: p.installed ?? [],
    recorded: p.recorded ?? null,
    agents: p.agents ?? [],
  });
}

interface Fixture {
  root: string;
  nodeExe: string;
  serverDir: string;
  hcExe: string;
  shimFile: string;
}

function fixture(): Fixture {
  const root = scratch();
  const serverDir = path.join(root, 'server');
  mkdirSync(path.join(serverDir, 'lib'), { recursive: true });
  writeFileSync(path.join(serverDir, 'main.js'), 'console.log(1)\n');
  writeFileSync(path.join(serverDir, 'lib', 'x.js'), 'module.exports = 2\n');
  const nodeExe = path.join(root, 'node');
  writeFileSync(nodeExe, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3]));
  const hcExe = path.join(root, 'conduit-hc');
  writeFileSync(hcExe, 'hc');
  const shimFile = path.join(root, 'conduit-mcp-shim.cjs');
  writeFileSync(shimFile, 'shim');
  return { root, nodeExe, serverDir, hcExe, shimFile };
}

interface Script {
  /** Answers per kind; a function gets the call, so a test can branch on values. */
  answer(kind: Kind, call: { d: Decoded; stdin?: Buffer }, probe: Probe): SshExecResult;
  /** Overrides the probe answer; defaults to probeLine(probe). */
  probe?: Probe;
}

function remote(script: Script) {
  const calls: { kind: Kind; d: Decoded; stdin?: Buffer; target: string; command: string }[] = [];
  const exec = (o: SshExecOptions): Promise<SshExecResult> => {
    const command = o.command.command;
    const d = decode(command);
    calls.push({
      kind: d.kind,
      d,
      stdin: o.stdin as Buffer | undefined,
      target: o.target,
      command,
    });
    const probe = script.probe ?? {};
    // sh does not expand %OS%, so its family line keeps the literal text (decision 1).
    if (d.kind === 'family') {
      // PowerShell expands $PSHOME, so its line carries a path after the sh line (decision 1).
      const line =
        probe.os === 'windows'
          ? 'CONDUIT_FAMILY_2_%OS%_C:\\Program Files\\PowerShell\\7'
          : 'CONDUIT_FAMILY_2_%OS%_';
      return Promise.resolve(ok(`${line}\n`));
    }
    if (d.kind === 'probe') return Promise.resolve(probeLine(probe));
    return Promise.resolve(
      script.answer(d.kind, { d, stdin: o.stdin as Buffer | undefined }, probe),
    );
  };
  return { exec, calls };
}

/** Pins whose binSha256 is the fixture's own bytes, so a push is checked against what A holds. */
function fixturePins(f: Fixture, over: { noNodeBinSha?: boolean; noHcBinSha?: boolean } = {}) {
  const binary = (name: string, binSha: string | undefined) => ({
    url: `https://example.invalid/${name}.tar.gz`,
    sha256: 'a'.repeat(64),
    dest: name,
    archive: 'tar.gz',
    stripComponents: 0,
    rename: { [name]: name },
    ...(binSha === undefined ? {} : { binSha256: binSha }),
  });
  const node = readFileSync(f.nodeExe);
  const hc = readFileSync(f.hcExe);
  const linux = {
    node: binary('node', over.noNodeBinSha ? undefined : sha256(node)),
    hc: binary('conduit-hc', over.noHcBinSha ? undefined : sha256(hc)),
  };
  return { 'linux-x64': linux, 'win32-x64': linux, 'darwin-arm64': pins['darwin-arm64'] };
}

function bootstrapper(
  f: Fixture,
  exec: (o: SshExecOptions) => Promise<SshExecResult>,
  over: Partial<{
    local: {
      version: string;
      linkMajor: number;
      platform: 'linux' | 'win32' | 'other';
      arch: 'x64' | 'other';
    };
    noDownload: boolean;
    nodeExe: string | null;
    realPins: boolean;
    pins: ReturnType<typeof fixturePins>;
  }> = {},
) {
  return createBootstrapper({
    ...(over.realPins ? {} : { pins: over.pins ?? fixturePins(f) }),
    local: over.local ?? {
      version: '1.2.3',
      linkMajor: LINK_PROTOCOL.major,
      platform: 'linux',
      arch: 'x64',
    },
    runtime: {
      nodeExe: over.nodeExe === undefined ? f.nodeExe : over.nodeExe,
      serverDir: f.serverDir,
      hcExe: f.hcExe,
      shimFile: f.shimFile,
    },
    ssh: { sshPath: 'ssh', controlDir: scratch() },
    noDownload: over.noDownload ?? false,
    exec,
  });
}

const TARGET = 'vm';
const ENSURE_OK = result({ ok: true, state: 'up', version: '1.2.3', survivesLogout: true });

const happy: Script = {
  answer(kind) {
    if (kind === 'ensure') return ENSURE_OK;
    return result({ ok: true });
  },
};

describe('macOS bootstrap', () => {
  const profile = '/Users/u/Library/Application Support/conduit';
  const mac: Probe = {
    os: 'macos',
    arch: 'arm64',
    userData: profile,
    mac: { desktopProfile: false, guiLogin: false },
  };
  const desktop: Probe = { ...mac, mac: { desktopProfile: true, guiLogin: true } };
  const older = { version: '1.2.2', linkMajor: LINK_PROTOCOL.major };

  it('a Mac downloads the darwin-arm64 pins', async () => {
    const r = remote({ ...happy, probe: mac });
    const outcome = await bootstrapper(fixture(), r.exec)(TARGET);
    expect(outcome).toMatchObject({
      ok: true,
      summary: { os: 'macos', arch: 'arm64', installed: true },
    });
    const urls = r.calls
      .filter((c) => c.kind === 'download')
      .map((c) => c.d.values[2]?.split('\n')[0]);
    expect(urls).toEqual([
      expect.stringMatching(/herdr-core-macos-aarch64\.tar\.gz$/),
      expect.stringMatching(/darwin-arm64\.tar\.gz$/),
    ]);
  });

  it('paths with a space reach ensure and the endpoint whole', async () => {
    const r = remote({ ...happy, probe: mac });
    const outcome = await bootstrapper(fixture(), r.exec)(TARGET);
    const mainJs = `${profile}/runtime/1.2.3/server/main.js`;
    expect(outcome).toMatchObject({ ok: true, ssh: { userData: profile, mainJs } });
    expect(r.calls.find((c) => c.kind === 'ensure')?.d.values.slice(1, 3)).toEqual([
      mainJs,
      profile,
    ]);
  });

  it.each(['1.2.2', '1.2.3'])('a Mac whose app is running %s copies nothing', async (version) => {
    const r = remote({
      probe: {
        ...desktop,
        recorded: { version, linkMajor: LINK_PROTOCOL.major },
        installed: [version],
      },
      answer: () => result({ ok: true, version }),
    });
    const outcome = await bootstrapper(fixture(), r.exec)(TARGET);
    expect(outcome).toMatchObject({
      ok: true,
      summary: { reused: true, upgraded: false, version },
      ssh: { mainJs: `${profile}/runtime/${version}/server/main.js` },
    });
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe', 'ensure']);
  });

  it('a failed download on a Mac is install_failed download and nothing is pushed', async () => {
    const r = remote({
      probe: mac,
      answer: () => result({ ok: false, step: 'download', detail: 'unavailable' }),
    });
    const outcome = await bootstrapper(fixture(), r.exec)(TARGET);
    expect(outcome).toEqual({
      ok: false,
      error: {
        code: 'install_failed',
        step: 'download',
        detail:
          'unavailable; the pin has no binSha256, so this controller will not push the binary (fail closed)',
      },
    });
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe', 'download']);
  });

  it.each([null, older])(
    'refuses all install steps for a desktop without the recorded runtime (%j)',
    async (recorded) => {
      const installed = recorded === null ? [older.version] : ['1.2.3'];
      const r = remote({ ...happy, probe: { ...desktop, installed, recorded } });
      const outcome = await bootstrapper(fixture(), r.exec)(TARGET);
      expect(outcome).toEqual({ ok: false, error: { code: 'remote_app_closed' } });
      expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe']);
    },
  );
});

describe('reconnect runtime probe', () => {
  const userData = '/Users/u/Library/Application Support/conduit';
  const stale = {
    target: 'mac',
    userData,
    node: `${userData}/runtime/1.2.1/node`,
    mainJs: `${userData}/runtime/1.2.1/server/main.js`,
  };
  const probe: Probe = {
    os: 'macos',
    arch: 'arm64',
    userData,
    mac: { desktopProfile: true, guiLogin: true },
    installed: ['1.2.3'],
    recorded: { version: '1.2.3', linkMajor: LINK_PROTOCOL.major },
  };
  const check = (over: Probe = {}, endpoint = stale) => {
    const r = remote({ ...happy, probe: { ...probe, ...over } });
    const run = createRuntimeEndpointProbe({
      ssh: { sshPath: 'ssh', controlDir: '/tmp' },
      exec: r.exec,
    });
    return { value: run(endpoint), calls: r.calls };
  };

  it('finds the recorded, installed runtime after the saved version directory is removed', async () => {
    const { value, calls } = check();
    expect(await value).toEqual({
      ...stale,
      node: `${userData}/runtime/1.2.3/node`,
      mainJs: `${userData}/runtime/1.2.3/server/main.js`,
    });
    expect(calls.map((c) => c.kind)).toEqual(['family', 'probe']);
  });

  it.each([
    { installed: ['1.2.1', '1.2.3'] },
    { installed: [] },
    { recorded: null },
    { recorded: { version: '1.2.3', linkMajor: LINK_PROTOCOL.major + 1 } },
    { userData: '/Users/other/Library/Application Support/conduit' },
  ])('does not infer a replacement from %j', async (over) => {
    expect(await check(over).value).toBeNull();
  });

  it('does not replace a path outside the managed runtime layout', async () => {
    expect(await check({}, { ...stale, node: '/usr/local/bin/node' }).value).toBeNull();
  });
});

describe('bootstrap: the agent re-probe', () => {
  const SSH = { sshPath: 'ssh', controlDir: '/home/u/.config/conduit/ssh' };

  it('reads the CLIs the probe lists, and runs only the family and probe steps', async () => {
    const r = remote({
      answer: () => {
        throw new Error('the re-probe must not run an install step');
      },
      probe: { agents: ['claude', 'opencode'] },
    });
    const probe = createAgentProbe({ ssh: SSH, exec: r.exec });
    expect(await probe(TARGET)).toEqual({ ok: true, agents: ['claude', 'opencode'] });
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe']);
    expect(r.calls.every((c) => c.target === TARGET)).toBe(true);
  });

  it('reports the ssh failure that stopped the family step, as its detail', async () => {
    const probe = createAgentProbe({
      ssh: SSH,
      exec: () =>
        Promise.resolve({
          code: 255,
          stdout: '',
          stderr: '',
          failure: { code: 'ssh_unreachable', detail: 'Connection timed out' },
        }),
    });
    expect(await probe(TARGET)).toEqual({ ok: false, detail: 'Connection timed out' });
  });
});

describe('bootstrap: install on a fresh remote', () => {
  it('runs the fixed steps in order and returns the endpoint and summary', async () => {
    const f = fixture();
    const r = remote(happy);
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toEqual([
      'family',
      'probe',
      'download', // hc, into conduit-hc/<hcVersion>.tmp
      'finalize', // hc is finalized first
      'download', // node, into <ver>.tmp
      'receiveTree', // server, into <ver>.tmp/server
      'receiveTree', // the shim's one pushed file, into shim.tmp
      'copyNode', // node copied on B from <ver>.tmp, never pushed for the shim
      'finalize', // the shim dir
      'finalize', // <ver>.tmp -> <ver>, last
      'ensure',
    ]);
    expect(outcome).toEqual({
      ok: true,
      ssh: {
        target: TARGET,
        node: '/home/u/.config/conduit/runtime/1.2.3/node',
        mainJs: '/home/u/.config/conduit/runtime/1.2.3/server/main.js',
        userData: '/home/u/.config/conduit',
      },
      summary: {
        os: 'linux',
        arch: 'x64',
        installed: true,
        upgraded: false,
        reused: false,
        survivesLogout: true,
        version: '1.2.3',
        agents: [],
      },
    });
  });

  // The machine's agents are what the probe found on it, so the pinned record can show them.
  it('the summary carries the agent CLIs the probe found on the remote', async () => {
    const f = fixture();
    const r = remote({ ...happy, probe: { agents: ['claude', 'codex'] } });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome.ok && outcome.summary.agents).toEqual(['claude', 'codex']);
  });

  // A pinned machine is written as a full machine, enabled, with what this bootstrap measured.
  it('machineMetaOf writes the summary as an enabled full machine', async () => {
    const f = fixture();
    const outcome = await bootstrapper(f, remote(happy).exec)(TARGET);
    if (!outcome.ok) throw new Error('bootstrap failed');
    expect(machineMetaOf({ ...outcome.summary, agents: ['claude'] })).toEqual({
      os: 'linux',
      arch: 'x64',
      version: '1.2.3',
      mode: 'full',
      agents: ['claude'],
      enabled: true,
      survivesLogout: true,
    });
  });

  it('stages node in <ver>.tmp and hc in conduit-hc/<hcVersion>.tmp, never the final dirs', async () => {
    const f = fixture();
    const r = remote(happy);
    await bootstrapper(f, r.exec)(TARGET);
    const downloads = r.calls.filter((c) => c.kind === 'download');
    expect(downloads[0]?.d.values[0]).toBe(
      `/home/u/.config/conduit/runtime/conduit-hc/${HC_PINNED_VERSION}.tmp`,
    );
    expect(downloads[1]?.d.values[0]).toBe('/home/u/.config/conduit/runtime/1.2.3.tmp');
  });

  it('never asks the remote to fetch a local path (allowLocal stays 0)', async () => {
    const f = fixture();
    const r = remote(happy);
    await bootstrapper(f, r.exec)(TARGET);
    for (const d of r.calls.filter((c) => c.kind === 'download')) {
      expect(d.d.values).toContain('allowLocal=0');
      expect(d.d.values).not.toContain('allowLocal=1');
    }
  });

  it('builds the pins from build/runtime-pins.json for the remote platform, naming the final files', async () => {
    const f = fixture();
    const r = remote(happy);
    await bootstrapper(f, r.exec, { realPins: true })(TARGET);
    const node =
      r.calls
        .find((c) => c.kind === 'download' && c.d.values.join('\n').includes('nodejs.org'))
        ?.d.values.join('\n') ?? '';
    expect(node).toContain('https://nodejs.org/dist/v24.18.0/node-v24.18.0-linux-x64.tar.gz');
    expect(node).toContain('783130984963db7ba9cbd01089eaf2c2efb055c7c1693c943174b967b3050cb8');
    // The archive yields `node` after its rename, so that is the dest the script checks.
    expect(node).toContain('\nnode\ntar.gz\n1\nbin/node\tnode');
  });

  it('streams the server tree as a tar whose manifest the receive script checks', async () => {
    const f = fixture();
    const r = remote(happy);
    await bootstrapper(f, r.exec)(TARGET);
    const tree = r.calls.find((c) => c.kind === 'receiveTree');
    expect(tree?.stdin).toBeInstanceOf(Buffer);
    const manifest = tree?.d.values[1] ?? '';
    expect(manifest.split('\n').map((l) => l.split('\t')[2])).toEqual(
      expect.arrayContaining(['main.js', 'lib/x.js']),
    );
    expect(manifest).toContain(sha256(Buffer.from('console.log(1)\n')));
  });
});

describe('bootstrap: push fallback', () => {
  it('pushes node over stdin when its download fails and the platforms match', async () => {
    const f = fixture();
    const script: Script = {
      answer(kind, call) {
        if (kind === 'download' && call.d.values[0]?.endsWith('1.2.3.tmp')) {
          return result({ ok: false, step: 'download', detail: 'could not fetch' });
        }
        if (kind === 'ensure') return ENSURE_OK;
        return result({ ok: true });
      },
    };
    const r = remote(script);
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome.ok).toBe(true);
    const push = r.calls.find((c) => c.kind === 'receiveFile');
    expect(push?.d.values[0]).toBe('/home/u/.config/conduit/runtime/1.2.3.tmp/node');
    expect(push?.stdin?.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3]))).toBe(true);
  });

  it('reports install_failed download, with no push, when the platforms differ', async () => {
    const f = fixture();
    const script: Script = {
      answer(kind, call) {
        if (kind === 'download' && call.d.values[0]?.endsWith('1.2.3.tmp')) {
          return result({ ok: false, step: 'download', detail: 'could not fetch' });
        }
        return result({ ok: true });
      },
    };
    const r = remote(script);
    const outcome = await bootstrapper(f, r.exec, {
      local: { version: '1.2.3', linkMajor: LINK_PROTOCOL.major, platform: 'win32', arch: 'x64' },
    })(TARGET);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? null : outcome.error).toMatchObject({
      code: 'install_failed',
      step: 'download',
    });
    // The hint names the way out (plan decision 7): the remote's own fetch, or a same-OS controller.
    expect(outcome.ok ? '' : JSON.stringify(outcome.error)).toContain('same OS');
    expect(r.calls.some((c) => c.kind === 'receiveFile')).toBe(false);
  });

  it('forces the push path when noDownload is set, and checks the bytes it sent', async () => {
    const f = fixture();
    const r = remote(happy);
    await bootstrapper(f, r.exec, { noDownload: true })(TARGET);
    expect(r.calls.some((c) => c.kind === 'download')).toBe(false);
    expect(r.calls.filter((c) => c.kind === 'receiveFile').length).toBe(2);
  });

  it('does not fall back on a checksum failure: the download is not retried by push', async () => {
    const f = fixture();
    const script: Script = {
      answer(kind, call) {
        if (kind === 'download' && call.d.values[0]?.endsWith('1.2.3.tmp')) {
          return result({ ok: false, step: 'checksum', detail: 'sha256 mismatch' });
        }
        return result({ ok: true });
      },
    };
    const r = remote(script);
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome).toEqual({
      ok: false,
      error: { code: 'install_failed', step: 'checksum', detail: 'sha256 mismatch' },
    });
    expect(r.calls.some((c) => c.kind === 'receiveFile')).toBe(false);
  });
});

describe('bootstrap: decision flow', () => {
  it('attaches to an equal running server: probe and ensure only, nothing copied', async () => {
    const f = fixture();
    const r = remote({
      probe: {
        recorded: { version: '1.2.3', linkMajor: LINK_PROTOCOL.major },
        installed: ['1.2.3'],
      },
      answer: (kind) => (kind === 'ensure' ? ENSURE_OK : result({ ok: true })),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe', 'ensure']);
    expect(outcome.ok && outcome.summary).toMatchObject({ installed: false, reused: true });
  });

  it('attaches to a newer same-major server and never downgrades it', async () => {
    const f = fixture();
    const r = remote({
      probe: {
        recorded: { version: '9.9.9', linkMajor: LINK_PROTOCOL.major },
        installed: ['9.9.9'],
      },
      answer: (kind) =>
        kind === 'ensure'
          ? result({ ok: true, state: 'up', version: '9.9.9', survivesLogout: false })
          : result({ ok: true }),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe', 'ensure']);
    expect(outcome.ok && outcome.summary).toMatchObject({
      reused: true,
      version: '9.9.9',
      survivesLogout: false,
    });
  });

  it('upgrades an older same-major server: a copy, then ensure restarts it', async () => {
    const f = fixture();
    const r = remote({
      probe: { recorded: { version: '1.0.0', linkMajor: LINK_PROTOCOL.major } },
      answer: (kind) => (kind === 'ensure' ? ENSURE_OK : result({ ok: true })),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toContain('receiveTree');
    expect(outcome.ok && outcome.summary).toMatchObject({ upgraded: true, installed: false });
  });

  it('refuses another link major as peer_incompatible, with nothing copied', async () => {
    const f = fixture();
    const r = remote({
      probe: { recorded: { version: '3.0.0', linkMajor: LINK_PROTOCOL.major + 1 } },
      answer: () => result({ ok: true }),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome).toEqual({
      ok: false,
      error: { code: 'peer_incompatible', remote: '3.0.0' },
    });
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe']);
  });

  it('refuses an arm64 remote as remote_unsupported, before anything runs there', async () => {
    const f = fixture();
    const r = remote({ probe: { arch: 'arm64' }, answer: () => result({ ok: true }) });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome).toEqual({
      ok: false,
      error: { code: 'remote_unsupported', os: 'linux', arch: 'arm64' },
    });
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe']);
  });

  it('skips the copy when the version is already installed but no server runs', async () => {
    const f = fixture();
    const r = remote({
      probe: { installed: ['1.2.3'] },
      answer: (kind) => (kind === 'ensure' ? ENSURE_OK : result({ ok: true })),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe', 'ensure']);
    expect(outcome.ok && outcome.summary).toMatchObject({ reused: true, installed: false });
  });

  it('gives ensure the --shim-dir and the survival the probe decided', async () => {
    const f = fixture();
    const r = remote({ probe: { linger: false, kup: false }, answer: () => ENSURE_OK });
    await bootstrapper(f, r.exec)(TARGET);
    const ensure = r.calls.find((c) => c.kind === 'ensure');
    expect(ensure?.d.values).toEqual([
      '/home/u/.config/conduit/runtime/1.2.3/node',
      '/home/u/.config/conduit/runtime/1.2.3/server/main.js',
      '/home/u/.config/conduit',
      'plain',
      'yes',
      '/home/u/.config/conduit/runtime/shim',
    ]);
  });
});

describe('bootstrap: failures', () => {
  it('maps a failed remote script to install_failed with its own step and detail', async () => {
    const f = fixture();
    const r = remote({
      answer: (kind) =>
        kind === 'receiveTree'
          ? result({ ok: false, step: 'unpack', detail: 'tar could not unpack the stream' })
          : result({ ok: true }),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome).toEqual({
      ok: false,
      error: { code: 'install_failed', step: 'unpack', detail: 'tar could not unpack the stream' },
    });
  });

  it('returns the ssh failure when a step never reaches its result line', async () => {
    const f = fixture();
    const r = remote({ answer: (kind) => (kind === 'download' ? sshFail : result({ ok: true })) });
    const outcome = await bootstrapper(f, r.exec, { noDownload: false })(TARGET);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? null : outcome.error).toEqual({
      code: 'ssh_unreachable',
      detail: 'Connection timed out',
    });
  });

  it('shares one run between concurrent calls for one target', async () => {
    const f = fixture();
    const r = remote(happy);
    const bootstrap = bootstrapper(f, r.exec);
    const [a, b] = await Promise.all([bootstrap(TARGET), bootstrap(TARGET)]);
    expect(a).toBe(b);
    expect(r.calls.filter((c) => c.kind === 'family').length).toBe(1);
  });

  it('after an interrupted install, the next run restages from scratch and cleans the tmp', async () => {
    const f = fixture();
    let interrupt = true;
    const r = remote({
      answer: (kind) => {
        if (kind === 'receiveTree' && interrupt) {
          interrupt = false;
          return sshFail;
        }
        return kind === 'ensure' ? ENSURE_OK : result({ ok: true });
      },
    });
    const bootstrap = bootstrapper(f, r.exec);
    const first = await bootstrap(TARGET);
    expect(first.ok).toBe(false);
    // The node download is the first write of a run, and its script removes <ver>.tmp first.
    const again = await bootstrap(TARGET);
    expect(again.ok).toBe(true);
    const stagings = r.calls.filter((c) => c.kind === 'download').map((c) => c.d.values[0]);
    // Each run downloads hc then node; the second run restages both from scratch.
    expect(stagings).toEqual([
      `/home/u/.config/conduit/runtime/conduit-hc/${HC_PINNED_VERSION}.tmp`,
      '/home/u/.config/conduit/runtime/1.2.3.tmp',
      `/home/u/.config/conduit/runtime/conduit-hc/${HC_PINNED_VERSION}.tmp`,
      '/home/u/.config/conduit/runtime/1.2.3.tmp',
    ]);
  });
});

describe('bootstrap: the pins', () => {
  it('reads the win32 node pin as the exe itself, with no archive', async () => {
    const f = fixture();
    const r = remote({
      probe: { os: 'windows' },
      answer: (kind) => (kind === 'ensure' ? ENSURE_OK : result({ ok: true })),
    });
    await bootstrapper(f, r.exec, { realPins: true })(TARGET);
    const node = r.calls.find(
      (c) => c.kind === 'download' && c.d.values.join('\n').includes('node.exe'),
    );
    expect(node?.command.startsWith('powershell ')).toBe(true);
    expect(node?.d.script).toContain('Invoke-WebRequest');
    expect(node?.d.values.join('\n')).toContain('node.exe');
  });
});

describe('bootstrap: the pinned hc', () => {
  it('lands hc in the directory the layout names for the pinned version', () => {
    // The pins' hc version and the directory the install and ensure both use must agree.
    expect(pins['linux-x64'].hc.version).toBe(HC_PINNED_VERSION);
    expect(pins['win32-x64'].hc.version).toBe(HC_PINNED_VERSION);
  });
});

describe('bootstrap: attach without a runtime dir for the recorded version', () => {
  it('installs the local version anyway, so ensure has a node and main.js to run', async () => {
    const f = fixture();
    const r = remote({
      probe: { recorded: { version: '9.9.9', linkMajor: LINK_PROTOCOL.major }, installed: [] },
      answer: (kind) =>
        kind === 'ensure'
          ? result({ ok: true, state: 'up', version: '9.9.9', survivesLogout: false })
          : result({ ok: true }),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toContain('receiveTree');
    const ensure = r.calls.find((c) => c.kind === 'ensure');
    // The local version's node and main.js: ensure then sees the newer 9.9.9 and does not downgrade.
    expect(ensure?.d.values[0]).toBe('/home/u/.config/conduit/runtime/1.2.3/node');
    expect(ensure?.d.values[1]).toBe('/home/u/.config/conduit/runtime/1.2.3/server/main.js');
    expect(outcome.ok && outcome.summary).toMatchObject({
      installed: true,
      reused: false,
      version: '9.9.9',
    });
  });
});

describe('bootstrap: the shim and its node', () => {
  it('pushes only the shim file, and copies node on B from the version just installed', async () => {
    const f = fixture();
    const r = remote(happy);
    await bootstrapper(f, r.exec)(TARGET);
    const shimTree = r.calls.filter((c) => c.kind === 'receiveTree').at(-1);
    const names = (shimTree?.d.values[1] ?? '').split('\n').map((l) => l.split('\t')[2]);
    expect(names).toEqual(['conduit-mcp-shim.cjs']);
    const copy = r.calls.find((c) => c.kind === 'copyNode');
    expect(copy?.d.values).toEqual([
      '/home/u/.config/conduit/runtime',
      '1.2.3.tmp',
      '/home/u/.config/conduit/runtime/shim',
      'node',
    ]);
  });

  it('a node the shim copies is never pushed as bytes', async () => {
    const f = fixture();
    const r = remote(happy);
    await bootstrapper(f, r.exec)(TARGET);
    const pushedNames = r.calls
      .filter((c) => c.kind === 'receiveTree')
      .flatMap((c) => (c.d.values[1] ?? '').split('\n').map((l) => l.split('\t')[2]));
    expect(pushedNames).not.toContain('node');
  });
});

describe('bootstrap: a push is checked against binSha256, and refused without one', () => {
  it('sends the pin binSha256 as the expected sha of the pushed node', async () => {
    const f = fixture();
    const script: Script = {
      answer(kind, call) {
        if (kind === 'download' && call.d.values[0]?.endsWith('1.2.3.tmp')) {
          return result({ ok: false, step: 'download', detail: 'could not fetch' });
        }
        return kind === 'ensure' ? ENSURE_OK : result({ ok: true });
      },
    };
    const r = remote(script);
    await bootstrapper(f, r.exec)(TARGET);
    const push = r.calls.find((c) => c.kind === 'receiveFile');
    expect(push?.d.values[1]).toBe(sha256(readFileSync(f.nodeExe)));
  });

  it('refuses the push when the pin has no binSha256, failing closed', async () => {
    const f = fixture();
    const script: Script = {
      answer(kind, call) {
        if (kind === 'download' && call.d.values[0]?.endsWith('1.2.3.tmp')) {
          return result({ ok: false, step: 'download', detail: 'could not fetch' });
        }
        return result({ ok: true });
      },
    };
    const r = remote(script);
    const outcome = await bootstrapper(f, r.exec, {
      pins: fixturePins(f, { noNodeBinSha: true }),
    })(TARGET);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? '' : JSON.stringify(outcome.error)).toContain('binSha256');
    expect(r.calls.some((c) => c.kind === 'receiveFile')).toBe(false);
  });
});

// ── stateful remote: what the probe reports is what the last run finalized ──────────────────────

const RUNTIME = '/home/u/.config/conduit/runtime';

/**
 * A remote that keeps its finalized version dirs, as the probe reports them. `fail` may answer any
 * script with a failure; a finalize of a version (not a .tmp) adds it to what the probe sees.
 */
function statefulRemote(fail: (kind: Kind, d: Decoded) => SshExecResult | null) {
  const installed = new Set<string>();
  const calls: { kind: Kind; d: Decoded }[] = [];
  const exec = (o: SshExecOptions): Promise<SshExecResult> => {
    const d = decode(o.command.command);
    calls.push({ kind: d.kind, d });
    if (d.kind === 'family') return Promise.resolve(ok('CONDUIT_FAMILY_2_%OS%_\n'));
    if (d.kind === 'probe') return Promise.resolve(probeLine({ installed: [...installed] }));
    const failure = fail(d.kind, d);
    if (failure) return Promise.resolve(failure);
    if (d.kind === 'finalize' && d.values[0] === RUNTIME && /^[0-9]/.test(d.values[1] ?? '')) {
      installed.add(d.values[1] ?? '');
    }
    if (d.kind === 'ensure') {
      return Promise.resolve(
        result({ ok: true, state: 'up', version: '1.2.3', survivesLogout: true }),
      );
    }
    return Promise.resolve(result({ ok: true }));
  };
  return { exec, calls, installed };
}

const isHcDownload = (kind: Kind, d: Decoded) =>
  kind === 'download' && (d.values[0] ?? '').endsWith(`conduit-hc/${HC_PINNED_VERSION}.tmp`);
const isShimPush = (kind: Kind, d: Decoded) =>
  kind === 'receiveTree' && (d.values[1] ?? '').includes('conduit-mcp-shim.cjs');

describe('bootstrap: a partial install is never counted as installed', () => {
  it('fails at the hc download, leaves no version dir, and the next run installs in full', async () => {
    const f = fixture();
    let hcDown = true;
    const remoteState = statefulRemote((kind, d) =>
      hcDown && isHcDownload(kind, d) ? sshFail : null,
    );
    const bootstrap = bootstrapper(f, remoteState.exec);
    const first = await bootstrap(TARGET);
    expect(first.ok).toBe(false);
    // Nothing is finalized yet: the probe must not count 1.2.3 as installed.
    expect(remoteState.installed.has('1.2.3')).toBe(false);

    hcDown = false;
    const mark = remoteState.calls.length;
    const second = await bootstrap(TARGET);
    const later = remoteState.calls.slice(mark).map((c) => c.kind);
    expect(second.ok).toBe(true);
    expect(second.ok && second.summary).toMatchObject({ installed: true, reused: false });
    // The whole install ran again: node, server tree, hc, shim and its node copy, then ensure.
    expect(later).toEqual([
      'family',
      'probe',
      'download', // hc
      'finalize',
      'download', // node
      'receiveTree', // server
      'receiveTree', // shim file
      'copyNode',
      'finalize', // shim dir
      'finalize', // <ver>
      'ensure',
    ]);
  });

  it('fails at the shim push, leaves no version dir, and the next run installs in full', async () => {
    const f = fixture();
    let shimDown = true;
    const remoteState = statefulRemote((kind, d) =>
      shimDown && isShimPush(kind, d)
        ? result({ ok: false, step: 'unpack', detail: 'tar could not unpack the stream' })
        : null,
    );
    const bootstrap = bootstrapper(f, remoteState.exec);
    const first = await bootstrap(TARGET);
    expect(first.ok).toBe(false);
    expect(remoteState.installed.has('1.2.3')).toBe(false);

    shimDown = false;
    const mark = remoteState.calls.length;
    const second = await bootstrap(TARGET);
    expect(second.ok).toBe(true);
    expect(second.ok && second.summary).toMatchObject({ installed: true });
    const later = remoteState.calls.slice(mark).map((c) => c.kind);
    expect(later).toContain('download');
    expect(later).toContain('copyNode');
    expect(remoteState.installed.has('1.2.3')).toBe(true);
  });
});

describe('bootstrap: the controller checks its own binary before a push', () => {
  it('refuses to push a local node that does not match binSha256: checksum, and no bytes sent', async () => {
    const f = fixture();
    const pins = fixturePins(f);
    // A now holds a different node than the pin names: a wrong CONDUIT_NODE_BINARY, say.
    writeFileSync(f.nodeExe, Buffer.from('not the pinned node'));
    const script: Script = {
      answer(kind, call) {
        if (kind === 'download' && call.d.values[0]?.endsWith('1.2.3.tmp')) {
          return result({ ok: false, step: 'download', detail: 'could not fetch' });
        }
        return result({ ok: true });
      },
    };
    const r = remote(script);
    const outcome = await bootstrapper(f, r.exec, { pins })(TARGET);
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: 'install_failed', step: 'checksum' },
    });
    expect(r.calls.some((c) => c.kind === 'receiveFile')).toBe(false);
  });
});

describe('bootstrap: attach, upgrade and survival branches', () => {
  it('attach with the recorded dir missing and the local version present: no copy, reused', async () => {
    const f = fixture();
    const r = remote({
      probe: {
        recorded: { version: '9.9.9', linkMajor: LINK_PROTOCOL.major },
        installed: ['1.2.3'],
      },
      answer: (kind) => (kind === 'ensure' ? ENSURE_OK : result({ ok: true })),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe', 'ensure']);
    const ensure = r.calls.find((c) => c.kind === 'ensure');
    expect(ensure?.d.values[0]).toBe(`${RUNTIME}/1.2.3/node`);
    expect(outcome.ok && outcome.summary).toMatchObject({ installed: false, reused: true });
  });

  it('kup true with no linger: ensure is told no, and the summary reports no survival', async () => {
    const f = fixture();
    const r = remote({
      probe: { kup: true, linger: false },
      // The remote reports the flag it was given, as the real ensure does.
      answer: (kind, call) =>
        kind === 'ensure'
          ? result({
              ok: true,
              state: 'up',
              version: '1.2.3',
              survivesLogout: call.d.values[4] === 'yes',
            })
          : result({ ok: true }),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    const ensure = r.calls.find((c) => c.kind === 'ensure');
    expect(ensure?.d.values[4]).toBe('no');
    expect(outcome.ok && outcome.summary).toMatchObject({ survivesLogout: false });
  });

  it('the summary takes survival from the ensure result, not the probe: probe off, ensure on', async () => {
    const f = fixture();
    const r = remote({
      probe: { linger: false, kup: true },
      answer: (kind) => (kind === 'ensure' ? ENSURE_OK : result({ ok: true })),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome.ok && outcome.summary).toMatchObject({ survivesLogout: true });
  });

  it('the summary takes survival from the ensure result, not the probe: probe on, ensure off', async () => {
    const f = fixture();
    const r = remote({
      probe: { linger: true },
      answer: (kind) =>
        kind === 'ensure'
          ? result({ ok: true, state: 'up', version: '1.2.3', survivesLogout: false })
          : result({ ok: true }),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(outcome.ok && outcome.summary).toMatchObject({ survivesLogout: false });
  });

  it('an upgrade reports upgraded even when the local version was already installed', async () => {
    const f = fixture();
    const r = remote({
      probe: {
        recorded: { version: '1.0.0', linkMajor: LINK_PROTOCOL.major },
        installed: ['1.2.3'],
      },
      answer: (kind) => (kind === 'ensure' ? ENSURE_OK : result({ ok: true })),
    });
    const outcome = await bootstrapper(f, r.exec)(TARGET);
    expect(r.calls.map((c) => c.kind)).toEqual(['family', 'probe', 'ensure']);
    expect(outcome.ok && outcome.summary).toMatchObject({ upgraded: true, installed: false });
  });
});
