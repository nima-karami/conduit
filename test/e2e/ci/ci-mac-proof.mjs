/**
 * release.yml's gate on the Mac files: the signed update test (mac-update.yml) must pass on the tree,
 * and a failure of it on the tree, in any run or attempt, blocks them as a failed scenario does.
 *
 *   before   refuse a blocked tree; otherwise say whether an earlier pass can be reused
 *   after    refuse a blocked tree again, now that this run's own test has run
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { actionsApi, allPages, requireTree, runGh } from './ci-artifact.mjs';

const DAY = 86_400_000;
/** How far back failures are looked for: as long as a run's e2e evidence is kept. */
const LOOKBACK_DAYS = 90;
/**
 * The jobs that are the test. Every job of mac-update.yml is; release.yml names its call `mac-update`,
 * so those jobs are `mac-update / <job>`. A rename or a matrix inside mac-update.yml stays covered.
 */
const TESTS = {
  'mac-update.yml': () => true,
  'release.yml': (job) => job.name.startsWith('mac-update / '),
  'test-plan.yml': (job) => job.name.startsWith('mac-update / '),
};

/**
 * A failure, a time limit, or a cancel after a runner took the job (a hung test stopped by hand, or a
 * limit GitHub reports as a cancel). Such a job can list no steps, so the runner is what shows it
 * began. A job no runner took ran nothing and says nothing, however long it waited for one.
 */
export function failedTest(job) {
  if (job.conclusion === 'failure' || job.conclusion === 'timed_out') return true;
  if (job.conclusion !== 'cancelled') return false;
  return (
    Boolean(job.runner_name) ||
    job.runner_id > 0 ||
    (job.steps ?? []).some((step) => step.conclusion && step.conclusion !== 'skipped')
  );
}

/**
 * The runner's macOS and Xcode move with no change in the tree, so a pass expires. A later attempt counts,
 * since a job no machine took is restarted: macGate has read every attempt for a failure before it asks.
 */
export function provesMacUpdate(run, { repo, tree, now }) {
  return (
    run.path === '.github/workflows/mac-update.yml' &&
    run.head_repository?.full_name === repo &&
    run.head_commit?.tree_id === tree &&
    run.conclusion === 'success' &&
    (run.event === 'workflow_dispatch' ||
      (run.event === 'schedule' && run.head_branch === 'main')) &&
    now - Date.parse(run.created_at) < 14 * DAY
  );
}

export function findMacUpdateProof(repo, tree, gh = runGh, now = Date.now()) {
  requireTree(tree);
  const path = 'actions/workflows/mac-update.yml/runs?status=success&per_page=100';
  const { workflow_runs: runs } = actionsApi(repo, path, gh);
  return runs.find((run) => provesMacUpdate(run, { repo, tree, now })) ?? null;
}

function replacedWhileWaiting(repo, run, gh) {
  if (
    run.run_attempt !== 1 ||
    run.event !== 'push' ||
    run.head_branch !== 'main' ||
    run.conclusion !== 'cancelled'
  )
    return false;
  const created = Date.parse(run.created_at);
  const cancelled = Date.parse(run.updated_at);
  if (!Number.isFinite(created) || !(cancelled >= created)) return false;
  const runs = allPages(
    repo,
    'actions/workflows/mac-update.yml/runs?branch=main&event=push',
    'workflow_runs',
    gh,
  );
  // GitHub records timestamps to seconds and the updates can come from different workers.
  const skewMs = 5_000;
  return runs.some((newer) => {
    const newerCreated = Date.parse(newer.created_at);
    return (
      newer.id > run.id &&
      newer.head_repository?.full_name === repo &&
      newer.event === 'push' &&
      newer.head_branch === 'main' &&
      newerCreated > created &&
      newerCreated <= cancelled + skewMs
    );
  });
}

/**
 * Every failed attempt of the test on `tree` in this repository, standalone or in a release run.
 * A fork's run is left out: it could block a release it has no part in.
 */
export function macUpdateFailures(repo, tree, gh = runGh, now = Date.now()) {
  requireTree(tree);
  const since = new Date(now - LOOKBACK_DAYS * DAY).toISOString().slice(0, 10);
  const failures = [];
  for (const [workflow, isTest] of Object.entries(TESTS)) {
    const dispatch = workflow === 'test-plan.yml' ? '&event=workflow_dispatch' : '';
    const path = `actions/workflows/${workflow}/runs?created=>=${since}${dispatch}`;
    for (const run of allPages(repo, path, 'workflow_runs', gh)) {
      if (run.head_repository?.full_name !== repo || run.head_commit?.tree_id !== tree) continue;
      for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
        const jobs = allPages(repo, `actions/runs/${run.id}/attempts/${attempt}/jobs`, 'jobs', gh);
        const finished = attempt < run.run_attempt || run.status === 'completed';
        // A finished test run with no job to read could be hiding a failure.
        if (
          workflow === 'mac-update.yml' &&
          finished &&
          !jobs.length &&
          !replacedWhileWaiting(repo, run, gh)
        )
          throw new Error(`${run.html_url}, attempt ${attempt}, lists no jobs`);
        for (const job of jobs.filter(isTest)) {
          if (failedTest(job))
            failures.push({ run: run.html_url, attempt, conclusion: job.conclusion });
        }
      }
    }
  }
  return failures;
}

/** @param {'before' | 'after'} phase */
export function macGate(phase, repo, tree, gh = runGh, now = Date.now()) {
  let failures;
  try {
    failures = macUpdateFailures(repo, tree, gh, now);
  } catch (error) {
    return {
      refused: true,
      lines: [`Could not read the earlier Mac update tests: ${error.message}`],
    };
  }
  if (failures.length) {
    return {
      refused: true,
      lines: [
        `The signed Mac update test failed on tree ${tree}, so its Mac files are not published:`,
        ...failures.map(
          ({ run, attempt, conclusion }) => `  ${conclusion} in ${run}, attempt ${attempt}`,
        ),
        'A rerun does not clear it. Fix it, commit, and release the new tree.',
      ],
    };
  }
  if (phase === 'after')
    return { refused: false, lines: ['No failed Mac update test on this tree'] };
  let run = null;
  try {
    run = findMacUpdateProof(repo, tree, gh, now);
  } catch (error) {
    return {
      refused: false,
      reused: false,
      lines: [`Could not look for an earlier pass: ${error.message}`],
    };
  }
  return {
    refused: false,
    reused: Boolean(run),
    lines: [
      run
        ? `The signed update test already passed for tree ${tree} in ${run.html_url}`
        : `No earlier pass of the signed update test for tree ${tree}: running it`,
    ],
  };
}

function main(phase) {
  if (phase !== 'before' && phase !== 'after')
    throw new Error('Usage: ci-mac-proof.mjs before | after');
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  const { refused, reused, lines } = macGate(phase, process.env.GITHUB_REPOSITORY, tree);
  console.log(lines.join('\n'));
  if (refused) process.exitCode = 1;
  else if (phase === 'before') appendFileSync(process.env.GITHUB_OUTPUT, `reused=${reused}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2]);
