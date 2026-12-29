import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { THEMES } from '../../../packages/workspace/themes/registry';
import {
  changedSince,
  mergeProblems,
  planRender,
  renderJobs,
  shardCount,
  shardJobs,
  shardNames,
} from './render-plan.mjs';

const ids = Array.from({ length: 11 }, (_, index) => `story-${index}`);

it('rejects an empty exact selection', async () => {
  await expect(planRender({ only: [] })).rejects.toThrow('--only needs at least one story file');
});

describe('splitting the render', () => {
  it.each([1, 2, 3, 4])('checks scene shaders once across %i shards without Magenta', (total) => {
    const scene = 'surfaces-theme-scene--mist';
    const jobs = renderJobs([
      ...ids.slice(0, 5),
      scene,
      'surfaces-theme-scene--paper',
      ...ids.slice(5),
    ]);
    const assigned = shardNames(total).flatMap((shard) =>
      shardJobs(jobs, shard).filter(({ checkSceneShaders }) => checkSceneShaders),
    );
    expect(assigned).toEqual([{ id: scene, theme: 'liquid-night', checkSceneShaders: true }]);
  });

  it('rejects a full plan without theme scene stories', () => {
    expect(() => renderJobs(ids, 'all')).toThrow('needs at least one theme scene story');
  });

  it.each([1, 2, 4])('%i runners visit every story in every theme exactly once', (total) => {
    const jobs = renderJobs(ids);
    const split = shardNames(total).map((shard) => shardJobs(jobs, shard));
    expect(jobs).toHaveLength(ids.length * THEMES.length);
    expect(split.flat()).toHaveLength(jobs.length);
    expect(new Set(split.flat())).toEqual(new Set(jobs));
  });

  it.each(['0/4', '5/4', '1', '1/0', 'a/b'])('rejects shard %s', (shard) => {
    expect(() => shardJobs(renderJobs(ids), shard)).toThrow('Expected a shard');
  });

  it('uses no runner for no stories and at most four', () => {
    const perRunner = Math.floor(900 / THEMES.length);
    const stories = [0, 1, perRunner, perRunner + 1, 3 * perRunner + 1, 10 * perRunner];
    expect(stories.map(shardCount)).toEqual([0, 1, 1, 2, 4, 4]);
  });
});

describe('merging the reports', () => {
  const plan = { base: null, ids: ['a', 'b'], privateIds: ['x.tsx#Hidden'] };
  const visits = renderJobs(plan.ids).map(({ id, theme }) => `${id} [${theme}]`);
  const full = { visited: visits.slice(0, -1), renderedComponentIds: [] };
  const rest = { visited: visits.slice(-1), renderedComponentIds: ['x.tsx#Hidden'] };

  it('passes only when the runners together covered the plan', () => {
    expect(mergeProblems(plan, [full, rest])).toEqual([]);
    expect(mergeProblems(plan, [full])).toEqual([
      `${visits.at(-1)} was planned but never visited`,
      'Private component never rendered: x.tsx#Hidden',
    ]);
    expect(mergeProblems({ base: null, ids: [], privateIds: [] }, [])).toEqual([]);
  });

  it('requires the scene check even when an old report shows every story was visited', () => {
    const plan = { base: null, ids: ['surfaces-theme-scene--paper'], privateIds: [] };
    const visited = renderJobs(plan.ids).map(({ id, theme }) => `${id} [${theme}]`);
    const report = { visited, renderedComponentIds: [] };
    expect(mergeProblems(plan, [report])).toEqual([
      'The planned theme scene shader check was not run',
    ]);
    expect(mergeProblems(plan, [{ ...report, sceneShadersChecked: false }])).toHaveLength(1);
    expect(mergeProblems(plan, [{ ...report, sceneShadersChecked: true }])).toEqual([]);
  });

  it('needs no scene check for a partial plan with no theme scene stories', () => {
    const plan = { base: 'commit', ids: ['dashboard'], privateIds: [] };
    const jobs = renderJobs(plan.ids, plan.base);
    expect(jobs.some(({ checkSceneShaders }) => checkSceneShaders)).toBe(false);
    const visited = jobs.map(({ id, theme }) => `${id} [${theme}]`);
    expect(mergeProblems(plan, [{ visited, renderedComponentIds: [] }])).toEqual([]);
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
