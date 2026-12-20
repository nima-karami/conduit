import { globSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, matchesGlob, relative } from 'node:path';
import { buildSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { notPassed } from '../e2e/platform-results.mjs';

/**
 * The nightly e2e suite runs on Windows, where other platforms' scenarios SKIP and still count as
 * green. These jobs are the only place those run, so a scenario or an input missing here is lost
 * without any failure.
 */
const repo = join(__dirname, '..', '..');
const posix = (path: string) => path.replaceAll('\\', '/');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

interface Workflow {
  on: { schedule?: { cron: string }[]; pull_request: { paths: string[] } };
  env?: { SCENARIOS?: string };
  jobs: Record<string, { 'runs-on': string; steps: { run?: string }[] }>;
}

const SHARED = [
  'build/fetch-runtime.mjs',
  'build/runtime-pins.json',
  'package-lock.json',
  'package.json',
];
/** What the job runs as a built program, which no import of its scenarios and tests shows. */
const BUILT: Record<string, { entries: string[]; files: string[] }> = {
  'linux-native.yml': { entries: ['server/main.ts'], files: ['esbuild.mjs', 'electron/main.ts'] },
  'mac-e2e.yml': { entries: [], files: ['esbuild.mjs', 'electron/main.ts'] },
  'mac-remote.yml': { entries: ['server/main.ts'], files: ['esbuild.mjs'] },
  'mac-update.yml': {
    entries: ['electron/updater.ts'],
    files: ['electron/mac-lifecycle.ts', 'webview/components/update-card.tsx'],
  },
};
/** Shared scenarios with checks that only their Linux half makes. */
const LINUX_HALVES = ['conduit-agent-setup', 'file-manager-integration', 'middle-click-terminal'];

const isFile = (path: string) =>
  statSync(join(repo, path), { throwIfNoEntry: false })?.isFile() ?? false;

/** Every file or pattern of ours that the job's commands name. */
function named({ env, jobs }: Workflow): string[] {
  const commands = Object.values(jobs).flatMap(({ steps }) => steps.map(({ run }) => run ?? ''));
  const files = commands
    .join('\n')
    .split(/[\s"'()]+/)
    .filter((word) => /^(build|electron|server|src|test|tools)\/.*\.[cm]?[jt]sx?$/.test(word));
  const scenarios = env?.SCENARIOS?.split(' ') ?? [];
  return [...new Set([...files, ...scenarios.map((name) => `test/e2e/${name}.e2e.mjs`)])];
}

/** Files that code opens by path instead of importing: `join(REPO, 'a', 'b')`, `new URL('../a')`. */
function opened(file: string): string[] {
  const text = read(file);
  const joined = [...text.matchAll(/join\(\s*\w+,((?:\s*'[^']*',?)+)\s*\)/g)].flatMap(
    ([, args]) => {
      const path = [...(args ?? '').matchAll(/'([^']*)'/g)].map(([, part]) => part).join('/');
      return [path, posix(join(dirname(file), path))];
    },
  );
  const urls = [...text.matchAll(/new URL\('([^']+)', import\.meta\.url\)/g)].map(([, path]) =>
    posix(join(dirname(file), path ?? '')),
  );
  return [...joined, ...urls].filter(
    (path) => !/^(out|node_modules|\.\.)\//.test(path) && isFile(path),
  );
}

function imported(entries: string[]): string[] {
  const { metafile } = buildSync({
    absWorkingDir: repo,
    entryPoints: entries,
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    metafile: true,
    write: false,
    outdir: 'unused',
    logLevel: 'silent',
  });
  return Object.keys(metafile.inputs).map(posix);
}

const workflows = globSync('.github/workflows/{linux,mac}-*.yml', { cwd: repo })
  .map((path) => relative('.github/workflows', path))
  .sort()
  .map((name) => ({ name, workflow: parse(read(`.github/workflows/${name}`)) as Workflow }));
const find = (name: string) => {
  const found = workflows.find((w) => w.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found.workflow;
};

describe('platform jobs', () => {
  it('are all guarded here', () => {
    expect(workflows.map(({ name }) => name)).toEqual(Object.keys(BUILT));
  });

  it('run every scenario that Windows skips, or half checks, and Linux can run', () => {
    const skippedOnWindows = globSync('test/e2e/*.e2e.mjs', { cwd: repo })
      .filter((file) =>
        /^if \(process\.platform (!== 'linux'|=== 'win32')\) \{\r?\n.*SKIP/m.test(read(file)),
      )
      .map((file) => posix(file).replace(/^.*\/|\.e2e\.mjs$/g, ''));
    expect(skippedOnWindows.length).toBeGreaterThan(0);
    const { env, jobs } = find('linux-native.yml');
    expect(env?.SCENARIOS?.split(' ').sort()).toEqual(
      [...skippedOnWindows, ...LINUX_HALVES].sort(),
    );
    expect(jobs['linux-native']?.['runs-on']).toBe('ubuntu-latest');
    expect(find('mac-e2e.yml').jobs['mac-e2e']?.['runs-on']).toBe('macos-latest');
  });

  describe.each(workflows)('$name', ({ name, workflow }) => {
    const { paths } = workflow.on.pull_request;
    const files = named(workflow);

    it('runs nightly', () => {
      expect(workflow.on.schedule).toHaveLength(1);
    });

    // vitest drops a named file that does not exist, and passes on the others.
    it('names only files that exist, in its commands and its paths', () => {
      expect(files.length).toBeGreaterThan(0);
      const missing = [...files, ...paths].filter(
        (pattern) => globSync(pattern, { cwd: repo }).length === 0,
      );
      expect(missing).toEqual([]);
    });

    it('runs on a pull request that changes what its commands import, or a file listed for it', () => {
      const { entries, files: built } = BUILT[name] ?? { entries: [], files: [] };
      const own = imported(files.flatMap((pattern) => globSync(pattern, { cwd: repo })));
      const needed = new Set([
        `.github/workflows/${name}`,
        ...SHARED,
        ...built,
        ...own,
        ...own.flatMap(opened),
        ...(entries.length > 0 ? imported(entries) : []),
      ]);
      expect([...needed].filter((file) => !isFile(file))).toEqual([]);
      const uncovered = [...needed].filter((file) => !paths.some((p) => matchesGlob(file, p)));
      expect(uncovered.sort()).toEqual([]);
    });
  });

  it('count a skipped, flaky or absent scenario as not passed', () => {
    const rows = [
      { name: 'a', status: 'PASS' },
      { name: 'b', status: 'SKIP' },
      { name: 'c', status: 'FLAKY' },
    ];
    expect(notPassed(rows, ['a'])).toEqual([]);
    expect(notPassed(rows, ['a', 'b', 'c', 'd'])).toEqual(['b: SKIP', 'c: FLAKY', 'd: no result']);
  });
});
