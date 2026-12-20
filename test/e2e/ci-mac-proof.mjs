/** release.yml: whether mac-update.yml already passed for this exact tree. */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { actionsApi, requireTree, runGh } from './ci-artifact.mjs';

const DAY = 86_400_000;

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

function main() {
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  let run = null;
  try {
    run = findMacUpdateProof(process.env.GITHUB_REPOSITORY, tree);
  } catch (error) {
    console.log(`Could not look for an earlier pass: ${error.message}`);
  }
  console.log(
    run
      ? `The signed update test already passed for tree ${tree} in ${run.html_url}`
      : `No earlier pass of the signed update test for tree ${tree}: running it`,
  );
  appendFileSync(process.env.GITHUB_OUTPUT, `reused=${Boolean(run)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
