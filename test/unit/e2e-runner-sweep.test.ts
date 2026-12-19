import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT_NOT_RUN } from '../e2e/platform.mjs';
import { selectRunProfiles, tellsOfLeftover } from '../e2e/smoke-select.mjs';

const entry = (name: string, directory = true) => ({ name, isDirectory: () => directory });
const runId = '123-abcd1234';
const own = `conduit-ud-${runId}-`;

it('executes the runner when launched through a directory junction or symlink', () => {
  const scratchDir = mkdtempSync(join(tmpdir(), 'conduit-unit-'));
  const alias = join(scratchDir, 'checkout');
  let linked = false;
  try {
    symlinkSync(process.cwd(), alias, 'junction');
    linked = true;
    const result = spawnSync(
      process.execPath,
      [join(alias, 'test', 'e2e', 'run-smoke.mjs'), '--not-a-runner-flag'],
      { encoding: 'utf8', timeout: 10_000, windowsHide: true },
    );
    expect(result.error).toBeUndefined();
    // The runner executed through the alias and rejected the flag; the suite now runs on Linux too,
    // so the same usage error is the proof on every platform.
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('unknown flag --not-a-runner-flag');
  } finally {
    // Remove only the link, never its target (the checkout): a Windows junction is a directory
    // entry, a POSIX symlink is a file entry.
    if (linked) (process.platform === 'win32' ? rmdirSync : unlinkSync)(alias);
    rmdirSync(scratchDir);
  }
});

describe('what the runner does before it runs anything', () => {
  // The preload stands in for a Mac, so Linux CI sees what a Mac does.
  const runOn = (platform: string, args: string[], env: Record<string, string> = {}) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        `data:text/javascript,Object.defineProperty(process,'platform',{value:'${platform}'})`,
        join(process.cwd(), 'test', 'e2e', 'run-smoke.mjs'),
        ...args,
      ],
      {
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
        env: { ...process.env, GITHUB_ACTIONS: '', CONDUIT_E2E_LOCAL_FULL: '', ...env },
      },
    );

  it.each(['darwin', 'linux', 'win32'])('rejects a bad argument first on %s', (platform) => {
    const result = runOn(platform, ['paste', '--not-a-runner-flag']);
    expect(result.stdout).toContain('unknown flag --not-a-runner-flag');
    expect(result.status).toBe(2);
  });

  it('rejects an unknown scenario on a Mac', () => {
    const result = runOn('darwin', ['no-such-scenario']);
    expect(result.stdout).toContain('Unknown scenario(s): no-such-scenario');
    expect(result.status).toBe(1);
  });

  it.each(['', 'true'])(
    'says a scenario a Mac cannot run was not run (GITHUB_ACTIONS=%j)',
    (ci) => {
      const result = runOn('darwin', ['paste'], { GITHUB_ACTIONS: ci });
      expect(result.stdout).toContain('NOT RUN');
      expect(result.status).toBe(EXIT_NOT_RUN);
    },
  );
});

