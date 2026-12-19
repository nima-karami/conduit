import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EXIT_NOT_RUN } from '../e2e/platform.mjs';

const HARNESS = pathToFileURL(join(process.cwd(), 'test', 'e2e', 'harness.mjs')).href;

/** The harness in its own process, as if on `platform`. No app can start, whatever the result. */
function harnessOn(platform: string, code: string, env: Record<string, string> = {}) {
  return spawnSync(
    process.execPath,
    [
      '--import',
      `data:text/javascript,Object.defineProperty(process,'platform',{value:'${platform}'})`,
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
