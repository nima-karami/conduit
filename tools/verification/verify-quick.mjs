/**
 * `npm run verify:quick` — the inner-loop check: Biome on the files changed since the merge-base
 * with origin/main (committed, uncommitted and untracked), the tsconfigs incrementally, Storybook coverage for renderer changes, and
 * `vitest --changed`. Not a gate: `npm run verify` is, unchanged (CLAUDE.md). Spec
 * docs/specs/archive/2026-09-29-remote-e2e-lean-loop.md §B6.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const TSCONFIGS = ['tsconfig.json', 'tsconfig.webview.json'];
/** Each tool's JS entry, run with this node: no shell, so file names are passed as-is. */
const BIN = {
  biome: join('node_modules', '@biomejs', 'biome', 'bin', 'biome'),
  tsc: join('node_modules', 'typescript', 'bin', 'tsc'),
  vitest: join('node_modules', 'vitest', 'vitest.mjs'),
  storyCoverage: join('tools', 'storybook', 'checks', 'coverage.mjs'),
  trayCheck: join('tools', 'build', 'tray-check.mjs'),
};

const CACHE = join('node_modules', '.cache', 'verify-quick');
/**
 * What decides how imports resolve: the lockfiles, and what npm last installed (it writes
 * node_modules/.package-lock.json). tsc's build info keeps a file's errors until the file changes,
 * so an import that failed before an install would keep failing after it.
 */
const RESOLUTION = [
  'package-lock.json',
  join('tools', 'storybook', 'package-lock.json'),
  join('node_modules', '.package-lock.json'),
  join('tools', 'storybook', 'node_modules', '.package-lock.json'),
];
const INSTALLS = { '.': 'npm ci', 'tools/storybook': 'npm ci --prefix tools/storybook' };

const hash = (...parts) => {
  const digest = createHash('sha256');
  for (const part of parts) digest.update(part ?? '\0missing').update('\0');
  return digest.digest('hex').slice(0, 8);
};
const readOrNull = (path) => (existsSync(path) ? readFileSync(path) : null);

/** The command that installs what is missing, or null when both installs are there. */
export function missingInstall(cwd, exists = existsSync) {
  const missing = Object.entries(INSTALLS).filter(
    ([dir]) => !exists(join(cwd, dir, 'node_modules', '.package-lock.json')),
  );
  return missing.length ? missing.map(([, command]) => command).join(' && ') : null;
}

/**
 * The steps, in order. Build info lives under node_modules/.cache, which a worktree may share
 * through a junction, so its file name carries a hash of the checkout path, then of `RESOLUTION`.
 *
 * @param {{ files: string[], base: string, cwd: string, read?: (path: string) => Buffer | string | null }} o
 * @returns {{ name: string, tool: 'biome' | 'tsc' | 'vitest' | 'trayCheck' | 'storyCoverage', args: string[] }[]}
 */
export function quickSteps({ files, base, cwd, read = readOrNull }) {
  const tag = `${hash(cwd)}-${hash(...RESOLUTION.map((file) => read(join(cwd, file))))}`;
  const steps = [];
  if (files.length) {
    steps.push({
      name: `biome (${files.length} file(s))`,
      tool: 'biome',
      args: ['check', '--no-errors-on-unmatched', '--files-ignore-unknown=true', ...files],
    });
  }
  const paths = files.map((file) => file.replaceAll('\\', '/'));
  const unitTestPath =
    /^(?:apps|packages|tools|test\/(?:repository|e2e|integration\/cloud))\/.*\.test\.tsx?$/;
  const sourcePaths = paths.filter((path) => !unitTestPath.test(path));
  const checkStories = sourcePaths.some((path) => /^(apps|packages|tools\/storybook)\//.test(path));
  const checkNetwork =
    paths.some((path) => unitTestPath.test(path) && /(?:^|\/)conduit-network-[^/]+$/.test(path)) ||
    sourcePaths.some(
      (path) =>
        /^(apps\/(cloud|web)|packages\/[^/]+)\//.test(path) ||
        [
          'package.json',
          'package-lock.json',
          'tsconfig.webview.json',
          'tsconfig.network.json',
        ].includes(path),
    );
  const configs = [...TSCONFIGS];
  if (checkStories) configs.push('tools/storybook/tsconfig.json');
  if (checkNetwork) configs.push('tsconfig.network.json');
  for (const cfg of configs) {
    steps.push({
      name: `tsc ${cfg}`,
      tool: 'tsc',
      args: [
        '-p',
        cfg,
        '--noEmit',
        '--incremental',
        '--tsBuildInfoFile',
        join(CACHE, `${cfg.replaceAll('/', '-')}-${tag}.tsbuildinfo`),
      ],
    });
  }
  if (sourcePaths.some((path) => path.startsWith('apps/desktop/tray/'))) {
    steps.push({ name: 'tray:check', tool: 'trayCheck', args: [] });
  }
  if (checkStories) steps.push({ name: 'storybook:coverage', tool: 'storyCoverage', args: [] });
  steps.push({ name: 'vitest --changed', tool: 'vitest', args: ['run', '--changed', base] });
  return steps;
}

/** Build info this checkout wrote under an older install: it can't be used again, only kept wrongly. */
export function staleBuildInfo(names, current) {
  const owner = (name) => name.replace(/-[0-9a-f]{8}\.tsbuildinfo$/, '');
  const mine = new Set(current.map(owner));
  return names.filter((name) => mine.has(owner(name)) && !current.includes(name));
}

function removeStaleBuildInfo(steps) {
  const current = steps
    .filter(({ tool }) => tool === 'tsc')
    .map(({ args }) => args.at(-1).split(/[\\/]/).at(-1));
  for (const name of staleBuildInfo(readdirSync(CACHE), current)) rmSync(join(CACHE, name));
}

function git(...args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout.split('\n').filter(Boolean);
}

function main() {
  const [base] = git('merge-base', 'HEAD', 'origin/main');
  const files = [
    ...new Set([
      ...git('diff', '--name-only', '--diff-filter=d', base),
      ...git('ls-files', '--others', '--exclude-standard'),
    ]),
  ].sort();
  const install = missingInstall(process.cwd());
  if (install) {
    console.log(`[verify:quick] FAIL packages are not installed: run ${install}`);
    process.exit(1);
  }
  mkdirSync(CACHE, { recursive: true });
  const steps = quickSteps({ files, base, cwd: process.cwd() });
  removeStaleBuildInfo(steps);
  console.log(`[verify:quick] ${files.length} changed file(s) since ${base.slice(0, 7)}`);
  let failed = 0;
  for (const step of steps) {
    const t = Date.now();
    const r = spawnSync(process.execPath, [BIN[step.tool], ...step.args], { stdio: 'inherit' });
    const s = ((Date.now() - t) / 1000).toFixed(1);
    console.log(`[verify:quick] ${r.status === 0 ? 'ok  ' : 'FAIL'} ${step.name} (${s}s)`);
    if (r.status !== 0) failed++;
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
