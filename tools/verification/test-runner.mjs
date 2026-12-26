import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

function node(...args) {
  execFileSync(process.execPath, args, { stdio: 'inherit' });
}

function npm(script, ...args) {
  if (!process.env.npm_execpath) throw Error('Run this plan through npm test.');
  node(process.env.npm_execpath, 'run', script, ...(args.length ? ['--', ...args] : []));
}

function batches(files) {
  const groups = [[]];
  let size = 0;
  for (const file of files) {
    if (size + file.length > 24000) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1).push(file);
    size += file.length + 3;
  }
  return groups;
}

function runSuites(files, dir) {
  for (const [index, batch] of batches(files).entries()) {
    const report = join(dir, `vitest-${index}.json`);
    node(
      'node_modules/vitest/vitest.mjs',
      'run',
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${report}`,
      ...batch,
    );
    const actual = new Set(
      JSON.parse(readFileSync(report, 'utf8')).testResults.map((result) =>
        relative(process.cwd(), result.name).replaceAll('\\', '/'),
      ),
    );
    if (actual.size !== batch.length || batch.some((file) => !actual.has(file)))
      throw Error(`Vitest selection differed from plan. See ${report}`);
  }
}

export async function execute({ plan, opts, dir, record, save, checkLinks }) {
  const pending = new Set(plan.remote);
  const run = (name, job) => {
    record.current = name;
    save();
    job();
    record.passed.push(name);
    delete record.current;
    save();
  };
  let built = false;
  const buildStories = () => {
    if (!built) {
      npm('storybook:build');
      built = true;
    }
  };
  const proof = (mode) =>
    node(
      'tools/verification/network-runtime-proof.mjs',
      '--mode',
      mode,
      '--output',
      join(dir, mode),
    );
  const jobs = {
    verify: () => {
      npm('verify');
      built = true;
    },
    links: () => checkLinks(plan.docs),
    boundaries: () => npm('check:boundaries'),
    typecheck: () => npm('typecheck'),
    tray: () => npm('tray:check'),
    vitest: () => {
      if (
        plan.suites.some((file) => /\/(story-isolation|story-render-judge)\.test\.ts$/.test(file))
      )
        buildStories();
      runSuites(plan.suites, dir);
    },
    stories: () => {
      buildStories();
      if (plan.full) npm('storybook:check', '--all');
      else for (const batch of batches(plan.stories)) npm('storybook:check', '--only', ...batch);
    },
    network: () => {
      if (!plan.full) npm('build');
      npm('build:network:server');
      npm('build:network:client');
      if (!existsSync('apps/desktop/packaging/vendor/hc/conduit-hc') && process.env.CI)
        node('apps/desktop/packaging/fetch-runtime.mjs');
      proof('same-host');
    },
  };
  for (const name of plan.lanes) run(name, jobs[name]);
  if (opts.baseline && pending.has('compatibility')) {
    run('compatibility', () => npm('test:compatibility:builds', opts.baseline));
    pending.delete('compatibility');
  }
  if (opts['two-machines'] && pending.has('two-machines')) {
    run('two-machines', () => proof('two-machines'));
    pending.delete('two-machines');
  }
  if (opts.remote && pending.has('windows')) {
    const { runHosted } = await import('./test-hosted.mjs');
    run('hosted', () => {
      record.hosted = runHosted(plan.head, plan);
    });
    for (const name of ['windows', 'macos', 'linux']) pending.delete(name);
  }
  return [...pending];
}
