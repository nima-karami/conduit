/**
 * Starts a Mac job again when GitHub had no machine for it (restart-mac-jobs.yml). GitHub gives up
 * after about 15 minutes, and then a release or a night has no result although nothing was tested.
 *
 * One job per attempt, by its id: "re-run failed jobs" would also repeat a test that failed. When a run
 * lost two, the end of the next attempt restarts the other.
 */
import { pathToFileURL } from 'node:url';
import { actionsApi, allPages, runGh } from './ci-artifact.mjs';
import { failedTest } from './ci-mac-proof.mjs';

/** Every attempt counts, also one that a person started. GitHub's own limit is 50. */
export const MAX_RESTARTS = 8;

/** A Mac job that no machine ever took. Whatever got a machine is final: failedTest. */
export const gotNoMac = (job) =>
  job.conclusion === 'cancelled' &&
  !failedTest(job) &&
  (job.labels ?? []).some((label) => label.startsWith('macos-'));

/**
 * The job to restart in a finished run, or why there is none. A run that a person stopped, or that a
 * newer push replaced, ends as `cancelled`; one that GitHub had no machine for ends as `failure`.
 */
export function macRestart(run, jobs, runsBeside) {
  const none = (reason) => ({ job: null, reason });
  if (run.status !== 'completed') return none('the run has not ended');
  if (run.conclusion !== 'failure') return none(`the run ended as ${run.conclusion}`);
  const job = jobs.find(gotNoMac);
  if (!job) return none('every Mac job got a machine');
  if (run.run_attempt > MAX_RESTARTS)
    return none(`${job.name} got no machine in ${run.run_attempt} attempts`);
  // Restarting the older one could also cancel the newer, which shares its concurrency group.
  const newer = runsBeside.find(
    (other) =>
      other.id > run.id && other.head_repository?.full_name === run.head_repository?.full_name,
  );
  if (newer) return none(`a newer run took its place: ${newer.html_url}`);
  return { job, reason: `${job.name} got no machine in attempt ${run.run_attempt}` };
}

export function restartMacJob(repo, runId, gh = runGh) {
  const run = actionsApi(repo, `actions/runs/${runId}`, gh);
  const jobs = allPages(repo, `actions/runs/${runId}/attempts/${run.run_attempt}/jobs`, 'jobs', gh);
  const beside = new URLSearchParams({ branch: run.head_branch, event: run.event, per_page: '50' });
  const { workflow_runs: runsBeside } = actionsApi(
    repo,
    `actions/workflows/${run.workflow_id}/runs?${beside}`,
    gh,
  );
  const { job, reason } = macRestart(run, jobs, runsBeside);
  // GitHub restarts what depends on the job too. In a release the signed build then asks for approval again.
  if (job) gh(['api', '--method', 'POST', `repos/${repo}/actions/jobs/${job.id}/rerun`]);
  return `${job ? 'Restarted' : 'Nothing to restart'}: ${reason} (${run.html_url})`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(restartMacJob(process.env.GITHUB_REPOSITORY, process.env.RUN_ID));
