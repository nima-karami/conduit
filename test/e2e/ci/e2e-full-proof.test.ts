import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeGh, type Stored } from '../../helpers/ci-artifact-fixture';
import {
  boundToTree,
  describeDecision,
  eligibleFullResult,
  findReleaseTreeProof,
  previousReleaseBase,
  provesFullTree,
  provesReleaseTree,
  releaseDecision,
  reportsOnTree,
  scopeProof,
  treeBlockers,
} from './ci-full-proof.mjs';

const inventory = new Map([
  ['cwd', 'run'],
  ['platform', 'run'],
  ['excluded', 'excluded'],
  ['scrollback-inrun', 'quarantined'],
] as const);

const fullRows = [
  { name: 'cwd', status: 'PASS', attempts: 1 },
  { name: 'platform', status: 'SKIP', attempts: 1 },
  { name: 'excluded', status: 'EXCLUDED', attempts: 0 },
  { name: 'scrollback-inrun', status: 'QUARANTINED-FAIL', attempts: 1 },
];

describe('nightly full-tree evidence', () => {
  const tree = 'tree-a';
  const run = {
    id: 42,
    head_sha: 'tested',
    head_branch: 'main',
    conclusion: 'success',
    event: 'schedule',
    display_title: 'e2e full schedule',
    head_commit: { tree_id: tree },
  };
  const result = {
    runId: 42,
    sha: 'tested',
    selection: 'full',
    status: 'passed',
    results: [{ status: 'PASS' }],
  };

  it('accepts a successful scheduled full run on the same tree, including quarantined failures', () => {
    expect(provesFullTree(run, result, tree)).toBe(true);
    expect(
      provesFullTree(run, { ...result, results: [{ status: 'QUARANTINED-FAIL' }] }, tree),
    ).toBe(true);
  });

  it('rejects runs from different trees, titles, events or branches', () => {
    expect(provesFullTree(run, result, 'tree-b')).toBe(false);
    for (const override of [
      { conclusion: 'failure' },
      { event: 'push' },
      { event: 'workflow_dispatch' },
      { head_branch: 'release' },
      { display_title: 'e2e names schedule' },
    ]) {
      expect(provesFullTree({ ...run, ...override }, result, tree)).toBe(false);
    }
  });

  it('rejects partial results, failures and retry passes', () => {
    for (const bad of [
      null,
      { ...result, runId: 7 },
      { ...result, sha: 'different' },
      { ...result, selection: 'affected' },
      { ...result, status: 'failed' },
      { ...result, results: [{ status: 'FLAKY' }] },
      { ...result, results: [] },
    ]) {
      expect(provesFullTree(run, bad, tree)).toBe(false);
    }
  });
});

