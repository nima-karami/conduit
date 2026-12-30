/**
 * Reuse of verify.yml's Linux checks for an identical tree (test/README.md, "When each layer runs").
 *
 *   node test/e2e/ci/ci-checks-proof.mjs find     what this run must render, and whether it can reuse
 *   node test/e2e/ci/ci-checks-proof.mjs record   write the evidence once every job has passed
 *
 * Besides the tree, a result depends on the runner's OS and Node, which the evidence records and the
 * lookup compares; on the runner's patch level, which a 14-day artifact life bounds; and on advisory
 * data, Semgrep's rules and the commit history, which is why those checks are never reused.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  actionsApi,
  artifactsNamed,
  readArtifactJson,
  requireTree,
  runGh,
} from './ci-artifact.mjs';
import { previousReleaseBase } from './ci-full-proof.mjs';

const FILE = 'checks.json';
const SCHEMA = 2;
const REQUIRED = ['static', 'unit', 'unit-results', 'storybook', 'storybook-browser'];

export const checksArtifactName = (tree) => `checks-${tree}`;

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function commitOf(rev) {
  try {
    return git('rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`);
  } catch {
    return null;
  }
}

function isAncestor(older, newer) {
  try {
    git('merge-base', '--is-ancestor', older, newer);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a run has to render: `all`, or the stories affected since a commit. A tag answers for
 * everything since the previous release, not just since the last push.
 */
export function storyNeed(
  { event, refType, refName, baseRef, before, base, stories },
  {
    resolve = commitOf,
    previousRelease = (tag) => previousReleaseBase(tag, process.env.GITHUB_REPOSITORY),
  } = {},
) {
  if (event === 'schedule' || stories === 'all') return 'all';
  if (base) {
    const commit = resolve(base);
    if (!commit) throw new Error(`Unknown base commit: ${base}`);
    return commit;
  }
  if (event === 'pull_request') {
    const commit = resolve(`origin/${baseRef}`);
    if (!commit) throw new Error(`Unknown base branch: ${baseRef}`);
    return commit;
  }
  const pushed = event === 'push' && refType === 'branch' && before ? resolve(before) : null;
  return pushed ?? previousRelease(refType === 'tag' ? refName : '') ?? 'all';
}

/** Why this evidence can't stand in for the checks, or null when it can. */
export function checksRefusal(run, record, { repo, tree, need, toolchain }, ancestor = isAncestor) {
  if (!['.github/workflows/verify.yml', '.github/workflows/e2e.yml'].includes(run.path))
    return 'it came from another workflow';
  if (run.head_repository?.full_name !== repo) return 'it came from another repository';
  // A pull request tests a merge commit, so its head tree isn't the tree that was checked.
  const trusted =
    run.event === 'workflow_dispatch' ||
    (['push', 'schedule'].includes(run.event) && run.head_branch === 'main');
  if (!trusted) return `a ${run.event} run on ${run.head_branch} is not accepted`;
  if (run.head_commit?.tree_id !== tree || record?.tree !== tree) return 'it tested another tree';
  if (record.schema !== SCHEMA || record.runId !== run.id || record.sha !== run.head_sha)
    return "the record isn't that run's own";
  if (record.coverage !== 'complete') return 'it does not prove complete unit coverage';
  if (run.run_attempt !== 1 || record.attempt !== 1) return 'it needed a second attempt';
  const failed = REQUIRED.filter((job) => record.jobs?.[job] !== 'success');
  if (failed.length) return `these jobs did not pass: ${failed.join(', ')}`;
  const { base, selected } = record.stories ?? {};
  if (!base || !Number.isInteger(selected)) return 'it does not say which stories it rendered';
  if (record.jobs.stories !== (selected ? 'success' : 'skipped')) return 'its stories did not pass';
  if (base !== 'all') {
    if (need === 'all') return 'it did not render every story';
    if (base !== need && !ancestor(base, need))
      return `it only rendered stories changed since ${base.slice(0, 7)}`;
  }
  for (const [tool, version] of Object.entries(toolchain ?? {})) {
    if (record.toolchain?.[tool] !== version)
      return `it ran on ${tool} ${record.toolchain?.[tool]}, not ${version}`;
  }
  return null;
}

