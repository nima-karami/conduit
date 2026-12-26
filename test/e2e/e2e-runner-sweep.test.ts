import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EXIT_NOT_RUN } from './platform.mjs';
import { discoverScenarios } from './scenario-catalog.mjs';
import { selectRunProfiles, tellsOfLeftover } from './smoke-select.mjs';

it('uses nested file paths while keeping scenario IDs globally unique', () => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-catalog-'));
  try {
    const terminal = join(root, 'scenarios', 'terminal');
    const editor = join(root, 'scenarios', 'editor');
    const fixtures = join(root, 'fixtures');
    for (const dir of [terminal, editor, fixtures]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(terminal, 'one.e2e.mjs'), '');
    writeFileSync(join(fixtures, 'ignored.e2e.mjs'), '');
    expect([...discoverScenarios(root)]).toEqual([['one', 'scenarios/terminal/one.e2e.mjs']]);
    writeFileSync(join(editor, 'one.e2e.mjs'), '');
    expect(() => discoverScenarios(root)).toThrow(/Duplicate scenario ID one:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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

const RUNNER_FILES = [
  'run-smoke.mjs',
  'smoke-select.mjs',
  'platform.mjs',
  'proc-table.mjs',
  'hc-binary.mjs',
  'helpers/mac-process-helpers.mjs',
  'scenario-catalog.mjs',
];

describe('the cleanup after a pass', () => {
  // The real runner beside a scenario that passes and a teardown that only writes down its calls.
  const runPassing = (left: string[], flags: string[] = [], inside = '') => {
    const root = mkdtempSync(join(tmpdir(), 'conduit-unit-'));
    try {
      const e2e = join(root, 'test', 'e2e');
      const temp = join(root, 'tmp');
      const scenarios = join(e2e, 'scenarios', 'fixture');
      mkdirSync(scenarios, { recursive: true });
      mkdirSync(join(e2e, 'helpers'));
      mkdirSync(temp);
      for (const file of RUNNER_FILES)
        copyFileSync(join(process.cwd(), 'test', 'e2e', file), join(e2e, file));
      const name = process.platform === 'darwin' ? 'mac-passing' : 'passing';
      writeFileSync(
        join(scenarios, `${name}.e2e.mjs`),
        `import { mkdirSync, mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
         const profile = mkdtempSync(join(tmpdir(), 'conduit-ud-' + process.env.E2E_RUN_ID + '-'));
         mkdirSync(join(profile, ${JSON.stringify(inside)}), { recursive: true });`,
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
      return {
        out: result.stdout,
        swept: steps.map(({ dir }) => basename(dir)),
        steps: steps.map(({ step, recorded }) => ({ step, recorded })),
        profiles: readdirSync(temp).filter((entry) => entry.startsWith('conduit-ud-')).length,
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it.each([[[]], [['--repeat', '1', '--attempt-base', '1']]])(
    'stops what a passing scenario left, after recording the pass (%j)',
    (flags) => {
      const { out, steps, profiles } = runPassing(['hc core'], flags);
      expect(steps).toEqual([
        { step: 'look', recorded: ['PASS'] },
        { step: 'stop', recorded: ['PASS'] },
      ]);
      expect(out).toContain('left running: hc core');
      expect(profiles).toBe(1);
    },
  );

  it('stops the server of an engine that keeps its user data inside its profile', () => {
    const { swept, profiles } = runPassing(['server'], [], 'user-data');
    expect(swept).toEqual(['user-data', 'user-data']);
    expect(profiles).toBe(1);
  });

  it('does no teardown for a profile that is already clean', () => {
    const { out, steps, profiles } = runPassing([]);
    expect(steps).toEqual([{ step: 'look', recorded: ['PASS'] }]);
    expect(out).not.toContain('left running');
    expect(profiles).toBe(0);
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

describe('the journal a dying shard leaves', () => {
  // The scenario reads the journal as the runner left it at each attempt's start. The runner is the
  // real one; only the teardown is replaced, and it can end the runner the way a lost machine does.
  const run = (
    scenario: string,
    { names = ['one'], dieInCleanup = false, flags = ['--retry'], dieInWrite = 0 } = {},
  ) => {
    const root = mkdtempSync(join(tmpdir(), 'conduit-unit-'));
    try {
      const e2e = join(root, 'test', 'e2e');
      const temp = join(root, 'tmp');
      const scenarios = join(e2e, 'scenarios', 'fixture');
      mkdirSync(scenarios, { recursive: true });
      mkdirSync(join(e2e, 'helpers'));
      mkdirSync(temp);
      for (const file of RUNNER_FILES)
        copyFileSync(join(process.cwd(), 'test', 'e2e', file), join(e2e, file));
      const prefix = process.platform === 'darwin' ? 'mac-' : '';
      const rows = join(root, 'rows.json');
      const seen = join(root, 'seen.jsonl');
      for (const name of names)
        writeFileSync(
          join(scenarios, `${prefix}${name}.e2e.mjs`),
          `import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
           import { tmpdir } from 'node:os';
           import { join } from 'node:path';
           mkdtempSync(join(tmpdir(), 'conduit-ud-' + process.env.E2E_RUN_ID + '-'));
           const rows = JSON.parse(readFileSync(${JSON.stringify(rows)}, 'utf8'));
           appendFileSync(${JSON.stringify(seen)}, JSON.stringify(rows.map((r) => r.status)) + '\\n');
           const attempt = process.env.E2E_ATTEMPT;
           ${scenario}`,
        );
      writeFileSync(
        join(e2e, 'harness-server-teardown.mjs'),
        `export async function leftRunning() { return []; }
         export async function teardownScenarioServer() { ${dieInCleanup ? "process.kill(process.ppid, 'SIGKILL');" : ''} }`,
      );
      // Dies halfway through the runner's `dieInWrite`th write of the journal, as a lost machine can.
      const preload = join(root, 'preload.mjs');
      writeFileSync(
        preload,
        `import fs from 'node:fs';
         import { syncBuiltinESMExports } from 'node:module';
         const write = fs.writeFileSync;
         let count = 0;
         fs.writeFileSync = (path, data, ...rest) => {
           if (String(path).startsWith(${JSON.stringify(rows)}) && ++count === ${dieInWrite}) {
             write(path, String(data).slice(0, String(data).length / 2));
             process.kill(process.pid, 'SIGKILL');
           }
           return write(path, data, ...rest);
         };
         syncBuiltinESMExports();`,
      );
      spawnSync(
        process.execPath,
        [
          ...(dieInWrite ? ['--import', pathToFileURL(preload).href] : []),
          join(e2e, 'run-smoke.mjs'),
          ...names.map((name) => prefix + name),
          ...flags,
          '--json',
          rows,
        ],
        {
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
          env: {
            ...process.env,
            GITHUB_ACTIONS: '',
            CONDUIT_E2E_LOCAL_FULL: '1',
            CONDUIT_HC_BINARY: process.execPath,
            TMPDIR: temp,
            TEMP: temp,
            TMP: temp,
          },
        },
      );
      const lines = readFileSync(seen, 'utf8').trim().split('\n');
      return {
        seen: lines.map((line) => JSON.parse(line) as string[]),
        rows: JSON.parse(readFileSync(rows, 'utf8')) as { status: string; attempts: number }[],
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it('holds the failed first attempt before the cleanup and the retry', () => {
    const { seen, rows } = run("process.exit(attempt === '1' ? 1 : 0);");
    expect(seen).toEqual([['UNFINISHED'], ['FAIL']]);
    expect(rows).toMatchObject([{ status: 'FLAKY', attempts: 2 }]);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps that failure when the shard dies cleaning up',
    () => {
      const { seen, rows } = run('process.exit(1);', { dieInCleanup: true });
      expect(seen).toEqual([['UNFINISHED']]);
      expect(rows).toMatchObject([{ status: 'FAIL', attempts: 1 }]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'keeps the last whole journal when it dies writing one',
    () => {
      const { rows } = run('process.exit(0);', { dieInWrite: 2 });
      expect(rows).toMatchObject([{ status: 'UNFINISHED' }]);
    },
  );

  it.skipIf(process.platform === 'win32')('names a scenario that began and never ended', () => {
    for (const flags of [['--retry'], ['--repeat', '2']]) {
      const die = { names: ['one', 'two'], flags };
      const { rows } = run("process.kill(process.ppid, 'SIGKILL');", die);
      expect(rows).toMatchObject([{ status: 'UNFINISHED' }]);
    }
  });
});