describe('release full-tree evidence', () => {
  const scope = { repo: 'owner/repo', tree: 'proven-tree' };
  const run = {
    id: 42,
    path: '.github/workflows/e2e.yml',
    event: 'workflow_dispatch',
    conclusion: 'success',
    head_repository: { full_name: scope.repo },
    head_commit: { tree_id: scope.tree },
    head_branch: 'ci/e2e/result',
    head_sha: 'tested-sha',
    display_title: 'e2e full key',
    run_attempt: 1,
  };
  const result = {
    runId: 42,
    sha: 'tested-sha',
    selection: 'full',
    status: 'passed',
    results: fullRows,
  };
  const proves = (candidate: typeof run, evidence: unknown, expected = scope) =>
    provesReleaseTree(candidate, evidence, expected, inventory);

  it.each(['PASS', 'QUARANTINED-FAIL'])(
    'accepts complete evidence with a declared quarantine status of %s',
    (status) => {
      const results = fullRows.map((row) =>
        row.name === 'scrollback-inrun' ? { ...row, status } : row,
      );
      const evidence = { ...result, results };
      expect(eligibleFullResult(evidence, inventory)).toBe(true);
      expect(proves(run, evidence)).toBe(true);
      expect(proves({ ...run, event: 'schedule', head_branch: 'main' }, evidence)).toBe(true);
    },
  );

  it('rejects missing, extra, duplicate or unknown scenario rows', () => {
    for (const results of [
      fullRows.slice(1),
      [...fullRows, fullRows[0]],
      [fullRows[0], ...fullRows.slice(0, 3)],
      [{ ...fullRows[0], name: 'unrecognized' }, ...fullRows.slice(1)],
      [null, ...fullRows.slice(1)],
    ]) {
      expect(proves(run, { ...result, results })).toBe(false);
    }
  });

  it('rejects undeclared quarantine, wrong exclusions, and non-first attempts', () => {
    for (const [index, patch] of [
      [0, { status: 'QUARANTINED-FAIL' }],
      [0, { attempts: 2 }],
      [0, { attempt: 1 }],
      [1, { status: 'EXCLUDED', attempts: 0 }],
      [1, { attempts: 2 }],
      [2, { status: 'PASS', attempts: 1 }],
      [2, { attempts: 1 }],
      [3, { attempts: 2 }],
    ] as const) {
      const results = fullRows.map((row, i) => (i === index ? { ...row, ...patch } : row));
      expect(proves(run, { ...result, results })).toBe(false);
    }
  });

  it('rejects different workflows, repositories and trees, reruns and unsuccessful conclusions', () => {
    for (const override of [
      { path: '.github/workflows/release.yml' },
      { head_repository: { full_name: 'fork/repo' } },
      { head_commit: { tree_id: 'another-tree' } },
      { run_attempt: 2 },
      { conclusion: 'failure' },
      { conclusion: 'cancelled' },
      { event: 'schedule', head_branch: 'feature' },
      { event: 'push' },
    ]) {
      expect(proves({ ...run, ...override }, result)).toBe(false);
    }
  });

  it('rejects missing and uncorrelated results, partial runs, and any failures or retries', () => {
    for (const bad of [
      null,
      { ...result, runId: 7 },
      { ...result, sha: 'another-sha' },
      { ...result, selection: 'names' },
      { ...result, status: 'failed' },
      { ...result, results: [] },
      { ...result, results: [{ status: 'PASS', attempts: 2 }] },
      ...['FAIL', 'FLAKY', 'TIMEOUT', 'INFRA'].map((status) => ({
        ...result,
        results: [{ ...fullRows[0], status }, ...fullRows.slice(1)],
      })),
    ]) {
      expect(proves(run, bad)).toBe(false);
    }
  });
});

describe('release evidence lookup', () => {
  const repo = 'owner/repo';
  const tree = 'a'.repeat(40);
  const name = `e2e-full-${tree}`;
  const valid = {
    id: 42,
    path: '.github/workflows/e2e.yml',
    event: 'workflow_dispatch',
    conclusion: 'success',
    head_repository: { full_name: repo },
    head_commit: { tree_id: tree },
    head_sha: 'tested-sha',
    run_attempt: 1,
  };

  it('continues past expired, missing and invalid artifacts on earlier pages', () => {
    const content = {
      sha: valid.head_sha,
      runId: 42,
      selection: 'full',
      status: 'passed',
      results: fullRows,
    };
    const stored = (id: number, expired = false) => ({
      id,
      name,
      runId: id,
      file: 'result.json',
      content,
      expired,
    });
    const gh = fakeGh([stored(99, true), stored(98), stored(97), stored(42)], {
      98: new Error('artifact run no longer exists'),
      97: { ...valid, id: 97, run_attempt: 2 },
      42: valid,
    });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(findReleaseTreeProof(repo, tree, gh, inventory)).toEqual(valid);
      expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('artifact 98'));
    } finally {
      warning.mockRestore();
    }
  });

  it('returns no proof for empty storage and exposes a lookup error to the workflow fallback', () => {
    expect(findReleaseTreeProof(repo, tree, () => '[{"artifacts":[]}]')).toBeNull();
    expect(() =>
      findReleaseTreeProof(repo, tree, () => {
        throw new Error('GitHub unavailable');
      }),
    ).toThrow('GitHub unavailable');
  });
});

