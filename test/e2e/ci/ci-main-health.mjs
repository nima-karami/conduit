import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { actionsApi, allPages, runGh } from './ci-artifact.mjs';
import { failedTest } from './ci-mac-proof.mjs';
import { gotNoMac, macRestart } from './ci-mac-restart.mjs';

const mainWorkflows = [
  'verify',
  'linux-native',
  'network-install',
  'mac-e2e',
  'mac-remote',
  'mac-update',
];

const link = (run) => `${run.head_sha.slice(0, 10)} ${run.html_url}`;
const command = (level, message) =>
  console.log(
    `::${level}::${message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`,
  );
const describeCommit = ({ sha, commit }) =>
  `${sha.slice(0, 10)} ${commit.message.split(/\r?\n/, 1)[0]}`;

function* mainRuns(repo, workflow, gh) {
  const path = `actions/workflows/${workflow}.yml/runs?branch=main&event=push&per_page=30`;
  for (let page = 1; ; page++) {
    const { workflow_runs: runs } = actionsApi(repo, `${path}&page=${page}`, gh);
    yield* runs.filter((run) => run.head_repository?.full_name === repo);
    if (runs.length < 30) return;
  }
}

function changes(repo, green, red, gh) {
  if (!green || green.head_sha === red.head_sha) {
    const title = describeCommit(actionsApi(repo, `commits/${red.head_sha}`, gh));
    return [green ? title : `${title} (no earlier green run)`];
  }
  const commits = allPages(repo, `compare/${green.head_sha}...${red.head_sha}`, 'commits', gh);
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const firstParent = [];
  for (let sha = red.head_sha; bySha.has(sha); ) {
    firstParent.push(describeCommit(bySha.get(sha)));
    sha = bySha.get(sha).parents[0]?.sha;
  }
  if (!firstParent.length) throw Error('Could not list commits since the last green run');
  return firstParent.reverse();
}

export function workflowHealth(repo, workflow, gh = runGh) {
  const runs = mainRuns(repo, workflow, gh);
  let unresolved;
  let newest;
  let red;
  let green;
  for (const run of runs) {
    newest ??= run;
    if (run.conclusion === 'success') {
      green = run;
      break;
    }
    if (run.status !== 'completed') {
      if (['queued', 'in_progress', 'pending', 'waiting', 'requested'].includes(run.status))
        unresolved ??= { state: 'running', run };
      continue;
    }
    if (['skipped', 'neutral'].includes(run.conclusion)) continue;
    const jobs = allPages(repo, `actions/runs/${run.id}/jobs`, 'jobs', gh);
    if (jobs.some(failedTest)) red = run;
    else if (run.conclusion !== 'cancelled') {
      if (!jobs.length) throw Error(`No jobs listed for ${run.html_url}`);
      if (!unresolved) {
        const newer = newest.id > run.id ? [newest] : [];
        const restart = macRestart(run, jobs, newer);
        unresolved = restart.job
          ? { state: 'running', run }
          : {
              state: 'no result',
              run,
              reason: jobs.some(gotNoMac)
                ? 'no machine took the Mac job'
                : 'no job produced a result',
            };
      }
    }
  }
  if (red) {
    try {
      return { state: 'red', run: red, commits: changes(repo, green, red, gh) };
    } catch (error) {
      return {
        state: 'red',
        run: red,
        commits: [`${red.head_sha.slice(0, 10)} (commit details unavailable: ${error.message})`],
      };
    }
  }
  if (unresolved) return unresolved;
  if (green) return { state: 'green', run: green };
  throw Error('No main push run with a result');
}

export function printMainHealth(repo, { warn = false, gh = runGh } = {}) {
  let status = 0;
  for (const workflow of mainWorkflows) {
    try {
      const result = workflowHealth(repo, workflow, gh);
      if (result.state === 'red') {
        status = 1;
        if (warn) {
          const [first, ...rest] = result.commits;
          const other = rest.length ? ` Other commits: ${rest.join(', ')}` : '';
          command(
            'warning',
            `main is red since ${first}: ${workflow} (${result.run.html_url})${other}`,
          );
        }
      }
      const commits = result.state === 'red' ? ` since ${result.commits.join(', ')}` : '';
      if (result.state === 'no result') {
        if (status === 0) status = 2;
        const message = `${workflow}: no result at ${link(result.run)} (${result.reason})`;
        if (warn) command('warning', message);
        else console.log(message);
      } else if (!warn)
        console.log(`${workflow}: ${result.state} at ${link(result.run)}${commits}`);
    } catch (error) {
      const message = `${workflow}: main health could not be read (${error.message})`;
      if (status === 0) status = 2;
      if (warn) command('warning', message);
      else console.log(message);
    }
  }
  return status;
}

export function reportFailure(repo, workflow, id, summary, gh = runGh) {
  if (!mainWorkflows.includes(workflow)) throw Error('Unknown main workflow');
  const run = actionsApi(repo, `actions/runs/${id}`, gh);
  const green = mainRuns(repo, workflow, gh).find(
    (candidate) => candidate.id < run.id && candidate.conclusion === 'success',
  );
  const commits = changes(repo, green, run, gh);
  const description =
    commits.length > 1 ? 'several commits since the last green run' : 'first suspect commit';
  const message = `${workflow} failed on main, ${description}: ${commits.join(', ')} (${run.html_url})`;
  command('error', message);
  appendFileSync(summary, `${message}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode = 'status', workflow] = process.argv.slice(2);
  try {
    const repo =
      process.env.GITHUB_REPOSITORY ??
      runGh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();
    if (mode === 'failure')
      reportFailure(repo, workflow, process.env.GITHUB_RUN_ID, process.env.GITHUB_STEP_SUMMARY);
    else {
      const status = printMainHealth(repo, { warn: mode === 'warn' });
      if (mode !== 'warn') process.exitCode = status;
    }
  } catch (error) {
    command('warning', `Main health could not be read: ${error.message}`);
    if (mode !== 'warn') process.exitCode = 2;
  }
}
