import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { fakeGh, runWithGh } from '../../helpers/ci-artifact-fixture';
import { findMacUpdateProof, macGate, provesMacUpdate } from './ci-mac-proof.mjs';

const scope = { repo: 'owner/repo', tree: 'a'.repeat(40), now: Date.parse('2026-12-20T00:00:00Z') };
const run = {
  id: 7,
  path: '.github/workflows/mac-update.yml',
  event: 'workflow_dispatch',
  head_branch: 'release/v1.0.0',
  head_repository: { full_name: scope.repo },
  head_commit: { tree_id: scope.tree },
  conclusion: 'success',
  run_attempt: 1,
  created_at: '2026-12-19T00:00:00Z',
};

describe('reusing the signed Mac update test', () => {
  it('accepts a dispatched run and the nightly on main', () => {
    expect(provesMacUpdate(run, scope)).toBe(true);
    const nightly = { ...run, event: 'schedule', head_branch: 'main' };
    expect(provesMacUpdate(nightly, scope)).toBe(true);
    // Restarted because no machine took it. A failure in the first attempt blocks the tree before this.
    expect(provesMacUpdate({ ...run, run_attempt: 2 }, scope)).toBe(true);
  });

  it.each([
    { path: '.github/workflows/mac-e2e.yml' },
    { head_repository: { full_name: 'fork/repo' } },
    { head_repository: null },
    { head_commit: { tree_id: 'b'.repeat(40) } },
    { conclusion: 'failure' },
    { conclusion: 'cancelled' },
    { conclusion: null },
    { event: 'pull_request' },
    { event: 'schedule', head_branch: 'feature' },
    { created_at: '2026-12-01T00:00:00Z' },
  ])('rejects %o', (patch) => {
    expect(provesMacUpdate({ ...run, ...patch }, scope)).toBe(false);
  });

  it('finds the matching run among others, or nothing', () => {
    const gh = (runs: object[]) => () => JSON.stringify({ workflow_runs: runs });
    const other = { ...run, id: 8, event: 'pull_request' };
    expect(findMacUpdateProof(scope.repo, scope.tree, gh([other, run]), scope.now)?.id).toBe(7);
    expect(findMacUpdateProof(scope.repo, scope.tree, gh([other]), scope.now)).toBeNull();
  });
});