/** @returns {{ run: object | null, refused: string[] }} */
export function findChecksProof(repo, expected, gh = runGh, ancestor = isAncestor) {
  requireTree(expected.tree);
  const refused = [];
  for (const artifact of artifactsNamed(repo, checksArtifactName(expected.tree), gh)) {
    const id = artifact.workflow_run.id;
    try {
      const run = actionsApi(repo, `actions/runs/${id}`, gh);
      const record = readArtifactJson(repo, artifact.id, FILE, gh);
      const refusal = checksRefusal(run, record, { repo, ...expected }, ancestor);
      if (!refusal) return { run, refused };
      refused.push(`run ${id}: ${refusal}`);
    } catch (error) {
      refused.push(`run ${id}: could not be read (${error.message})`);
    }
  }
  return { run: null, refused };
}

const toolchainOf = (env) => ({ node: process.versions.node, os: env.ImageOS ?? '' });

/** What this run may reuse. A pull request's merge commit is checked afresh every time. */
export function reusableChecks(env, expected, gh = runGh, ancestor = isAncestor) {
  if (env.GITHUB_EVENT_NAME === 'pull_request') return { run: null, refused: [] };
  try {
    const toolchain = toolchainOf(env);
    return findChecksProof(env.GITHUB_REPOSITORY, { ...expected, toolchain }, gh, ancestor);
  } catch (error) {
    return { run: null, refused: [`lookup failed: ${error.message}`] };
  }
}

function find() {
  const { env } = process;
  const need = storyNeed({
    event: env.GITHUB_EVENT_NAME,
    refType: env.GITHUB_REF_TYPE,
    refName: env.GITHUB_REF_NAME,
    baseRef: env.GITHUB_BASE_REF,
    before: env.BEFORE,
    base: env.BASE,
    stories: env.STORIES,
  });
  const tree = git('rev-parse', 'HEAD^{tree}');
  const proof = reusableChecks(env, { tree, need });
  const lines = [
    `Stories to prove: ${need === 'all' ? 'all' : `affected since ${need.slice(0, 7)}`}`,
    ...proof.refused.map((line) => `Not reused, ${line}`),
    proof.run
      ? `These checks already passed for tree ${tree} in ${proof.run.html_url}`
      : `No usable earlier result for tree ${tree}: running the checks`,
  ];
  console.log(lines.join('\n'));
  appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.map((line) => `- ${line}`).join('\n')}\n`);
  appendFileSync(env.GITHUB_OUTPUT, `reused=${Boolean(proof.run)}\nneed=${need}\n`);
}

function record() {
  const { env } = process;
  const tree = git('rev-parse', 'HEAD^{tree}');
  const needs = JSON.parse(env.NEEDS);
  const jobs = Object.fromEntries(
    [...REQUIRED, 'stories'].map((job) => [job, needs[job]?.result ?? 'missing']),
  );
  if (REQUIRED.some((job) => jobs[job] !== 'success'))
    throw Error('Cannot record complete checks before every required job passes');
  const { base, ids } = JSON.parse(readFileSync(env.PLAN, 'utf8'));
  const checks = {
    schema: SCHEMA,
    coverage: 'complete',
    tree,
    sha: env.GITHUB_SHA,
    runId: Number(env.GITHUB_RUN_ID),
    attempt: Number(env.GITHUB_RUN_ATTEMPT),
    jobs,
    stories: { base, selected: ids.length },
    toolchain: { ...toolchainOf(env), image: env.ImageVersion ?? '' },
  };
  writeFileSync(FILE, `${JSON.stringify(checks, null, 2)}\n`);
  appendFileSync(env.GITHUB_OUTPUT, `artifact=${checksArtifactName(tree)}\n`);
  console.log(JSON.stringify(checks, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'find') find();
  else if (process.argv[2] === 'record') record();
  else throw new Error('Usage: ci-checks-proof.mjs find | record');
}
