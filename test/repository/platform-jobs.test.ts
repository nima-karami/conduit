import { execFileSync } from 'node:child_process';
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob, relative } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { jobPaths, selectJobs } from '../../tools/verification/ci-jobs.mjs';
import { isMacScenario } from '../e2e/platform.mjs';
import { notPassed } from '../e2e/platform-results.mjs';
import { discoverScenarios } from '../e2e/scenario-catalog.mjs';

/**
 * The nightly e2e suite runs on Windows, where other platforms' scenarios SKIP and still count as
 * green. These jobs are the only place those run, so a scenario or an input missing here is lost
 * without any failure.
 */
const repo = join(__dirname, '../..');
const posix = (path: string) => path.replaceAll('\\', '/');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');
const scenarios = discoverScenarios(join(repo, 'test/e2e'));

interface Workflow {
  on: { schedule?: { cron: string }[]; push: { branches: string[] }; pull_request?: unknown };
  env?: { SCENARIOS?: string };
  jobs: Record<string, { 'runs-on': string; steps: { run?: string }[] }>;
}

const SHARED = [
  'apps/desktop/packaging/electron-builder.json',
  'apps/desktop/packaging/fetch-runtime.mjs',
  'packages/runtime/runtime-pins.json',
  'package-lock.json',
  'package.json',
];
/** What the job runs as a built program, which no import of its scenarios and tests shows. */
const BUILT: Record<string, { entries: string[]; files: string[] }> = {
  'linux-native.yml': {
    entries: ['apps/engine/main.ts'],
    files: ['tools/build/esbuild.mjs', 'apps/desktop/main/main.ts'],
  },
  'mac-e2e.yml': { entries: [], files: ['tools/build/esbuild.mjs', 'apps/desktop/main/main.ts'] },
  'mac-remote.yml': { entries: ['apps/engine/main.ts'], files: ['tools/build/esbuild.mjs'] },
  'mac-update.yml': {
    entries: ['apps/desktop/main/updater.ts'],
    files: [
      'apps/desktop/main/shell/mac-lifecycle.ts',
      'packages/client/release-notes/update-card.tsx',
    ],
  },
};
/** Shared scenarios with checks that only their Linux half makes. */
const LINUX_HALVES = ['conduit-agent-setup', 'file-manager-integration', 'middle-click-terminal'];

/**
 * A pull request can change only what git doesn't ignore, so an ignored build output that a
 * checkout happens to hold (apps/desktop/packaging/vendor/node/node after a packaged build) is never an input.
 */
function inputsOf(root: string): (path: string) => boolean {
  const listed = new Set(
    execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean),
  );
  return (path) =>
    listed.has(path) && (statSync(join(root, path), { throwIfNoEntry: false })?.isFile() ?? false);
}
const isInput = inputsOf(repo);

/** Every file or pattern of ours that the job's commands name. */
function named({ env, jobs }: Workflow): string[] {
  const commands = Object.values(jobs).flatMap(({ steps }) => steps.map(({ run }) => run ?? ''));
  const files = commands
    .join('\n')
    .split(/[\s"'()]+/)
    .map((word) => word.replace(/^\.\//, ''))
    .filter((word) => /^(apps|packages|test|tools)\/.*\.[cm]?[jt]sx?$/.test(word));
  const names =
    env?.SCENARIOS?.split(' ') ??
    ('mac-e2e' in jobs ? [...scenarios.keys()].filter(isMacScenario) : []);
  return [...new Set([...files, ...names.map((name) => `test/e2e/${scenarios.get(name)}`)])];
}

/** Files that code opens by path instead of importing: `join(REPO, 'a', 'b')`, `new URL('../a')`. */
function opened(file: string, root = repo, isFile = isInput): string[] {
  const text = readFileSync(join(root, file), 'utf8');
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

async function imported(entries: string[]): Promise<string[]> {
  const { metafile } = await build({
    absWorkingDir: repo,
    entryPoints: entries,
    bundle: true,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'include-workspace-inputs',
        setup(build) {
          build.onResolve({ filter: /^[^./]/ }, ({ path, kind }) => {
            if (kind === 'entry-point' || path.startsWith('@conduit/')) return;
            return { path, external: true };
          });
        },
      },
    ],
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
    const skippedOnWindows = [...scenarios]
      .filter(([, file]) =>
        /^if \(process\.platform (!== 'linux'|=== 'win32')\) \{\r?\n.*SKIP/m.test(
          read(`test/e2e/${file}`),
        ),
      )
      .map(([name]) => name);
    expect(skippedOnWindows.length).toBeGreaterThan(0);
    const { env, jobs } = find('linux-native.yml');
    expect(env?.SCENARIOS?.split(' ').sort()).toEqual(
      [...skippedOnWindows, ...LINUX_HALVES].sort(),
    );
    expect(jobs['linux-native']?.['runs-on']).toBe('ubuntu-latest');
    expect(find('mac-e2e.yml').jobs['mac-e2e']?.['runs-on']).toBe('macos-latest');
  });

  describe.each(workflows)('$name', ({ name, workflow }) => {
    const job = name.replace(/\.yml$/, '');
    const paths = jobPaths[job];
    const files = named(workflow);

    it('runs on every push on main without selecting paths', () => {
      expect(workflow.on.push).toEqual({ branches: ['main'] });
      expect(workflow.on.pull_request).toBeUndefined();
    });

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

    it('selects changes to files the job runs or reads', async () => {
      const { entries, files: built } = BUILT[name] ?? { entries: [], files: [] };
      const own = await imported(files.flatMap((pattern) => globSync(pattern, { cwd: repo })));
      const needed = new Set([
        `.github/workflows/${name}`,
        ...SHARED,
        ...built,
        ...own,
        ...own.flatMap((file) => opened(file)),
        ...(entries.length > 0 ? await imported(entries) : []),
      ]);
      expect([...needed].filter((file) => !isInput(file))).toEqual([]);
      const uncovered = [...needed].filter((file) => !selectJobs([file], false).jobs[job]);
      expect(uncovered.sort()).toEqual([]);
      // On a Mac, a test file that none of its commands reach only takes a machine from another job.
      const idle = paths.filter(
        (p) =>
          name.startsWith('mac-') &&
          p.startsWith('test/') &&
          ![...needed].some((f) => matchesGlob(f, p)),
      );
      expect(idle).toEqual([]);
    });
  });

  it('take a file a script opens as an input only if git does not ignore it', () => {
    const root = mkdtempSync(join(tmpdir(), 'platform-jobs-'));
    try {
      const write = (path: string, text: string) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      };
      execFileSync('git', ['init', '-q'], { cwd: root });
      write('.gitignore', 'apps/desktop/packaging/vendor/\n');
      write('apps/desktop/packaging/vendor/node/node', 'a binary a packaged build fetched');
      write('packages/runtime/runtime-pins.json', '{}');
      write(
        'test/e2e/a.e2e.mjs',
        "join(REPO, 'apps', 'desktop', 'packaging', 'vendor', 'node', 'node');\njoin(REPO, 'packages', 'runtime', 'runtime-pins.json');\n",
      );
      expect(opened('test/e2e/a.e2e.mjs', root, inputsOf(root))).toEqual([
        'packages/runtime/runtime-pins.json',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
