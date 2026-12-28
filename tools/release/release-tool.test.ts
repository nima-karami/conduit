import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { changelogSection } from '../../packages/workspace/workbench/changelog';
import {
  describeNightlyStories,
  nextReleaseVersion,
  releaseChangelog,
  releaseReadme,
} from './release.mjs';

describe('release preparation', () => {
  const date = '2026-11-18';

  it('bumps patch or minor and resets patch on a minor bump', () => {
    expect(nextReleaseVersion('0.70.9', 'patch')).toBe('0.70.10');
    expect(nextReleaseVersion('0.70.9', 'minor')).toBe('0.71.0');
    expect(nextReleaseVersion('0.70.9', 'major')).toBe('1.0.0');
    expect(() => nextReleaseVersion('0.70.9-dev', 'patch')).toThrow();
  });

  it('preserves older notes and moves Unreleased bullets into the new dated version', () => {
    const older = '## [0.70.0] — 2026-11-17\n\n- An older change.\n';
    const prepared = releaseChangelog(
      `# Changelog\n\n## [Unreleased]\n\n### Fixed\n- Shipping this fix.\n\n${older}`,
      '0.70.1',
      date,
    );
    expect(prepared).toContain('## [Unreleased]\n\n## [0.70.1] — 2026-11-18');
    expect(changelogSection(prepared, '0.70.1')).toContain('- Shipping this fix.');
    expect(prepared.endsWith(older)).toBe(true);
  });

  it('redates the already authored next version and rejects conflicting or missing notes', () => {
    const planned = '## [0.70.1] — 2026-11-17\n\n- Planned fix.\n';
    expect(releaseChangelog(`## [Unreleased]\n\n${planned}`, '0.70.1', date)).toContain(
      '## [0.70.1] — 2026-11-18\n\n- Planned fix.',
    );
    expect(() =>
      releaseChangelog(`## [Unreleased]\n\n- New fix.\n\n${planned}`, '0.70.1', date),
    ).toThrow(/resolve/i);
    expect(() => releaseChangelog('## [Unreleased]\n\n', '0.70.1', date)).toThrow(/release note/i);
  });

  it('only edits the version on the README status line and rejects a stale marker', () => {
    const readme =
      '# Conduit\n\n> **Status:** early releases (`v0.70.0`).\n\nAlso v0.70.0 in prose.\n';
    expect(releaseReadme(readme, '0.70.0', '0.70.1')).toBe(
      readme.replace('(`v0.70.0`)', '(`v0.70.1`)'),
    );
    expect(() => releaseReadme(readme, '0.70.1', '0.70.2')).toThrow(/status/);
  });
});

