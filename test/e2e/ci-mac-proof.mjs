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
/** How far back failures are looked for. Longer than a pass stays usable. */
const LOOKBACK_DAYS = 30;
const WORKFLOWS = ['mac-update.yml', 'release.yml'];
/** The test's job, run alone or called from release.yml. */
const TEST_JOB = /(?:^|\/ )mac-update$/;
const FAILED = new Set(['failure', 'timed_out']);

/** The runner's macOS and Xcode move with no change in the tree, so a pass expires. */
export function provesMacUpdate(run, { repo, tree, now }) {
  return (
    run.path === '.github/workflows/mac-update.yml' &&
    run.head_repository?.full_name === repo &&
    run.head_commit?.tree_id === tree &&
    run.conclusion === 'success' &&
    run.run_attempt === 1 &&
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

/**
 * Every failed attempt of the test on `tree` in this repository, standalone or in a release run.
 * A fork's run is left out: it could block a release it has no part in.
 */
export function macUpdateFailures(repo, tree, gh = runGh, now = Date.now()) {
  requireTree(tree);
  const since = new Date(now - LOOKBACK_DAYS * DAY).toISOString().slice(0, 10);
  const failures = [];
  for (const workflow of WORKFLOWS) {
    const path = `actions/workflows/${workflow}/runs?created=>=${since}`;
    for (const run of allPages(repo, path, 'workflow_runs', gh)) {
      if (run.head_repository?.full_name !== repo || run.head_commit?.tree_id !== tree) continue;
      for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
        const jobs = allPages(repo, `actions/runs/${run.id}/attempts/${attempt}/jobs`, 'jobs', gh);
        for (const job of jobs) {
          if (TEST_JOB.test(job.name) && FAILED.has(job.conclusion))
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
