import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { EXIT_NOT_RUN } from '../e2e/platform.mjs';

const HARNESS = pathToFileURL(join(process.cwd(), 'test', 'e2e', 'harness.mjs')).href;

/** Sets the platform. The harness reads /proc on Linux, and elsewhere there is none: an empty one stands in for it. */
const pretend = (platform: string) => `
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  Object.defineProperty(process, 'platform', { value: '${platform}' });
  if (process.platform === 'linux' && !fs.existsSync('/proc')) {
    const { readdirSync } = fs;
    fs.readdirSync = (dir, ...rest) => (dir === '/proc' ? [] : readdirSync(dir, ...rest));
    syncBuiltinESMExports();
  }`;

/** The harness in its own process, as if on `platform`. No app can start, whatever the result. */
function harnessOn(platform: string, code: string, env: Record<string, string> = {}) {
  return spawnSync(
    process.execPath,
    [
      '--import',
      `data:text/javascript,${encodeURIComponent(pretend(platform))}`,
      '--input-type=module',
      '-e',
      `const h = await import(${JSON.stringify(HARNESS)}); ${code}`,
    ],
    {
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
      env: {
        ...process.env,
        CONDUIT_HC_BINARY: 'not-used',
        DISPLAY: '',
        E2E_ARTIFACT_DIR: '',
        E2E_SCENARIO: '',
        ELECTRON_OVERRIDE_DIST_PATH: '/nonexistent',
        GITHUB_ACTIONS: 'true',
        WAYLAND_DISPLAY: '',
        ...env,
      },
    },
  );
}

const run = (name: string) => `await h.runScenario('${name}', async () => {});`;

describe('a scenario this platform cannot run', () => {
  it.each(['', 'paste'])('is reported by runScenario on a Mac (E2E_SCENARIO=%j)', (scenario) => {
    const result = harnessOn('darwin', run('paste'), { E2E_SCENARIO: scenario });
    expect(result.stdout).toContain('[paste] NOT RUN');
    expect(result.status).toBe(EXIT_NOT_RUN);
  });

  it('is reported for a Windows-only scenario on a Mac, not skipped', () => {
    const result = harnessOn('darwin', `await h.windowsOnlyScenario('attention', 'cmd.exe');`);
    expect(result.stdout).toContain('[attention] NOT RUN');
    expect(result.status).toBe(EXIT_NOT_RUN);
  });

  it('is reported for mac-* run directly on Linux, and SKIPs under the suite runner', () => {
    const direct = harnessOn('linux', run('mac-menu'));
    expect(direct.stdout).toContain('[mac-menu] NOT RUN');
    expect(direct.status).toBe(EXIT_NOT_RUN);
    const suite = harnessOn('linux', run('mac-menu'), { E2E_SCENARIO: 'mac-menu' });
    expect(suite.stdout).toContain('[mac-menu] SKIP');
    expect(suite.status).toBe(0);
  });

  it('leaves a Windows-only scenario on Linux a SKIP', () => {
    const result = harnessOn('linux', `await h.windowsOnlyScenario('attention', 'cmd.exe');`);
    expect(result.stdout).toContain('[attention] SKIP — Windows-only: cmd.exe');
    expect(result.status).toBe(0);
  });
});

describe.skipIf(process.platform === 'win32')('a Mac run that passed its checks', () => {
  const bin = mkdtempSync(join(tmpdir(), 'mac-e2e-ps-'));
  afterAll(() => rmSync(bin, { recursive: true, force: true }));
  const tool = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  tool('hc', 'echo "{\\"terminals\\":[]}"');

  /** A scenario that used its profile's hc, so teardown runs, and then asks to pass. */
  const finishWith = (ps: string, platform = 'darwin') => {
    tool('ps', ps);
    return harnessOn(
      platform,
      `const dir = h.profileDir('left'); h.ownHc(dir, ['ls']); process.env.LEFT_DIR = dir; await h.finishScenario(0);`,
      {
        CONDUIT_HC_BINARY: join(bin, 'hc'),
        PATH: `${bin}${delimiter}${process.env.PATH}`,
      },
    );
  };

  it('fails, naming the process, when one of its profile is left', () => {
    const result = finishWith(
      `echo "4242 1 /repo/hc serve XDG_STATE_HOME=$LEFT_DIR/hc KEY=hunter2"`,
    );
    expect(result.stderr).toContain('left running after teardown: 4242 /repo/hc');
    expect(result.stdout + result.stderr).not.toContain('hunter2');
    expect(result.status).toBe(1);
  });

  it('passes when nothing is left', () => {
    const result = finishWith('echo "1 0 /sbin/launchd"');
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it('fails when the process table cannot be read', () => {
    const result = finishWith('exit 1');
    expect(result.stderr).toContain('could not check for leftovers');
    expect(result.status).toBe(1);
  });

  it('does not change how Linux ends', () => {
    expect(finishWith(`echo "4242 1 /repo/hc $LEFT_DIR"`, 'linux').status).toBe(0);
  });
});