describe('Release workflow', () => {
  it('inspects upstream results explicitly for every publish job descended from e2e', () => {
    const file = resolve('.github/workflows/release.yml');
    const jobs = parse(readFileSync(file, 'utf8')).jobs as Record<
      string,
      {
        needs?: string | string[];
        if?: string;
      }
    >;
    const downstream = new Set(['e2e']);
    for (const parent of downstream) {
      for (const [name, job] of Object.entries(jobs)) {
        if ([job.needs ?? []].flat().includes(parent)) downstream.add(name);
      }
    }
    expect([...downstream]).toEqual(expect.arrayContaining(['build-and-publish', 'build-linux']));
    downstream.delete('e2e');
    for (const name of downstream) {
      expect(jobs[name].if).toMatch(/!\s*cancelled\(\s*\)/);
      expect(jobs[name].if).toMatch(
        /needs(?:\.[\w-]+|\[['"][\w-]+['"]\])\.result\s*==\s*'success'/,
      );
    }
    expect(jobs['build-linux'].if).toContain("needs.build-and-publish.result == 'success'");
  });
});

describe('release proof wiring', () => {
  const workflow = (name: string) =>
    parse(readFileSync(resolve('.github/workflows', name), 'utf8'));

  it('the tag command and release.yml refuse on the same decision', () => {
    for (const file of ['tools/release/release.mjs', 'test/e2e/ci/ci-release-gate.mjs']) {
      const text = readFileSync(resolve(file), 'utf8');
      expect(text).toContain('releaseDecision(');
      expect(text).toContain('previousReleaseBase(');
    }
  });

  it('release.yml reads the results before the suite and again before anything is published', () => {
    const { jobs } = workflow('release.yml');
    const runs = (job: string) => jobs[job].steps.map((step: { run?: string }) => step.run);
    expect(runs('release-notes-check')).toContain('node test/e2e/ci/ci-release-gate.mjs before');
    expect(runs('e2e-verdict')).toContain('node test/e2e/ci/ci-release-gate.mjs after');
    expect(jobs['build-and-publish'].needs).toEqual(['gate', 'e2e-verdict']);
    expect(jobs['build-and-publish'].if).toContain("needs.e2e-verdict.result == 'success'");
    expect(jobs['build-and-publish'].if).toContain("needs.gate.result == 'success'");
  });

  it('release.yml gives a write token only to the jobs that publish', () => {
    const { permissions, jobs } = workflow('release.yml');
    expect(permissions).toEqual({ contents: 'read', actions: 'read' });
    const writers = Object.keys(jobs).filter(
      (name) => jobs[name].permissions?.contents === 'write',
    );
    // e2e publishes nothing, but GitHub refuses to start a workflow whose called one asks for
    // more than its caller has, and e2e.yml's ref clean-up jobs ask for write.
    expect(writers.sort()).toEqual([
      'build-and-publish',
      'build-linux',
      'build-mac',
      'e2e',
      'publish-lite',
    ]);
  });

  it('e2e.yml declares the rerun input and keeps every result, whatever the trigger or attempt', () => {
    const text = readFileSync(resolve('.github/workflows/e2e.yml'), 'utf8');
    const { on, jobs } = workflow('e2e.yml');
    expect(on.workflow_dispatch.inputs.rerun).toMatchObject({ type: 'string' });
    expect(text).toMatch(/^ {6}rerun:\s*$/m);
    const steps = jobs.report.steps as { id?: string; run?: string; if?: string }[];
    const keep = steps.find((step) => step.id === 'scope-proof');
    expect(keep?.run).toContain('e2e-tree-');
    expect(keep?.if).toBe('always()');
  });

  it('prints the nightly result before it creates the tag', () => {
    const text = readFileSync(resolve('tools/release/release.mjs'), 'utf8');
    const printed = text.indexOf('console.log(nightlyStories(repo))');
    expect(printed).toBeGreaterThan(-1);
    expect(printed).toBeLessThan(text.indexOf("git('tag', '-a'"));
  });

  it('tells the owner about a nightly render that is not passing', () => {
    const run = { head_sha: 'abcdef123', html_url: 'https://x/1' };
    const pending = { ...run, status: 'in_progress', conclusion: null };
    const red = { ...run, status: 'completed', conclusion: 'failure' };
    expect(describeNightlyStories([pending, red])).toContain('NOT PASSING (failure)');
    expect(describeNightlyStories([{ ...red, conclusion: 'success' }])).toContain('passed');
    expect(describeNightlyStories([])).toContain('no finished run');
  });
});

describe('release command guards', () => {
  const cli = resolve('tools/release/release.mjs');

  it.each(['author', 'committer'] as const)(
    'leaves the branch, index and worktree untouched when the %s identity is missing',
    (missing) => {
      const repo = mkdtempSync(join(tmpdir(), 'conduit-release-identity-'));
      const env = { ...process.env };
      for (const key of Object.keys(env)) {
        if (/^GIT_(AUTHOR|COMMITTER|CONFIG)(_|$)/.test(key) || key === 'EMAIL') delete env[key];
      }
      env.GIT_CONFIG_GLOBAL = join(repo, 'unused-global-config');
      env.GIT_CONFIG_NOSYSTEM = '1';
      const author = { GIT_AUTHOR_NAME: 'Release test', GIT_AUTHOR_EMAIL: 'test@example.com' };
      const committer = {
        GIT_COMMITTER_NAME: 'Release test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      };
      const git = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: repo,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      try {
        git('init', '-q', '-b', 'main');
        git('config', 'user.useConfigOnly', 'true');
        writeFileSync(join(repo, 'README.md'), '> **Status:** early releases (`v0.70.0`).\n');
        writeFileSync(join(repo, 'CHANGELOG.md'), '## [Unreleased]\n\n- Ship a fix.\n');
        writeFileSync(join(repo, 'package.json'), '{"version":"0.70.0"}\n');
        writeFileSync(
          join(repo, 'package-lock.json'),
          '{"version":"0.70.0","packages":{"":{"version":"0.70.0"}}}\n',
        );
        git('add', '.');
        execFileSync('git', ['commit', '-qm', 'seed'], {
          cwd: repo,
          env: { ...env, ...author, ...committer },
        });
        const head = git('rev-parse', 'HEAD');

        const result = spawnSync(process.execPath, [cli, 'patch', '--allow-non-main'], {
          cwd: repo,
          env: { ...env, ...(missing === 'author' ? committer : author) },
          encoding: 'utf8',
        });

        expect(result.status).toBe(1);
        expect(git('branch', '--show-current')).toBe('main');
        expect(git('branch', '--list', 'release/*')).toBe('');
        expect(git('rev-parse', 'HEAD')).toBe(head);
        expect(git('status', '--porcelain')).toBe('');
        expect(result.stderr).toContain('Set Git user.name and user.email');
        expect(result.stderr).toContain('GIT_AUTHOR_NAME');
        expect(result.stderr).toContain('GIT_COMMITTER_NAME');
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  it('rejects dirty releases, wrong tag branches, preparation away from origin/main and a main that is not pushed', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'conduit-release-guard-'));
    const remote = join(fixture, 'origin.git');
    const repo = join(fixture, 'repo');
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    const release = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], {
        cwd: repo,
        encoding: 'utf8',
      });
    try {
      execFileSync('git', ['init', '-q', '--bare', remote]);
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      git('config', 'user.name', 'Release test');
      git('config', 'user.email', 'test@example.com');
      git('config', 'commit.gpgsign', 'false');
      writeFileSync(join(repo, 'package.json'), '{"version":"0.70.0"}');
      git('add', 'package.json');
      git('commit', '-qm', 'seed');
      git('remote', 'add', 'origin', remote);
      git('push', '-q', 'origin', 'main');
      git('switch', '-qc', 'feature');

      expect(release('tag').stderr).toContain('Tag from the main branch');
      writeFileSync(join(repo, 'feature.txt'), 'change');
      expect(release('patch').stderr).toContain('Commit or stash');
      git('add', 'feature.txt');
      git('commit', '-qm', 'feature');
      expect(release('patch').stderr).toContain('Prepare from origin/main');
      expect(git('branch', '--show-current')).toBe('feature');

      // Merged here and not pushed: a tag would start a release of commits that GitHub's main doesn't have.
      git('switch', '-q', 'main');
      git('merge', '-q', '--ff-only', 'feature');
      git('branch', 'release/v0.70.0');
      expect(release('tag').stderr).toContain('Push main before tagging');
      git('push', '-q', 'origin', 'main');
      expect(release('tag').stderr).not.toContain('Push main');
      expect(git('tag', '--list')).toBe('');
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
