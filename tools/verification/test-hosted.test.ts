import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const head = 'a'.repeat(40);
const branch = 'feature/network';
const runId = '12345';
const url = `https://github.com/example/conduit/actions/runs/${runId}`;
const ref = ['api', `repos/{owner}/{repo}/git/ref/heads/${branch}`, '--jq', '.object.sha'];
const dispatch = ['workflow', 'run', 'test-plan.yml', '--ref', branch, '-f', 'scope=all'];
const inspect = ['api', `repos/{owner}/{repo}/actions/runs/${runId}`];
const watch = ['run', 'watch', runId, '--exit-status'];
const status = ['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'];
const run = {
  id: Number(runId),
  head_sha: head,
  head_branch: branch,
  event: 'workflow_dispatch',
  path: `.github/workflows/test-plan.yml@refs/heads/${branch}`,
  html_url: url,
  run_attempt: 1,
};

function check(overrides: Record<string, unknown> = {}) {
  const settings = { dispatch, remote: head, checkout: head, branch, dirty: '', url, ...overrides };
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const settings = ${JSON.stringify(settings)};
      const calls = [];
      let watched = false;
      childProcess.execFileSync = (cmd, args) => {
        const command = JSON.stringify(args);
        if (cmd === 'git') {
          if (command === '["rev-parse","HEAD"]') return settings.checkout;
          if (command === ${JSON.stringify(JSON.stringify(status))}) return settings.dirty;
          if (command === '["branch","--show-current"]') return settings.branch;
        }
        if (cmd === 'gh') {
          calls.push(args);
          if (command === ${JSON.stringify(JSON.stringify(ref))}) return settings.remote;
          if (command === JSON.stringify(settings.dispatch)) return settings.url;
          if (command === ${JSON.stringify(JSON.stringify(inspect))}) return JSON.stringify({
            ...${JSON.stringify(run)},
            status: watched ? 'completed' : 'queued',
            conclusion: watched ? 'success' : null,
            ...settings.run,
            ...(watched ? settings.completed : {}),
          });
          if (command === ${JSON.stringify(JSON.stringify(watch))}) {
            if (settings.watchError) throw new Error(settings.watchError);
            watched = true;
            return '';
          }
        }
        throw new Error('Unexpected command ' + cmd + ' ' + args.join(' '));
      };
      syncBuiltinESMExports();
      const { runHosted } = await import('./test-hosted.mjs');
      console.log = () => {};
      try {
        process.stdout.write(JSON.stringify({ receipt: runHosted(${JSON.stringify(head)},settings.plan), calls }));
      } catch (error) {
        process.stdout.write(JSON.stringify({ error: error.message, calls }));
      }
      `,
    ],
    { cwd: __dirname, encoding: 'utf8' },
  );
  expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout);
}

describe('hosted test dispatch', () => {
  it('checks and watches only the newly dispatched run at the exact head', () => {
    expect(check()).toEqual({
      receipt: { runId, head },
      calls: [ref, dispatch, inspect, watch, inspect],
    });
  });

  it.each([
    [{ checkout: 'b'.repeat(40) }, /current HEAD/],
    [{ dirty: '?? notes.txt' }, /clean worktree/],
    [{ dirty: ' M tracked.txt' }, /clean worktree/],
    [{ branch: '' }, /checked-out branch/],
  ])('rejects local preconditions before calling GitHub', (settings, message) => {
    expect(check(settings)).toEqual({ error: expect.stringMatching(message), calls: [] });
  });

  it.each([
    [
      { mode: 'focus', target: 'apps/engine/sessions' },
      ['scope=focus', 'target=apps/engine/sessions'],
    ],
    [{ mode: 'changed', base: head }, ['scope=changed', `base=${head}`]],
  ])('preserves partial scope on dispatch %#', (plan, inputs) => {
    const expected = [...dispatch.slice(0, -2), ...inputs.flatMap((input) => ['-f', input])];
    expect(check({ plan, dispatch: expected })).toEqual({
      receipt: { runId, head },
      calls: [ref, expected, inspect, watch, inspect],
    });
  });

  it('rejects an unpublished head before dispatch', () => {
    expect(check({ remote: 'b'.repeat(40) })).toEqual({
      error: expect.stringMatching(/does not point/),
      calls: [ref],
    });
  });

  it('fails closed when dispatch returns no run URL', () => {
    expect(check({ url: '' })).toEqual({
      error: expect.stringMatching(/did not return/),
      calls: [ref, dispatch],
    });
  });

  it.each([{ head_sha: 'b'.repeat(40) }, { path: '.github/workflows/verify.yml' }])(
    'rejects an unrelated run before watching',
    (run) => {
      expect(check({ run })).toEqual({
        error: expect.stringMatching(/does not match/),
        calls: [ref, dispatch, inspect],
      });
    },
  );

  it('surfaces an unsuccessful watch', () => {
    expect(check({ watchError: 'watch failed' })).toEqual({
      error: 'watch failed',
      calls: [ref, dispatch, inspect, watch],
    });
  });

  it('requires completed success after watching', () => {
    expect(check({ completed: { conclusion: 'cancelled' } })).toEqual({
      error: expect.stringMatching(/did not complete successfully/),
      calls: [ref, dispatch, inspect, watch, inspect],
    });
  });
});