describe('release proof by scope', () => {
  const base = 'b'.repeat(40);
  const all = ['cwd', 'platform', 'excluded', 'scrollback-inrun'];
  const clean = { name: 'cwd', status: 'PASS', attempts: 1 };
  const flaky = { name: 'cwd', status: 'FLAKY', attempts: 2 };
  const infra = { name: 'cwd', status: 'INFRA', attempts: 0 };
  const others = fullRows.slice(1);
  const scope = (results: object[], names = all, id = 100) => ({
    run: { id },
    result: { selection: 'affected', base, affected: { kind: 'names', names }, results },
  });
  const rerun = (id: number, results: object[]) => ({
    run: { id },
    result: { selection: 'names', rerunOf: 100, results },
  });
  const proof = (evidence: { run: { id: number }; result: unknown }[], at: string | null = base) =>
    scopeProof(evidence, { base: at }, inventory);

  it('accepts a set whose every scenario passed clean on the first run', () => {
    expect(proof([scope(fullRows)])).toEqual({ run: { id: 100 }, reruns: [], supplied: [] });
  });

  it.each([
    flaky,
    { name: 'cwd', status: 'FAIL', attempts: 2 },
    { name: 'cwd', status: 'TIMEOUT', attempts: 1 },
    { name: 'cwd', status: 'PASS', attempts: 2 },
    { name: 'cwd', status: 'QUARANTINED-FAIL', attempts: 1 },
    { name: 'cwd', status: 'something new', attempts: 1 },
  ])('a clean rerun never clears $status after $attempts attempt(s)', (row) => {
    const evidence = [scope([row, ...others]), rerun(101, [clean])];
    expect(proof(evidence)).toBeNull();
    expect(treeBlockers(evidence, inventory)).toMatchObject([
      { name: 'cwd', status: row.status, run: { id: 100 } },
    ]);
  });

  it('a failure blocks the tree wherever it happened', () => {
    const passed = scope(fullRows);
    for (const failing of [
      scope([flaky, ...others], all, 200),
      scope([flaky, ...others], all, 50),
      rerun(101, [flaky]),
      { run: { id: 102 }, result: { selection: 'names', results: [flaky] } },
      rerun(103, [clean, { name: 'cwd', status: 'FAIL', attempt: 7 }]),
    ]) {
      expect(proof([passed])).not.toBeNull();
      expect(proof([passed, failing])).toBeNull();
    }
    // Outside the affected set too: the app is the same one.
    expect(proof([scope([flaky, ...others], ['platform', 'excluded'])])).toBeNull();
  });

  it('a rerun supplies a scenario the runner never reported, as often as that takes', () => {
    const supplied = { run: { id: 100 }, reruns: [{ id: 102 }], supplied: ['cwd'] };
    for (const first of [scope([infra, ...others]), scope(others)]) {
      expect(proof([first])).toBeNull();
      expect(proof([first, rerun(101, [infra])])).toBeNull();
      expect(proof([first, rerun(101, [infra]), rerun(102, [clean])])).toEqual(supplied);
      expect(proof([first, rerun(101, [flaky]), rerun(102, [clean])])).toBeNull();
    }
  });

  it('passes of a --repeat run neither supply a scenario nor block one', () => {
    const repeated = rerun(101, [{ name: 'cwd', status: 'PASS', attempt: 1 }]);
    expect(proof([scope([infra, ...others]), repeated])).toBeNull();
    expect(proof([scope(fullRows), repeated])).not.toBeNull();
  });

  it('a full run with an unreported scenario is completed the same way, without a base', () => {
    const full = { run: { id: 90 }, result: { selection: 'full', results: [infra, ...others] } };
    expect(proof([full], null)).toBeNull();
    expect(proof([full, rerun(101, [clean])], null)).toMatchObject({ supplied: ['cwd'] });
  });

  it('quarantine is unchanged: a declared failure neither blocks nor needs a rerun', () => {
    expect(treeBlockers([scope(fullRows)], inventory)).toEqual([]);
  });

  it('rejects another diff base, a names run alone, an unrecorded set and a set with no pass', () => {
    expect(proof([scope(fullRows)], 'c'.repeat(40))).toBeNull();
    expect(proof([scope(fullRows)], null)).toBeNull();
    const { result } = scope(fullRows);
    for (const patch of [
      { selection: 'names' },
      { affected: undefined },
      { affected: { kind: 'none', names: ['cwd'] } },
      { affected: { kind: 'names', names: [] } },
      { affected: { kind: 'names', names: ['excluded'] } },
    ]) {
      expect(proof([{ run: { id: 100 }, result: { ...result, ...patch } }])).toBeNull();
    }
  });

  describe('tree binding', () => {
    const where = { repo: 'owner/repo', tree: 'proven-tree' };
    const run = {
      id: 100,
      path: '.github/workflows/e2e.yml',
      event: 'workflow_dispatch',
      conclusion: 'failure',
      head_repository: { full_name: where.repo },
      head_commit: { tree_id: where.tree },
      head_branch: 'ci/e2e/x',
      head_sha: 'tested-sha',
      display_title: 'e2e affected key',
      run_attempt: 1,
    };
    const result = { runId: 100, sha: 'tested-sha' };

    it('a first-attempt dispatch on the tree both proves and blocks, whatever its conclusion', () => {
      expect(boundToTree(run, result, where)).toBe(true);
      expect(reportsOnTree(run, result, where)).toBe(true);
    });

    it('a later attempt, the nightly and a tag run can block the tree but not prove it', () => {
      for (const override of [
        { run_attempt: 2 },
        { event: 'schedule' },
        { path: '.github/workflows/release.yml', event: 'push' },
        { path: '.github/workflows/test-plan.yml', event: 'workflow_dispatch' },
      ]) {
        expect(boundToTree({ ...run, ...override }, result, where)).toBe(false);
        expect(reportsOnTree({ ...run, ...override }, result, where)).toBe(true);
      }
    });

    it('a fork, another tree or workflow, and an uncorrelated result do neither', () => {
      for (const override of [
        { head_commit: { tree_id: 'another-tree' } },
        { path: '.github/workflows/verify.yml' },
        { head_repository: { full_name: 'fork/repo' } },
      ]) {
        expect(boundToTree({ ...run, ...override }, result, where)).toBe(false);
        expect(reportsOnTree({ ...run, ...override }, result, where)).toBe(false);
      }
      for (const bad of [null, { ...result, runId: 7 }, { ...result, sha: 'other' }]) {
        expect(boundToTree(run, bad, where)).toBe(false);
        expect(reportsOnTree(run, bad, where)).toBe(false);
      }
    });
  });

  describe('decision', () => {
    const repo = 'owner/repo';
    const tree = 'a'.repeat(40);
    const runOf = (id: number, over = {}) => ({
      id,
      path: '.github/workflows/e2e.yml',
      event: 'workflow_dispatch',
      head_repository: { full_name: repo },
      head_commit: { tree_id: tree },
      head_sha: `sha-${id}`,
      run_attempt: 1,
      html_url: `https://x/runs/${id}`,
      ...over,
    });
    const artifact = (runId: number, result: object | Error, id = runId) => ({
      id,
      name: `e2e-tree-${tree}`,
      runId,
      file: 'result.json',
      content: result instanceof Error ? result : { ...result, runId, sha: `sha-${runId}` },
    });
    const decide = (
      artifacts: Stored[],
      runs: Record<number, unknown>,
      at: string | null = base,
      lists: Record<string, unknown> = {},
      ownRun?: number,
    ) => releaseDecision(repo, tree, at, { gh: fakeGh(artifacts, runs, lists), inventory, ownRun });
    const affected = (rows: object[]) => scope(rows).result;

    it('names the accepted run, and the rerun that supplied an unreported scenario', () => {
      const decision = decide(
        [artifact(100, affected([infra, ...others])), artifact(101, rerun(101, [clean]).result)],
        { 100: runOf(100), 101: runOf(101) },
      );
      expect(decision).toMatchObject({ status: 'proven', kind: 'scope', supplied: ['cwd'] });
      const text = describeDecision(decision, tree);
      expect(text).toContain('https://x/runs/100');
      expect(text).toContain('the runner died before cwd reported; result from https://x/runs/101');
    });

    it('refuses a failure even beside a clean full run, and says to fix it on a new tree', () => {
      const passed = { selection: 'full', status: 'passed', results: fullRows };
      const full = { ...artifact(90, passed), name: `e2e-full-${tree}` };
      const runs = { 90: runOf(90, { conclusion: 'success' }), 101: runOf(101) };
      expect(decide([full], runs)).toMatchObject({ status: 'proven', kind: 'full' });
      const decision = decide([full, artifact(101, rerun(101, [flaky]).result)], runs);
      const text = describeDecision(decision, tree);
      expect(decision.status).toBe('blocked');
      expect(text).toContain('cwd: FLAKY in https://x/runs/101');
      expect(text).toContain('A rerun does not clear them');
      expect(text).toContain('npm run e2e:remote -- --release');
    });

    // Both attempts keep an artifact of the same name on the same run.
    it('sees the failed first attempt of a run whose second attempt passed', () => {
      const tagRun = runOf(300, {
        path: '.github/workflows/release.yml',
        event: 'push',
        run_attempt: 2,
      });
      const full = { selection: 'full', results: fullRows };
      const attempts = [
        artifact(300, full, 302),
        artifact(300, { ...full, results: [flaky, ...others] }, 301),
      ];
      expect(decide(attempts, { 300: tagRun }).status).toBe('blocked');
      expect(decide(attempts.slice(0, 1), { 300: tagRun }).status).toBe('missing');
    });

    it('does not call a tree proven while one of its results is unreadable', () => {
      const good = artifact(100, affected(fullRows));
      const runs = { 100: runOf(100), 101: runOf(101) };
      expect(decide([good], runs).status).toBe('proven');
      const decision = decide([good, artifact(101, new Error('HTTP 503'))], runs);
      expect(decision).toMatchObject({ status: 'unreadable' });
      expect(describeDecision(decision, tree)).toContain('HTTP 503');
    });

    it("ignores a fork's artifact, readable or not", () => {
      const fork = runOf(101, { head_repository: { full_name: 'fork/repo' } });
      const good = artifact(100, affected(fullRows));
      for (const content of [rerun(101, [flaky]).result, new Error('HTTP 503')]) {
        expect(decide([good, artifact(101, content)], { 100: runOf(100), 101: fork }).status).toBe(
          'proven',
        );
      }
    });

    describe('a run whose report was lost', () => {
      const all = fullRows.map(({ name }) => name);
      const marker = (runId: number) => ({
        id: runId * 10,
        name: `e2e-ran-${tree}`,
        runId,
        file: 'ran.json',
        content: { runId, plan: { shards: [{ index: 0, names: all }] } },
      });
      const journal = (runId: number, attempt: number, rows: object[] | Error) => ({
        id: runId * 10 + attempt,
        name: 'e2e-results-1',
        runId,
        file: `shard-1-attempt-${attempt}.json`,
        content: rows,
      });
      const at = (minute: number) => `2026-12-20T18:${minute}:00Z`;
      const shard = (started: string, conclusion: string, steps = true) => ({
        name: 'e2e / shard 1',
        status: 'completed',
        conclusion,
        started_at: started,
        steps: steps ? [{ name: 'Run scenarios', conclusion }] : [],
      });
      const attempt = (runId: number, number: number, start: string, jobs: object[]) => ({
        [`actions/runs/${runId}/attempts/${number}`]: { run_started_at: start },
        [`actions/runs/${runId}/attempts/${number}/jobs`]: [{ jobs }],
      });
      const runs = { 100: runOf(100), 200: runOf(200) };
      const good = artifact(200, affected(fullRows));
      const lost = attempt(100, 1, at(40), [shard(at(41), 'failure')]);

      it('still blocks the tree with the failure its shard wrote down', () => {
        const stored = [good, marker(100), journal(100, 1, [flaky, ...others])];
        expect(decide([good], runs).status).toBe('proven');
        expect(decide(stored, runs, base, lost)).toMatchObject({
          status: 'blocked',
          blockers: [{ name: 'cwd', status: 'FLAKY', run: { id: 100 } }],
        });
      });

      it('blocks every scenario of a shard that began and left no journal', () => {
        for (const job of [shard(at(41), 'failure'), shard(at(41), 'failure', false)]) {
          const lists = attempt(100, 1, at(40), [job]);
          const decision = decide([good, marker(100)], runs, base, lists);
          expect(decision.status).toBe('blocked');
          expect(describeDecision(decision, tree)).toContain('cwd: UNFINISHED');
        }
      });

      it('says nothing against the tree when no shard began, and never proves it', () => {
        const idle = attempt(100, 1, at(40), [shard(at(41), 'skipped')]);
        expect(decide([good, marker(100)], runs, base, idle).status).toBe('proven');
        const passed = [marker(100), journal(100, 1, fullRows)];
        const clean = attempt(100, 1, at(40), [shard(at(41), 'success')]);
        expect(decide(passed, runs, base, clean).status).toBe('missing');
      });

      it('refuses while the lost attempt cannot be read', () => {
        const jobs = 'actions/runs/100/attempts/1/jobs';
        const down = { ...lost, [jobs]: new Error('HTTP 502') };
        expect(decide([good, marker(100)], runs, base, down)).toMatchObject({
          status: 'unreadable',
          unreadable: [expect.stringContaining('run 100, attempt 1: HTTP 502')],
        });
        const unread = [good, marker(100), journal(100, 1, new Error('HTTP 503'))];
        expect(decide(unread, runs, base, lost).status).toBe('unreadable');
        const badMarker = { ...marker(100), content: new Error('HTTP 504') };
        expect(decide([good, badMarker], runs, base, lost).status).toBe('unreadable');
      });

      // The tag run's suite: attempt 1 lost its report, attempt 2 repeated what failed and went green.
      describe('on the tag itself', () => {
        const tagRun = runOf(300, {
          path: '.github/workflows/release.yml',
          event: 'push',
          run_attempt: 2,
        });
        const full = { selection: 'full', status: 'passed', results: fullRows };
        const second = artifact(300, { ...full, runAttempt: 2 });
        const copied = shard(at(41), 'failure');
        const lists = {
          ...attempt(300, 1, at(40), [shard(at(41), 'failure')]),
          ...attempt(300, 2, at(50), [shard(at(51), 'success')]),
        };
        const verdict = (stored: Stored[], over = {}) =>
          decide(stored, { 300: tagRun }, base, { ...lists, ...over }, 300);

        it('needs readable evidence for every attempt', () => {
          const failed = journal(300, 1, [flaky, ...others]);
          const passed = journal(300, 1, fullRows);
          expect(verdict([second, marker(300), failed]).status).toBe('blocked');
          expect(verdict([second, marker(300)]).status).toBe('blocked');
          expect(verdict([second, marker(300), passed])).toMatchObject({
            status: 'proven',
            run: { id: 300 },
          });
          const unread = { 'actions/runs/300/attempts/1': new Error('HTTP 500') };
          expect(verdict([second, marker(300), failed], unread).status).toBe('unreadable');
        });

        it('accepts only its own suite, complete and passed', () => {
          const passed = journal(300, 1, fullRows);
          const proof = (patch: object, ownRun?: number) =>
            decide(
              [artifact(300, { ...full, runAttempt: 2, ...patch }), marker(300), passed],
              { 300: tagRun },
              base,
              lists,
              ownRun,
            ).status;
          expect(proof({}, 300)).toBe('proven');
          expect(proof({}, 301)).toBe('missing');
          expect(proof({}, undefined)).toBe('missing');
          expect(proof({ status: 'infra' }, 300)).toBe('missing');
          expect(proof({ results: others }, 300)).toBe('missing');
        });

        it('a job copied from the first attempt is not counted as run again', () => {
          const rerunReport = attempt(300, 2, at(50), [copied]);
          const first = artifact(300, { ...full, runAttempt: 1 });
          expect(verdict([first, marker(300)], rerunReport).status).toBe('proven');
        });
      });
    });

    it('says what to run when nothing proves the tree yet', () => {
      const partial = decide([artifact(100, affected([infra, ...others]))], { 100: runOf(100) });
      expect(describeDecision(partial, tree)).toContain('--rerun 100');
      expect(describeDecision(decide([], {}), tree)).toContain('-- --release, or --full');
      expect(decide([artifact(100, affected(fullRows))], { 100: runOf(100) }, null).status).toBe(
        'missing',
      );
    });
  });
});

