import { execFileSync } from 'node:child_process';

const workflow = 'test-plan.yml';
const repo = 'repos/{owner}/{repo}';

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function cleanBranch(head) {
  if (git('rev-parse', 'HEAD') !== head) throw new Error('Hosted test requires the current HEAD');
  if (git('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')) {
    throw new Error('Hosted test requires a clean worktree, including untracked files');
  }
  const branch = git('branch', '--show-current');
  if (!branch) throw new Error('Hosted test requires a checked-out branch');
  return branch;
}

export function runHosted(head, plan = { full: true }) {
  const branch = cleanBranch(head);
  const ref = branch.split('/').map(encodeURIComponent).join('/');
  const remoteHead = gh('api', `${repo}/git/ref/heads/${ref}`, '--jq', '.object.sha');
  if (remoteHead !== head) throw new Error(`GitHub branch ${branch} does not point to ${head}`);

  const inputs = plan.full
    ? ['-f', 'scope=all']
    : plan.mode === 'focus'
      ? ['-f', 'scope=focus', '-f', `target=${plan.target}`]
      : ['-f', 'scope=changed', '-f', `base=${plan.base}`];
  const url = gh('workflow', 'run', workflow, '--ref', branch, ...inputs);
  // The dispatch response is the only way to identify this invocation among concurrent runs.
  const runId = /^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/actions\/runs\/([1-9]\d*)$/.exec(url)?.[1];
  if (!runId) throw new Error('GitHub CLI did not return a workflow run URL for this dispatch');

  function inspectRun() {
    const run = JSON.parse(gh('api', `${repo}/actions/runs/${runId}`));
    if (
      String(run.id) !== runId ||
      run.head_sha !== head ||
      run.head_branch !== branch ||
      run.event !== 'workflow_dispatch' ||
      run.path?.split('@')[0] !== `.github/workflows/${workflow}` ||
      run.html_url !== url ||
      run.run_attempt !== 1
    ) {
      throw new Error(`Hosted test run ${runId} does not match the dispatched workflow at ${head}`);
    }
    return run;
  }

  inspectRun();
  console.log(`Waiting for hosted test run ${url}`);
  execFileSync('gh', ['run', 'watch', runId, '--exit-status'], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const result = inspectRun();
  if (result.status !== 'completed' || result.conclusion !== 'success') {
    throw new Error(`Hosted test run ${runId} did not complete successfully`);
  }
  if (cleanBranch(head) !== branch)
    throw new Error('The local branch changed during the hosted test');
  return { runId, head };
}