describe('a failed signed Mac update test on the tree', () => {
  // 90 days before `scope.now`, as long as e2e evidence is kept.
  const since = 'created=>=2026-09-21';
  const tree = scope.tree;
  const passed = { ...run, status: 'completed', html_url: 'https://x/runs/7' };
  const tagRun = {
    ...run,
    id: 9,
    path: '.github/workflows/release.yml',
    event: 'push',
    run_attempt: 2,
    conclusion: null,
    status: 'in_progress',
    html_url: 'https://x/runs/9',
  };
  const began = [{ name: 'Set up job', conclusion: 'success' }];
  const job = (name: string, conclusion: string, steps = began) => ({ name, conclusion, steps });
  const lists = (over: Record<string, unknown> = {}) => ({
    [`actions/workflows/mac-update.yml/runs?${since}`]: [{ workflow_runs: [passed] }],
    [`actions/workflows/release.yml/runs?${since}`]: [{ workflow_runs: [tagRun] }],
    [`actions/workflows/test-plan.yml/runs?${since}&event=workflow_dispatch`]: [
      { workflow_runs: [] },
    ],
    'actions/workflows/mac-update.yml/runs?status=success': { workflow_runs: [passed] },
    'actions/runs/7/attempts/1/jobs': [{ jobs: [job('mac-update', 'success')] }],
    'actions/runs/9/attempts/1/jobs': [{ jobs: [job('mac-update / mac-update', 'success')] }],
    'actions/runs/9/attempts/2/jobs': [{ jobs: [job('mac-update / mac-update', 'success')] }],
    ...over,
  });
  const gate = (phase: 'before' | 'after', over = {}) =>
    macGate(phase, scope.repo, tree, fakeGh([], {}, lists(over)), scope.now);
  const failedIn = (key: string, name: string, conclusion = 'failure', steps = began) => ({
    [key]: [{ jobs: [job('build', 'success'), job(name, conclusion, steps)] }],
  });

  it('blocks a failed hosted update without treating the hosted workflow as release proof', () => {
    const plan = { ...passed, id: 11, path: '.github/workflows/test-plan.yml' };
    expect(provesMacUpdate(plan, scope)).toBe(false);
    expect(
      gate('before', {
        [`actions/workflows/test-plan.yml/runs?${since}&event=workflow_dispatch`]: [
          { workflow_runs: [plan] },
        ],
        ...failedIn('actions/runs/11/attempts/1/jobs', 'mac-update / mac-update'),
      }),
    ).toMatchObject({ refused: true });
  });

  it('reuses a pass, or lets this run test it, when nothing failed', () => {
    expect(gate('before')).toMatchObject({ refused: false, reused: true });
    expect(gate('after')).toMatchObject({ refused: false });
    const none = { 'actions/workflows/mac-update.yml/runs?status=success': { workflow_runs: [] } };
    expect(gate('before', none)).toMatchObject({ refused: false, reused: false });
  });

  it('reuses a pass after a restart only when the attempt before it got no machine', () => {
    const restarted = { ...passed, run_attempt: 2 };
    const second = (shape: object) => ({
      [`actions/workflows/mac-update.yml/runs?${since}`]: [{ workflow_runs: [restarted] }],
      'actions/workflows/mac-update.yml/runs?status=success': { workflow_runs: [restarted] },
      'actions/runs/7/attempts/1/jobs': [{ jobs: [{ ...shape, name: 'mac-update' }] }],
      'actions/runs/7/attempts/2/jobs': [{ jobs: [job('mac-update', 'success')] }],
    });
    expect(gate('before', second(neverTaken))).toMatchObject({ refused: false, reused: true });
    expect(gate('before', second(cancelledOnRunner))).toMatchObject({ refused: true });
    expect(gate('before', second(job('mac-update', 'failure')))).toMatchObject({ refused: true });
  });

  it.each([
    [
      'an earlier attempt of the tag run',
      'actions/runs/9/attempts/1/jobs',
      'mac-update / mac-update',
    ],
    ['a standalone run', 'actions/runs/7/attempts/1/jobs', 'mac-update'],
  ])(
    'blocks the Mac files after a failure in %s, and a rerun does not clear it',
    (_, key, name) => {
      for (const conclusion of ['failure', 'timed_out', 'cancelled']) {
        for (const phase of ['before', 'after'] as const) {
          const result = gate(phase, failedIn(key, name, conclusion));
          expect(result.refused).toBe(true);
          expect(result.lines.join('\n')).toContain(`${conclusion} in https://x/runs/`);
        }
      }
    },
  );

  it.each([
    ['a renamed job', 'actions/runs/7/attempts/1/jobs', 'signed-update'],
    ['a matrix entry', 'actions/runs/7/attempts/1/jobs', 'mac-update (macos-15)'],
    ['a job of the called workflow', 'actions/runs/9/attempts/1/jobs', 'mac-update / other'],
  ])('finds the failure of %s', (_, key, name) => {
    expect(gate('after', failedIn(key, name)).refused).toBe(true);
  });

  describe('a cancelled main run with no jobs', () => {
    const cancelled = {
      ...passed,
      event: 'push',
      head_branch: 'main',
      conclusion: 'cancelled',
      updated_at: '2026-12-19T00:00:30Z',
    };
    const newer = {
      ...cancelled,
      id: 8,
      created_at: '2026-12-19T00:00:31Z',
      head_commit: { tree_id: 'b'.repeat(40) },
    };
    const beside = 'actions/workflows/mac-update.yml/runs?branch=main&event=push';
    const main = (run = cancelled) => ({
      [`actions/workflows/mac-update.yml/runs?${since}`]: [{ workflow_runs: [run] }],
      'actions/runs/7/attempts/1/jobs': [{ jobs: [] }],
      'actions/runs/7/attempts/2/jobs': [{ jobs: [] }],
    });

    it('passes over a first attempt proven to have been replaced by a newer main push', () => {
      expect(
        gate('before', {
          ...main(),
          [beside]: [{ workflow_runs: [newer] }],
        }),
      ).toMatchObject({ refused: false, reused: true });
    });

    it.each([
      ['no newer run', []],
      ['a later push after cancellation', [{ ...newer, created_at: '2026-12-19T00:01:00Z' }]],
      ['a dispatch', [{ ...newer, event: 'workflow_dispatch' }]],
      ['a fork', [{ ...newer, head_repository: { full_name: 'fork/repo' } }]],
    ])('refuses when the lookup finds %s', (_, workflow_runs) => {
      expect(
        gate('before', {
          ...main(),
          [beside]: [{ workflow_runs }],
        }),
      ).toMatchObject({ refused: true, lines: [expect.stringContaining('lists no jobs')] });
    });

    it('refuses when the replacement lookup fails or the empty attempt was retried', () => {
      expect(gate('before', main()).refused).toBe(true);
      expect(
        gate('before', {
          ...main({ ...cancelled, run_attempt: 2 }),
          'actions/runs/7/attempts/1/jobs': [{ jobs: [job('mac-update', 'success')] }],
          [beside]: [{ workflow_runs: [newer] }],
        }).refused,
      ).toBe(true);
    });

    it('still blocks a cancelled job that began', () => {
      expect(
        gate('before', {
          ...main(),
          [beside]: [{ workflow_runs: [newer] }],
          'actions/runs/7/attempts/1/jobs': [
            { jobs: [{ ...cancelledOnRunner, name: 'mac-update' }] },
          ],
        }).refused,
      ).toBe(true);
    });
  });

  it('refuses a finished test run that lists no jobs', () => {
    const empty = { 'actions/runs/7/attempts/1/jobs': [{ jobs: [] }] };
    expect(gate('after', empty)).toMatchObject({
      refused: true,
      lines: [expect.stringContaining('https://x/runs/7, attempt 1, lists no jobs')],
    });
    // A tag run has no Mac job until it gets that far, and a test run still going has none yet.
    expect(gate('after', { 'actions/runs/9/attempts/1/jobs': [{ jobs: [] }] }).refused).toBe(false);
    const going = {
      ...empty,
      [`actions/workflows/mac-update.yml/runs?${since}`]: [
        { workflow_runs: [{ ...passed, status: 'in_progress' }] },
      ],
    };
    expect(gate('after', going).refused).toBe(false);
    // Any finished attempt, not only the last.
    const retried = {
      [`actions/workflows/mac-update.yml/runs?${since}`]: [
        { workflow_runs: [{ ...passed, run_attempt: 2, status: 'in_progress' }] },
      ],
      'actions/runs/7/attempts/1/jobs': [{ jobs: [] }],
      'actions/runs/7/attempts/2/jobs': [{ jobs: [] }],
    };
    expect(gate('after', retried)).toMatchObject({
      refused: true,
      lines: [expect.stringContaining('https://x/runs/7, attempt 1, lists no jobs')],
    });
  });

  // Shapes copied from GitHub's jobs API, names changed.
  const cancelledOnRunner = {
    conclusion: 'cancelled',
    created_at: '2026-08-10T21:34:53Z',
    started_at: '2026-08-10T21:34:55Z',
    completed_at: '2026-08-10T21:35:42Z',
    runner_id: 1000000548,
    runner_name: 'GitHub Actions 1000000548',
    runner_group_name: 'GitHub Actions',
    status: 'completed',
    steps: [],
  };
  const neverTaken = {
    conclusion: 'cancelled',
    created_at: '2026-08-06T21:13:34Z',
    started_at: '2026-08-06T21:13:34Z',
    completed_at: '2026-08-06T21:28:35Z',
    runner_id: 0,
    runner_name: '',
    runner_group_name: '',
    status: 'completed',
    steps: [],
  };
  const withJob = (shape: object) => ({
    'actions/runs/9/attempts/1/jobs': [{ jobs: [{ ...shape, name: 'mac-update / mac-update' }] }],
  });

  it('blocks on a test cancelled after a runner took it, even with no steps listed', () => {
    expect(gate('after', withJob(cancelledOnRunner)).refused).toBe(true);
    const { runner_name: _, ...byId } = cancelledOnRunner;
    expect(gate('after', withJob(byId)).refused).toBe(true);
    expect(gate('after', withJob({ ...cancelledOnRunner, runner_id: 0 })).refused).toBe(true);
  });

  it('ignores a cancelled test no runner took, however long it waited', () => {
    expect(gate('after', withJob(neverTaken)).refused).toBe(false);
  });

  it('is not blocked by a job no runner took, another job, another tree or a fork', () => {
    const name = 'mac-update / mac-update';
    const key = 'actions/runs/9/attempts/1/jobs';
    expect(gate('after', failedIn(key, name, 'cancelled', [])).refused).toBe(false);
    const skippedOnly = [{ name: 'Set up job', conclusion: 'skipped' }];
    expect(gate('after', failedIn(key, name, 'cancelled', skippedOnly)).refused).toBe(false);
    expect(gate('after', failedIn('actions/runs/9/attempts/1/jobs', 'build-mac')).refused).toBe(
      false,
    );
    const elsewhere = [
      { head_commit: { tree_id: 'b'.repeat(40) } },
      { head_repository: { full_name: 'fork/repo' } },
    ];
    for (const over of elsewhere) {
      const listed = {
        [`actions/workflows/release.yml/runs?${since}`]: [
          { workflow_runs: [{ ...tagRun, ...over }] },
        ],
      };
      const failing = failedIn('actions/runs/9/attempts/1/jobs', 'mac-update / mac-update');
      expect(gate('after', { ...listed, ...failing }).refused).toBe(false);
    }
  });

  // The command release.yml runs. It looks back from today, so the fixture's lists move with it.
  it.skipIf(process.platform === 'win32')('exits and reports accordingly', () => {
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
    const today = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const ours = { head_commit: { tree_id: tree }, created_at: new Date().toISOString() };
    const command = (phase: string, over: Record<string, unknown> = {}) => {
      const listed = { ...lists(over) };
      const moved: Record<string, unknown> = Object.fromEntries(
        Object.entries(listed).map(([key, value]) => [
          key.replace(since, `created=>=${today}`),
          value,
        ]),
      );
      const runs = (key: string) =>
        (moved[key] as { workflow_runs: object[] }[])[0].workflow_runs.map((r) => ({
          ...r,
          ...ours,
        }));
      for (const name of ['mac-update', 'release'])
        moved[`actions/workflows/${name}.yml/runs?created=>=${today}`] = [
          { workflow_runs: runs(`actions/workflows/${name}.yml/runs?created=>=${today}`) },
        ];
      moved['actions/workflows/mac-update.yml/runs?status=success'] = {
        workflow_runs: (
          moved['actions/workflows/mac-update.yml/runs?status=success'] as {
            workflow_runs: object[];
          }
        ).workflow_runs.map((r) => ({ ...r, ...ours })),
      };
      const repo = 'repos/owner/repo';
      return runWithGh(['test/e2e/ci/ci-mac-proof.mjs', phase], fakeGh([], {}, moved), [
        `${repo}/actions/workflows/mac-update.yml/runs?created=>=${today}&per_page=100`,
        `${repo}/actions/workflows/release.yml/runs?created=>=${today}&per_page=100`,
        `${repo}/actions/workflows/test-plan.yml/runs?created=>=${today}&event=workflow_dispatch&per_page=100`,
        `${repo}/actions/workflows/mac-update.yml/runs?status=success&per_page=100`,
        ...['7/attempts/1', '9/attempts/1', '9/attempts/2'].map(
          (attempt) => `${repo}/actions/runs/${attempt}/jobs?per_page=100`,
        ),
      ]);
    };
    const failed = failedIn('actions/runs/9/attempts/1/jobs', 'mac-update / mac-update');
    expect(command('before')).toEqual([0, 'reused=true']);
    const none = { 'actions/workflows/mac-update.yml/runs?status=success': { workflow_runs: [] } };
    expect(command('before', none)).toEqual([0, 'reused=false']);
    expect(command('after')).toEqual([0, '']);
    expect(command('before', failed)).toEqual([1, '']);
    expect(command('after', failed)).toEqual([1, '']);
  });

  it('refuses while the earlier tests cannot be read', () => {
    for (const phase of ['before', 'after'] as const)
      expect(
        gate(phase, { 'actions/runs/9/attempts/1/jobs': new Error('HTTP 502') }),
      ).toMatchObject({
        refused: true,
        lines: [expect.stringContaining('HTTP 502')],
      });
  });
});
