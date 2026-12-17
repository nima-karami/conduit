import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  boundToTree,
  eligibleFullResult,
  findReleaseProof,
  findReleaseScopeProof,
  findReleaseTreeProof,
  flakyReleaseLine,
  previousReleaseBase,
  provesFullTree,
  provesReleaseTree,
  rerunOnTree,
  scopeProof,
} from '../e2e/ci-full-proof.mjs';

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
  const artifact = (id: number) => ({ id, name, expired: false, workflow_run: { id } });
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
    const gh = vi.fn((args: string[]) => {
      if (args.includes('--paginate')) {
        expect(args).toContain('--slurp');
        return JSON.stringify([
          { artifacts: [{ ...artifact(1), expired: true }, artifact(2), artifact(3)] },
          { artifacts: [artifact(42)] },
        ]);
      }
      if (args[0] === 'api') {
        if (args[1].endsWith('/2')) throw new Error('artifact run no longer exists');
        if (args[1].endsWith('/3')) return JSON.stringify({ ...valid, id: 3, run_attempt: 2 });
        if (args[1].endsWith('/42')) return JSON.stringify(valid);
      }
      expect(args.slice(0, 7)).toEqual(['run', 'download', '42', '-R', repo, '-n', name]);
      writeFileSync(
        join(args[8], 'result.json'),
        JSON.stringify({
          sha: valid.head_sha,
          runId: 42,
          selection: 'full',
          status: 'passed',
          results: fullRows,
        }),
      );
      return '';
    });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(findReleaseTreeProof(repo, tree, gh, inventory)).toEqual(valid);
      expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('artifact 2'));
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
  const scopeRun = { id: 100 };
  const scope = (
    results: object[],
    names = ['cwd', 'platform', 'excluded', 'scrollback-inrun'],
  ) => ({
    run: scopeRun,
    result: {
      runId: 100,
      selection: 'affected',
      base,
      affected: { kind: 'names', names },
      results,
    },
  });
  const rerun = (id: number, of: number, results: object[]) => ({
    run: { id },
    result: { runId: id, selection: 'names', rerunOf: of, results },
  });
  const proof = (evidence: { run: { id: number }; result: unknown }[], at = base) =>
    scopeProof(evidence, { base: at }, inventory);
  const flaky = { name: 'cwd', status: 'FLAKY', attempts: 2 };

  it('accepts a set whose every scenario passed clean on the first run', () => {
    expect(proof([scope(fullRows)])).toEqual({ run: scopeRun, reruns: [], rerunCleared: [] });
  });

  it('rejects a FLAKY or failed scenario in the set', () => {
    for (const row of [
      flaky,
      { name: 'cwd', status: 'FAIL', attempts: 2 },
      { name: 'cwd', status: 'PASS', attempts: 2 },
    ]) {
      expect(proof([scope([row, ...fullRows.slice(1)])])).toBeNull();
    }
    expect(proof([scope(fullRows.slice(1))])).toBeNull();
  });

  it('accepts once the first rerun on the same tree passes the flaky scenario clean, and names it', () => {
    const first = scope([flaky, ...fullRows.slice(1)]);
    const clean = { name: 'cwd', status: 'PASS', attempts: 1 };
    const found = proof([first, rerun(101, 100, [clean])]);
    expect(found).toEqual({ run: scopeRun, reruns: [{ id: 101 }], rerunCleared: ['cwd'] });
    expect(found && flakyReleaseLine(found)).toBe('flaky on this release, needs a fix: cwd');
    expect(flakyReleaseLine({ rerunCleared: [] })).toBeNull();
  });

  it('ignores a second rerun of the same scenario, in the chain or beside it', () => {
    const first = scope([flaky, ...fullRows.slice(1)]);
    const clean = { name: 'cwd', status: 'PASS', attempts: 1 };
    expect(proof([first, rerun(101, 100, [flaky]), rerun(102, 101, [clean])])).toBeNull();
    expect(proof([first, rerun(102, 100, [clean]), rerun(101, 100, [flaky])])).toBeNull();
  });

  it('clears different scenarios in different reruns, once each', () => {
    const platformFlaky = { name: 'platform', status: 'FLAKY', attempts: 2 };
    const first = scope([flaky, platformFlaky, ...fullRows.slice(2)]);
    const found = proof([
      first,
      rerun(101, 100, [{ name: 'cwd', status: 'PASS', attempts: 1 }, platformFlaky]),
      rerun(102, 101, [{ name: 'platform', status: 'PASS', attempts: 1 }]),
    ]);
    expect(found).toBeNull();
    const split = proof([
      first,
      rerun(101, 100, [{ name: 'cwd', status: 'PASS', attempts: 1 }]),
      rerun(102, 101, [{ name: 'platform', status: 'SKIP', attempts: 1 }]),
    ]);
    expect(split?.rerunCleared).toEqual(['cwd', 'platform']);
  });

  it('counts the earliest rerun on the tree whatever run it repeated, but never a repeat row', () => {
    const first = scope([flaky, ...fullRows.slice(1)]);
    expect(
      proof([first, rerun(101, 55, [{ name: 'cwd', status: 'PASS', attempts: 1 }])]),
    ).toMatchObject({ reruns: [{ id: 101 }], rerunCleared: ['cwd'] });
    expect(
      proof([first, rerun(101, 100, [{ name: 'cwd', status: 'PASS', attempts: 1, attempt: 1 }])]),
    ).toBeNull();
  });

  it('a second scope run on the tree cannot hide a flake from the first', () => {
    const flakyScope = scope([flaky, ...fullRows.slice(1)]);
    const cleanScope = { run: { id: 200 }, result: { ...scope(fullRows).result, runId: 200 } };
    const found = proof([flakyScope, cleanScope]);
    expect(found).toEqual({ run: { id: 200 }, reruns: [], rerunCleared: ['cwd'] });
    expect(found && flakyReleaseLine(found)).toBe('flaky on this release, needs a fix: cwd');
  });

  it('a rerun in a second chain does not reset the once-per-tree count', () => {
    const clean = { name: 'cwd', status: 'PASS', attempts: 1 };
    const second = {
      run: { id: 200 },
      result: { ...scope([flaky, ...fullRows.slice(1)]).result, runId: 200 },
    };
    expect(
      proof([
        scope([flaky, ...fullRows.slice(1)]),
        rerun(101, 100, [flaky]),
        second,
        rerun(201, 200, [clean]),
      ]),
    ).toBeNull();
  });

  it('lists the scenarios already rerun on the tree', () => {
    expect(
      rerunOnTree([
        scope([flaky]),
        rerun(101, 100, [flaky, { name: 'platform', status: 'PASS', attempts: 1 }]),
        rerun(102, 55, [{ name: 'cwd', status: 'PASS', attempts: 1 }]),
      ]),
    ).toEqual(['cwd', 'platform']);
  });

  it('accepts with a FLAKY scenario outside the set', () => {
    const results = [...fullRows, { name: 'outside', status: 'FLAKY', attempts: 2 }];
    expect(proof([scope(results, ['cwd', 'platform'])])).not.toBeNull();
    expect(proof([scope([flaky, ...fullRows.slice(1)], ['platform', 'excluded'])])).not.toBeNull();
  });

  it('rejects another diff base, a names run alone, and a run with no recorded set', () => {
    expect(proof([scope(fullRows)], 'c'.repeat(40))).toBeNull();
    const named = { run: scopeRun, result: { ...scope(fullRows).result, selection: 'names' } };
    expect(proof([named])).toBeNull();
    const unrecorded = {
      run: scopeRun,
      result: { ...scope(fullRows).result, affected: undefined },
    };
    expect(proof([unrecorded])).toBeNull();
    expect(scopeProof([scope(fullRows)], { base: '' }, inventory)).toBeNull();
  });

  it('an empty set proves nothing: the release needs a full run', () => {
    expect(proof([scope([], [])])).toBeNull();
    const none = scope(fullRows, ['cwd']);
    expect(
      proof([{ ...none, result: { ...none.result, affected: { kind: 'none', names: ['cwd'] } } }]),
    ).toBeNull();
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

    it('binds a first-attempt dispatch on the tree, whatever its conclusion', () => {
      expect(boundToTree(run, result, where)).toBe(true);
    });

    it('rejects a tree mismatch, a re-attempt, another workflow, repository or event, and uncorrelated results', () => {
      for (const override of [
        { head_commit: { tree_id: 'another-tree' } },
        { run_attempt: 2 },
        { path: '.github/workflows/release.yml' },
        { head_repository: { full_name: 'fork/repo' } },
        { event: 'schedule' },
      ]) {
        expect(boundToTree({ ...run, ...override }, result, where)).toBe(false);
      }
      for (const bad of [null, { ...result, runId: 7 }, { ...result, sha: 'other' }]) {
        expect(boundToTree(run, bad, where)).toBe(false);
      }
    });
  });

  describe('lookup', () => {
    const repo = 'owner/repo';
    const tree = 'a'.repeat(40);
    const name = `e2e-tree-${tree}`;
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
    const results: Record<number, object> = {
      100: {
        runId: 100,
        sha: 'sha-100',
        selection: 'affected',
        base,
        affected: { kind: 'names', names: ['cwd'] },
        results: [flaky],
      },
      101: {
        runId: 101,
        sha: 'sha-101',
        selection: 'names',
        rerunOf: 100,
        results: [{ name: 'cwd', status: 'PASS', attempts: 1 }],
      },
      102: {
        runId: 102,
        sha: 'sha-102',
        selection: 'names',
        rerunOf: 100,
        results: [{ name: 'cwd', status: 'PASS', attempts: 1 }],
      },
    };
    const gh = (runs: Record<number, object>) =>
      vi.fn((args: string[]) => {
        if (args.includes('--paginate')) {
          if (args.at(-1)?.includes('e2e-full-')) return '[{"artifacts":[]}]';
          return JSON.stringify([
            {
              artifacts: Object.keys(runs).map((id) => ({
                id: Number(id),
                name,
                expired: false,
                workflow_run: { id: Number(id) },
              })),
            },
          ]);
        }
        if (args[0] === 'api') return JSON.stringify(runs[Number(args[1].split('/').at(-1))]);
        writeFileSync(join(args[8], 'result.json'), JSON.stringify(results[Number(args[2])]));
        return '';
      });

    it('finds the scope run and its rerun on the tree', () => {
      const found = findReleaseScopeProof(
        repo,
        tree,
        base,
        gh({ 100: runOf(100), 101: runOf(101) }),
        inventory,
      );
      expect(found?.run.id).toBe(100);
      expect(found?.reruns.map((r) => r.id)).toEqual([101]);
      const either = findReleaseProof(
        repo,
        tree,
        base,
        gh({ 100: runOf(100), 101: runOf(101) }),
        inventory,
      );
      expect(either).toMatchObject({ kind: 'scope', run: { id: 100 } });
    });

    it('ignores a rerun dispatched on another tree or re-attempted', () => {
      for (const bad of [{ head_commit: { tree_id: 'f'.repeat(40) } }, { run_attempt: 2 }]) {
        expect(
          findReleaseScopeProof(
            repo,
            tree,
            base,
            gh({ 100: runOf(100), 102: runOf(102, bad) }),
            inventory,
          ),
        ).toBeNull();
      }
    });

    it('without a previous release only the full proof counts', () => {
      expect(
        findReleaseProof(repo, tree, null, gh({ 100: runOf(100), 101: runOf(101) }), inventory),
      ).toBeNull();
    });
  });
});

describe('previous release base', () => {
  it('is the newest earlier stable vX.Y.Z tag by version, never a prerelease or the one being cut', () => {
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
    try {
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'one');
      expect(previousReleaseBase('v1.0.0', repo)).toBeNull();
      const first = git('rev-parse', 'HEAD');
      git('tag', '-a', 'v0.9.0', '-m', 'v0.9.0');
      git('commit', '-q', '--allow-empty', '-m', 'two');
      git('tag', 'not-a-release');
      expect(previousReleaseBase('v1.0.0', repo)).toBe(first);
      git('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
      expect(previousReleaseBase('v1.0.0', repo)).toBe(first);
      git('commit', '-q', '--allow-empty', '-m', 'three');
      git('tag', '-a', 'v1.1.0-rc.1', '-m', 'prerelease');
      git('tag', 'v1.0.10');
      expect(previousReleaseBase('v1.1.0', repo)).toBe(git('rev-parse', 'HEAD'));
      git('tag', '-d', 'v1.0.10');
      expect(previousReleaseBase('v1.1.0', repo)).toBe(git('rev-parse', 'v1.0.0^{commit}'));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
