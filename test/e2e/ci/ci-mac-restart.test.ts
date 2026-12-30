import { describe, expect, it } from 'vitest';
import { fakeGh } from '../../helpers/ci-artifact-fixture';
import { gotNoMac, MAX_RESTARTS, macRestart, restartMacJob } from './ci-mac-restart.mjs';

// Shapes copied from GitHub's API, names changed.
const neverTaken = {
  id: 501,
  name: 'mac-update',
  conclusion: 'cancelled',
  labels: ['macos-latest'],
  runner_id: 0,
  runner_name: '',
  steps: [],
};
const took = { runner_id: 1000017117, runner_name: 'GitHub Actions 1000017117' };
const run = {
  id: 7,
  workflow_id: 70,
  event: 'push',
  head_branch: 'v1.0.0',
  head_repository: { full_name: 'owner/repo' },
  status: 'completed',
  conclusion: 'failure',
  run_attempt: 1,
  html_url: 'https://x/runs/7',
};

describe('a Mac job that never got a machine', () => {
  it('is one that GitHub cancelled with no runner and no steps', () => {
    expect(gotNoMac(neverTaken)).toBe(true);
    expect(gotNoMac({ ...neverTaken, steps: undefined, runner_name: null })).toBe(true);
  });

  it.each([
    ['failed on its machine', { ...took, conclusion: 'failure' }],
    ['ran out of time', { ...took, conclusion: 'timed_out' }],
    ['was cancelled on its machine, with no steps listed', took],
    ['was cancelled after a step, with no machine listed', { steps: [{ conclusion: 'success' }] }],
    ['failed with no machine listed', { conclusion: 'failure' }],
    ['passed', { ...took, conclusion: 'success' }],
    ['was skipped', { conclusion: 'skipped' }],
    ['still waits for an approval', { conclusion: null }],
    ['asked for another system', { labels: ['windows-latest'] }],
    ['asked for nothing we can read', { labels: undefined }],
  ])('is not one that %s', (_, over) => {
    expect(gotNoMac({ ...neverTaken, ...over })).toBe(false);
  });
});

describe('restarting it', () => {
  const restarts = (over = {}, jobs = [neverTaken], beside: (typeof run)[] = [run]) =>
    macRestart({ ...run, ...over }, jobs, beside);

  it('names the job, never the failed one beside it', () => {
    const failed = { ...neverTaken, ...took, id: 500, conclusion: 'failure' };
    expect(restarts({}, [failed, neverTaken]).job?.id).toBe(501);
    expect(restarts({}, [failed])).toEqual({ job: null, reason: 'every Mac job got a machine' });
  });

  it('leaves a run alone that someone stopped, that a push replaced, or that goes again', () => {
    for (const conclusion of ['cancelled', 'success', null])
      expect(restarts({ conclusion }).job, String(conclusion)).toBeNull();
    for (const status of ['queued', 'in_progress', 'waiting'])
      expect(restarts({ status }).job, status).toBeNull();
  });

  it('restarts a main push that got no Mac', () => {
    expect(restarts({ head_branch: 'main' }).job?.id).toBe(501);
  });

  it('stops after its last restart', () => {
    expect(MAX_RESTARTS).toBe(8);
    expect(restarts({ run_attempt: 8 }).job).not.toBeNull();
    expect(restarts({ run_attempt: 9 })).toEqual({
      job: null,
      reason: 'mac-update got no machine in 9 attempts',
    });
  });

  it('leaves it to a newer run of the same branch, but not to a fork or an older run', () => {
    const newer = { ...run, id: 8, html_url: 'https://x/runs/8' };
    expect(restarts({}, [neverTaken], [newer, run])).toEqual({
      job: null,
      reason: 'a newer run took its place: https://x/runs/8',
    });
    const fork = { ...newer, head_repository: { full_name: 'fork/repo' } };
    expect(restarts({}, [neverTaken], [fork, run, { ...run, id: 6 }]).job).not.toBeNull();
  });

  it('asks GitHub to restart that one job, read from the last attempt', () => {
    const sent: string[][] = [];
    const answer = (attempt: number, jobs: object[]) => {
      const lists = {
        'actions/runs/7': { ...run, run_attempt: attempt },
        [`actions/runs/7/attempts/${attempt}/jobs`]: [{ jobs: [] }, { jobs }],
        'actions/workflows/70/runs?branch=v1.0.0&event=push': { workflow_runs: [run] },
      };
      const read = fakeGh([], {}, lists);
      return (args: string[]) => {
        if (!args.includes('POST')) return read(args);
        sent.push(args);
        return '';
      };
    };
    expect(restartMacJob('owner/repo', 7, answer(2, [neverTaken]))).toBe(
      'Restarted: mac-update got no machine in attempt 2 (https://x/runs/7)',
    );
    expect(sent).toEqual([['api', '--method', 'POST', 'repos/owner/repo/actions/jobs/501/rerun']]);
    expect(restartMacJob('owner/repo', 7, answer(1, [{ ...neverTaken, ...took }]))).toBe(
      'Nothing to restart: every Mac job got a machine (https://x/runs/7)',
    );
    expect(sent).toHaveLength(1);
  });
});