describe('the cleanup after a pass', () => {
  // The real runner beside a scenario that passes and a teardown that only writes down its calls.
  const runPassing = (left: string[], flags: string[] = []) => {
    const root = mkdtempSync(join(tmpdir(), 'conduit-unit-'));
    try {
      const e2e = join(root, 'test', 'e2e');
      const temp = join(root, 'tmp');
      mkdirSync(e2e, { recursive: true });
      mkdirSync(temp);
      for (const file of [
        'run-smoke.mjs',
        'smoke-select.mjs',
        'platform.mjs',
        'proc-table.mjs',
        'hc-binary.mjs',
        'mac-process-helpers.mjs',
      ])
        copyFileSync(join(process.cwd(), 'test', 'e2e', file), join(e2e, file));
      const name = process.platform === 'darwin' ? 'mac-passing' : 'passing';
      writeFileSync(
        join(e2e, `${name}.e2e.mjs`),
        `import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
         mkdtempSync(join(tmpdir(), 'conduit-ud-' + process.env.E2E_RUN_ID + '-'));`,
      );
      const calls = join(root, 'calls.jsonl');
      const rows = join(root, 'rows.json');
      writeFileSync(
        join(e2e, 'harness-server-teardown.mjs'),
        `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
         const rows = ${JSON.stringify(rows)};
         const note = (step, dir) => appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ step, dir, recorded: existsSync(rows) ? JSON.parse(readFileSync(rows, 'utf8')).map((r) => r.status) : [] }) + '\\n');
         export async function leftRunning({ userDataDir }) { note('look', userDataDir); return ${JSON.stringify(left)}; }
         export async function teardownScenarioServer({ userDataDir, log }) { note('stop', userDataDir); log('teardown: hc server stop ok'); }`,
      );
      const result = spawnSync(
        process.execPath,
        [join(e2e, 'run-smoke.mjs'), name, '--json', rows, ...flags],
        {
          encoding: 'utf8',
          timeout: 20_000,
          windowsHide: true,
          env: {
            ...process.env,
            GITHUB_ACTIONS: '',
            CONDUIT_E2E_LOCAL_FULL: '',
            CONDUIT_HC_BINARY: process.execPath,
            TMPDIR: temp,
            TEMP: temp,
            TMP: temp,
          },
        },
      );
      expect(result.stdout + result.stderr).toContain('✓ PASS');
      expect(result.status).toBe(0);
      const steps: { step: string; dir: string; recorded: string[] }[] = existsSync(calls)
        ? readFileSync(calls, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : [];
      for (const { dir } of steps) expect(dir).toContain('conduit-ud-');
      return { out: result.stdout, steps: steps.map(({ step, recorded }) => ({ step, recorded })) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it.each([[[]], [['--repeat', '1', '--attempt-base', '1']]])(
    'stops what a passing scenario left, after recording the pass (%j)',
    (flags) => {
      const { out, steps } = runPassing(['hc core'], flags);
      expect(steps).toEqual([
        { step: 'look', recorded: ['PASS'] },
        { step: 'stop', recorded: ['PASS'] },
      ]);
      expect(out).toContain('left running: hc core');
    },
  );

  it('does no teardown for a profile that is already clean', () => {
    const { out, steps } = runPassing([]);
    expect(steps).toEqual([{ step: 'look', recorded: ['PASS'] }]);
    expect(out).not.toContain('left running');
  });
});

describe('selectRunProfiles', () => {
  it('selects every profile of this invocation, including retries and hc-only profiles', () => {
    const names = [`${own}abc123`, `${own}retry-def456`, `${own}hc-only-ghi789`];
    expect(
      selectRunProfiles(
        names.map((name) => entry(name)),
        runId,
      ),
    ).toEqual(names);
  });

  it('excludes other invocations, solo runs, and the real user profile', () => {
    expect(
      selectRunProfiles(
        [
          entry('conduit-ud-123-abcd12340-other'),
          entry('conduit-ud-123-abcd1235-other'),
          entry('conduit-ud-solo-123-other'),
          entry('Conduit'),
          entry(`unrelated-${own}abc123`),
        ],
        runId,
      ),
    ).toEqual([]);
  });

  it('excludes files and symlinks reported as non-directories', () => {
    expect(
      selectRunProfiles([entry(`${own}file`, false), entry(`${own}link`, false)], runId),
    ).toEqual([]);
  });

  it('does not select profiles without a run identity', () => {
    expect(selectRunProfiles([entry('conduit-ud--abc123')], '')).toEqual([]);
  });

  it('selects only profiles created since the attempt snapshot', () => {
    const before = new Set([`${own}clean`, `${own}already-swept`]);
    expect(
      selectRunProfiles(
        [
          entry(`${own}clean`),
          entry(`${own}already-swept`),
          entry(`${own}failed-attempt`),
          entry('conduit-ud-other-run-failed'),
        ],
        runId,
        before,
      ),
    ).toEqual([`${own}failed-attempt`]);
  });
});

describe('tellsOfLeftover', () => {
  it.each([
    'teardown: server.stopAll no-server',
    'teardown: hc kill conduit-server-32a7115891f6702f ok',
    'teardown: hc kill conduit-server-32a7115891f6702f: nothing to stop',
    'teardown: hc server stop ok',
    'teardown: hc server stop: nothing to stop',
  ])('stays quiet after a pass that cleaned up: %s', (line) => {
    expect(tellsOfLeftover(line)).toBe(false);
  });

  it.each([
    'teardown: server.stopAll stopped (killed 2)',
    'teardown: server.stopAll timeout (connect/hello)',
    'teardown: hc server stop exit 1: boom',
    'teardown: hc kill conduit-server-1 failed: ETIMEDOUT',
    'teardown: STILL RUNNING for this profile: 12 node',
    'teardown: process scan failed: EACCES',
    'teardown: failed: refused',
  ])('says what a pass left behind: %s', (line) => {
    expect(tellsOfLeftover(line)).toBe(true);
  });
});
