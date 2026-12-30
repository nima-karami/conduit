import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { classifiesPlatformArea, jobPaths, selectJobs } from './ci-jobs.mjs';
import { selectImpact } from './test-impact.mjs';

const fixtures: { pr: number; files: string[]; selected: string[] }[] = JSON.parse(
  readFileSync('test/fixtures/ci/platform-job-changes.json', 'utf8'),
);

const selected = (files: string[], full = false) =>
  Object.entries(selectJobs(files, full).jobs).flatMap(([job, run]) => (run ? [job] : []));

describe('CI platform inputs', () => {
  it('classifies every app and package area', () => {
    const areas = ['apps', 'packages'].flatMap((root) =>
      readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => `${root}/${name}`),
    );
    expect(areas.filter((area) => !classifiesPlatformArea(area))).toEqual([]);
  });

  it('runs every platform job for an unclassified product area even with a unit owner', () => {
    const file = 'apps/new-app/main.ts';
    const suite = 'apps/new-app/main.test.ts';
    for (const root of ['apps', 'packages']) {
      const source = file.replace('apps', root);
      const test = suite.replace('apps', root);
      // The product rule applies independently of the unit planner's broad fallback.
      expect(selected([source, test], false)).toEqual(Object.keys(jobPaths));
      expect(selected([test], false)).toEqual([]);
    }
    expect(selected(['packages/client/loading/arrival.ts'])).toEqual([]);
  });

  it.each(fixtures)('replays PR $pr on the current tree', ({ files, selected: expected }) => {
    const inventory = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
      .split('\0')
      .filter((file) => existsSync(file));
    const { platformFull } = selectImpact({
      files,
      tracked: inventory,
      focus: false,
    });
    expect(selected(files, platformFull)).toEqual(expected);
  });

  it('keeps unconsumed docs, the changelog, stories, and unit tests out of platform jobs', () => {
    for (const file of [
      'docs/release/previews.md',
      'test/README.md',
      'CHANGELOG.md',
      'apps/engine/workbench/channel.test.ts',
      'test/e2e/ci/ci-main-health.test.ts',
      'tools/storybook/stories/components/shell/settings-page.stories.tsx',
    ]) {
      const { platformFull } = selectImpact({
        files: [file],
        tracked: [file],
        focus: false,
      });
      expect(selected([file], platformFull), file).toEqual([]);
    }
  });

  it('selects an owned scenario without widening the platform plan or narrowing unit coverage', () => {
    const file = 'test/e2e/scenarios/app-platform/paste-linux.e2e.mjs';
    const suite = 'apps/engine/workbench/channel.test.ts';
    const { full, platformFull, suites } = selectImpact({
      files: [file],
      tracked: [file, suite],
      focus: false,
    });
    expect(full).toBe(true);
    expect(suites).toEqual([suite]);
    expect(selected([file], platformFull)).toEqual(['linux-native']);
  });

  it('excludes tests the Mac remote workflow does not invoke', () => {
    expect(selected(['apps/engine/sessions/cwd-reporting.test.ts'])).toEqual([]);
  });

  it('selects every job for an unknown or deleted file and for planner changes', () => {
    for (const file of [
      'unknown-file',
      'apps/engine/deleted.test.ts',
      'tools/verification/ci-jobs.mjs',
    ]) {
      const { platformFull } = selectImpact({
        files: [file],
        tracked: ['tools/verification/ci-jobs.mjs'],
        focus: false,
      });
      expect(selected([file], platformFull)).toEqual(Object.keys(jobPaths));
    }
  });

  it.each([
    ['installation', 'network-install'],
    ['linux-native', 'linux-native'],
    ['mac-remote', 'mac-remote'],
  ])('selects every test that %s invokes', (job, workflow) => {
    const document = parse(readFileSync(`.github/workflows/${workflow}.yml`, 'utf8'));
    const commands = document.jobs[job].steps as { run?: string }[];
    const testFiles = commands.flatMap(({ run }) => {
      if (!run?.startsWith('npx vitest run ')) return [];
      return run
        .slice('npx vitest run '.length)
        .split(/\s+/)
        .filter((word) => /^(apps|packages|test|tools)\//.test(word))
        .flatMap((target) =>
          target.endsWith('.ts') ? [target] : globSync(`${target}/**/*.test.{ts,tsx}`),
        );
    });
    expect(testFiles.length).toBeGreaterThan(0);
    for (const file of testFiles) expect(selected([file]), file).toEqual([job]);
  });
});
