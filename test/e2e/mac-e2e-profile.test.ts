import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { instanceNames } from '../../packages/workspace/runtime/instance-names';

const E2E = join(process.cwd(), 'test', 'e2e');

/** A temp folder reached through a link, as /var -> /private/var is on a Mac. */
let root: string;
let linked: string;
let real: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'mac-e2e-link-')));
  real = join(root, 'private');
  linked = join(root, 'var');
  mkdirSync(real);
  symlinkSync(real, linked, 'junction');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** No app can start from here, whatever the code under test does. */
const env = (extra: Record<string, string> = {}) => ({
  ...process.env,
  CONDUIT_HC_BINARY: 'not-used',
  DISPLAY: '',
  E2E_ARTIFACT_DIR: '',
  E2E_SCENARIO: '',
  ELECTRON_OVERRIDE_DIST_PATH: '/nonexistent',
  GITHUB_ACTIONS: 'true',
  WAYLAND_DISPLAY: '',
  TMPDIR: linked,
  TMP: linked,
  TEMP: linked,
  ...extra,
});

describe('a profile in a linked temp folder', () => {
  it('has the one spelling the app reports, so both derive the same instance', () => {
    const harness = pathToFileURL(join(E2E, 'harness.mjs')).href;
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const h = await import(${JSON.stringify(harness)}); console.log(h.profileDir('link')); await h.finishScenario(0);`,
      ],
      { encoding: 'utf8', timeout: 20_000, windowsHide: true, env: env() },
    );
    const dir = result.stdout.trim();
    expect(dir).toContain('link-');
    expect(dir).toBe(realpathSync(dir));
    expect(dir.startsWith(real)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    "is swept by the runner under the app's instance name",
    () => {
      // The runner starts only a mac-* scenario on a Mac.
      const scenario = process.platform === 'darwin' ? 'mac-menu' : 'adopt-on-relaunch';
      const calls = join(root, 'hc-calls');
      const hc = join(root, 'hc');
      writeFileSync(hc, `#!/bin/sh\necho "$@" >> '${calls}'\n`);
      chmodSync(hc, 0o755);
      const result = spawnSync(process.execPath, [join(E2E, 'run-smoke.mjs'), scenario], {
        encoding: 'utf8',
        timeout: 60_000,
        env: env({ CONDUIT_HC_BINARY: hc }),
      });
      const profile = /\[smoke\] (conduit-\S+): teardown/.exec(result.stdout)?.[1];
      expect(profile, result.stdout + result.stderr).toBeDefined();
      const app = instanceNames(join(real, profile ?? ''), process.platform, linked);
      const other = instanceNames(join(linked, profile ?? ''), process.platform, linked);
      const asked = readFileSync(calls, 'utf8');
      expect(asked).toContain(`kill ${app.supervisorName}`);
      expect(asked).not.toContain(other.supervisorName);
    },
    60_000,
  );
});
