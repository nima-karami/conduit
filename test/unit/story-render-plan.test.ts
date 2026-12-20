import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  changedSince,
  mergeProblems,
  renderJobs,
  shardCount,
  shardJobs,
  shardNames,
} from '../../storybook/checks/render-plan.mjs';

const ids = Array.from({ length: 11 }, (_, index) => `story-${index}`);

describe('splitting the render', () => {
  it.each([1, 2, 4])('%i runners visit every story in every theme exactly once', (total) => {
    const jobs = renderJobs(ids);
    const split = shardNames(total).map((shard) => shardJobs(jobs, shard));
    expect(jobs).toHaveLength(33);
    expect(split.flat()).toHaveLength(33);
    expect(new Set(split.flat())).toEqual(new Set(jobs));
  });

  it.each(['0/4', '5/4', '1', '1/0', 'a/b'])('rejects shard %s', (shard) => {
    expect(() => shardJobs(renderJobs(ids), shard)).toThrow('Expected a shard');
  });

  it('uses no runner for no stories and at most four', () => {
    expect([0, 1, 300, 301, 1184, 9000].map(shardCount)).toEqual([0, 1, 1, 2, 4, 4]);
  });
});

describe('merging the reports', () => {
  const plan = { ids: ['a'], privateIds: ['x.tsx#Hidden'] };
  const full = { visited: ['a [aero-dark]', 'a [aero]'], renderedComponentIds: [] };
  const rest = { visited: ['a [neon]'], renderedComponentIds: ['x.tsx#Hidden'] };

  it('passes only when the runners together covered the plan', () => {
    expect(mergeProblems(plan, [full, rest])).toEqual([]);
    expect(mergeProblems(plan, [full])).toEqual([
      'a [neon] was planned but never visited',
      'Private component never rendered: x.tsx#Hidden',
    ]);
    expect(mergeProblems({ ids: [], privateIds: [] }, [])).toEqual([]);
  });
});

describe('what counts as changed', () => {
  let repo: string;
  const pkg = { name: 'app', version: '1.0.0', scripts: { build: 'x' }, dependencies: { a: '1' } };
  const lock = { version: '1.0.0', packages: { '': { version: '1.0.0' }, a: { version: '1' } } };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const write = (package_: object, lockfile: object) => {
    writeFileSync(join(repo, 'package.json'), JSON.stringify(package_, null, 2));
    writeFileSync(join(repo, 'package-lock.json'), JSON.stringify(lockfile, null, 2));
  };
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'change');
  };
  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'conduit-render-plan-'));
    git('init', '-q', '-b', 'main');
    write(pkg, lock);
    commit();
    git('tag', 'base');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  const bumped = { ...pkg, version: '1.0.1' };
  const bumpedLock = {
    version: '1.0.1',
    packages: { ...lock.packages, '': { version: '1.0.1' } },
  };

  it('a release bump changes nothing a story can show', () => {
    write(bumped, bumpedLock);
    commit();
    expect(changedSince('base', repo)).toEqual([]);
  });

  it.each([
    ['a dependency', { ...bumped, dependencies: { a: '2' } }, bumpedLock, 'package.json'],
    ['a script', { ...bumped, scripts: { build: 'y' } }, bumpedLock, 'package.json'],
    [
      'a locked package version',
      bumped,
      { ...bumpedLock, packages: { ...bumpedLock.packages, a: { version: '2' } } },
      'package-lock.json',
    ],
  ])('%s still counts beside a release bump', (_, package_, lockfile, file) => {
    write(package_, lockfile);
    commit();
    expect(changedSince('base', repo)).toEqual([file]);
  });

  it('cannot narrow from a base that is not an ancestor', () => {
    git('switch', '-qc', 'side');
    write({ ...pkg, dependencies: { a: '2' } }, lock);
    commit();
    git('tag', 'elsewhere');
    git('switch', '-q', 'main');
    write(bumped, bumpedLock);
    commit();
    expect(changedSince('elsewhere', repo)).toBeNull();
    expect(changedSince('missing', repo)).toBeNull();
  });

  it('an uncommitted dependency change still counts', () => {
    write(bumped, bumpedLock);
    commit();
    write({ ...bumped, dependencies: { a: '2' } }, bumpedLock);
    expect(changedSince('base', repo)).toEqual(['package.json']);
  });
});