describe('previous release base', () => {
  it('is the newest earlier published stable release, never a refused tag or the one being cut', () => {
    const repo = mkdtempSync(join(tmpdir(), 'conduit-prev-tag-'));
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(repo, 'none'),
    };
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
    let published: object[] | Error = [];
    const previous = (tag: string) =>
      previousReleaseBase(tag, 'owner/repo', {
        cwd: repo,
        gh: fakeGh([], {}, { releases: published instanceof Error ? published : [published] }),
      });
    const release = (tag_name: string, over = {}) => ({
      tag_name,
      draft: false,
      prerelease: false,
      ...over,
    });
    try {
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'one');
      expect(previous('v1.0.0')).toBeNull();
      const first = git('rev-parse', 'HEAD');
      git('tag', '-a', 'v0.9.0', '-m', 'v0.9.0');
      git('commit', '-q', '--allow-empty', '-m', 'two');
      git('tag', 'not-a-release');
      published = ['v0.9.0', 'v1.0.0', 'v1.0.10', 'not-a-release'].map((tag) => release(tag));
      expect(previous('v1.0.0')).toBe(first);
      git('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
      expect(previous('v1.0.0')).toBe(first);
      git('commit', '-q', '--allow-empty', '-m', 'three');
      git('tag', '-a', 'v1.1.0-rc.1', '-m', 'prerelease');
      git('tag', 'v1.0.10');
      expect(previous('v1.1.0')).toBe(git('rev-parse', 'HEAD'));
      // Its release run was refused, so its changes are still unproven.
      published = [release('v1.0.0'), release('v0.9.0')];
      expect(previous('v1.1.0')).toBe(git('rev-parse', 'v1.0.0^{commit}'));
      for (const unpublished of [{ draft: true }, { prerelease: true }]) {
        published = [release('v1.0.10', unpublished), release('v1.0.0')];
        expect(previous('v1.1.0')).toBe(git('rev-parse', 'v1.0.0^{commit}'));
      }
      published = new Error('HTTP 502');
      expect(previous('v1.1.0')).toBeNull();
      published = ['v0.9.0', 'v1.0.0'].map((tag) => release(tag));
      git('tag', '-d', 'v1.0.10');
      expect(previous('v1.1.0')).toBe(git('rev-parse', 'v1.0.0^{commit}'));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
