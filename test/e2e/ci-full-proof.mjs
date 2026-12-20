import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import {
  actionsApi,
  artifactsNamed,
  readArtifactJson,
  requireTree,
  runGh,
} from './ci-artifact.mjs';

function matchingNightly(run, tree) {
  return (
    run.conclusion === 'success' &&
    run.event === 'schedule' &&
    run.head_branch === 'main' &&
    run.display_title === 'e2e full schedule' &&
    run.head_commit?.tree_id === tree
  );
}

export function provesFullTree(run, result, tree) {
  return (
    matchingNightly(run, tree) &&
    result?.runId === run.id &&
    result.sha === run.head_sha &&
    result.selection === 'full' &&
    result.status === 'passed' &&
    Array.isArray(result.results) &&
    result.results.length > 0 &&
    result.results.every((row) =>
      ['PASS', 'SKIP', 'EXCLUDED', 'QUARANTINED-FAIL'].includes(row.status),
    )
  );
}

function releaseInventory() {
  const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
  const exclusions = read('remote-exclusions.json');
  const quarantine = read('quarantine.json').scenarios;
  return new Map(
    readdirSync(new URL('.', import.meta.url))
      .filter((file) => file.endsWith('.e2e.mjs'))
      .map((file) => file.slice(0, -'.e2e.mjs'.length))
      .map((name) => [
        name,
        Object.hasOwn(exclusions, name)
          ? 'excluded'
          : Object.hasOwn(quarantine, name)
            ? 'quarantined'
            : 'run',
      ]),
  );
}

function eligibleRow(row, kind) {
  if (row.attempt !== undefined) return false;
  if (kind === 'excluded') return row.status === 'EXCLUDED' && row.attempts === 0;
  return (
    row.attempts === 1 &&
    (row.status === 'PASS' ||
      row.status === 'SKIP' ||
      (kind === 'quarantined' && row.status === 'QUARANTINED-FAIL'))
  );
}

export function eligibleFullResult(result, inventory = releaseInventory()) {
  if (
    result?.selection !== 'full' ||
    result.status !== 'passed' ||
    !Array.isArray(result.results) ||
    result.results.length !== inventory.size
  )
    return false;

  // The tree binds the scenario inventory, exclusions and quarantine in both jobs.
  const unseen = new Map(inventory);
  let passed = false;
  for (const row of result.results) {
    const kind = unseen.get(row?.name);
    if (!kind || !eligibleRow(row, kind)) return false;
    unseen.delete(row.name);
    if (row.status === 'PASS') passed = true;
  }
  return passed;
}

export function provesReleaseTree(run, result, { repo, tree }, inventory = releaseInventory()) {
  return (
    run.path === '.github/workflows/e2e.yml' &&
    run.head_repository?.full_name === repo &&
    run.head_commit?.tree_id === tree &&
    run.conclusion === 'success' &&
    run.run_attempt === 1 &&
    (run.event === 'workflow_dispatch' ||
      (run.event === 'schedule' && run.head_branch === 'main')) &&
    result?.runId === run.id &&
    result.sha === run.head_sha &&
    eligibleFullResult(result, inventory)
  );
}

export function findReleaseTreeProof(repo, tree, gh = runGh, inventory = releaseInventory()) {
  requireTree(tree);
  for (const artifact of artifactsNamed(repo, `e2e-full-${tree}`, gh)) {
    try {
      const run = actionsApi(repo, `actions/runs/${artifact.workflow_run.id}`, gh);
      if (run.run_attempt !== 1 || run.id !== artifact.workflow_run.id) continue;
      const result = readArtifactJson(repo, artifact.id, 'result.json', gh);
      if (provesReleaseTree(run, result, { repo, tree }, inventory)) return run;
    } catch (error) {
      console.warn(`Could not read release evidence artifact ${artifact.id}: ${error.message}`);
    }
  }
  return null;
}

/** The `e2e-tree-<tree>` artifact: what any run on this tree reported, pass or fail. */
export const scopeArtifactName = (tree) => `e2e-tree-${tree}`;

const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Newest first, by version, not by tag date. */
function byVersionDesc(a, b) {
  const [x, y] = [a, b].map((tag) => STABLE_TAG.exec(tag).slice(1).map(BigInt));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? -1 : 1;
  return 0;
}

/**
 * The commit of the newest stable `vX.Y.Z` tag reachable from HEAD other than `tag` (which may not
 * exist yet), or null for a first release: then only a full run proves it. Prereleases never count.
 */
export function previousReleaseBase(tag, cwd = process.cwd()) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const [previous] = git('tag', '--merged', 'HEAD', '--list', 'v*')
    .split('\n')
    .filter((name) => STABLE_TAG.test(name) && name !== tag)
    .sort(byVersionDesc);
  return previous ? git('rev-parse', `${previous}^{commit}`) : null;
}

/** A first-attempt e2e.yml dispatch on this tree whose result is that run's own. */
export function boundToTree(run, result, { repo, tree }) {
  return (
    reportsOnTree(run, result, { repo, tree }) &&
    run.path === '.github/workflows/e2e.yml' &&
    run.run_attempt === 1 &&
    run.event === 'workflow_dispatch'
  );
}

/**
 * Whether a run may speak against this tree. Wider than `boundToTree`: a failure counts from any
 * attempt, from the nightly, and from the suite a tag run called itself.
 */
export function reportsOnTree(run, result, { repo, tree }) {
  return (
    ['.github/workflows/e2e.yml', '.github/workflows/release.yml'].includes(run.path) &&
    run.head_repository?.full_name === repo &&
    run.head_commit?.tree_id === tree &&
    result?.runId === run.id &&
    result.sha === run.head_sha
  );
}

const rowsOf = (result) => (Array.isArray(result?.results) ? result.results : []);

/**
 * What a row says about its scenario: `clean`; `unreported` (the runner died first, so a rerun may
 * supply it); `repeat` (one pass of a `--repeat` run, which proves nothing alone); else `failed`.
 */
function rowVerdict(row, inventory) {
  if (row?.status === 'INFRA') return 'unreported';
  const kind = inventory.get(row?.name);
  if (!kind) return 'failed';
  if (eligibleRow(row, kind)) return 'clean';
  if (row.attempt !== undefined && eligibleRow({ ...row, attempt: undefined, attempts: 1 }, kind))
    return 'repeat';
  return 'failed';
}

/**
 * Scenarios that failed or were flaky on this tree, in any run. They block its release for good: a
 * later pass on identical code shows the result varies, not that it was fixed.
 *
 * @returns {{ name: string, status: string, run: object }[]} earliest failure per scenario, by name
 */
export function treeBlockers(evidence, inventory = releaseInventory()) {
  const first = new Map();
  for (const { run, result } of [...evidence].sort((a, b) => a.run.id - b.run.id)) {
    for (const row of rowsOf(result)) {
      const name = row?.name ?? 'unnamed scenario';
      if (rowVerdict(row, inventory) !== 'failed' || first.has(name)) continue;
      first.set(name, { name, status: String(row?.status), run });
    }
  }
  return [...first.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The scenarios a run set out to prove, or null when it can't carry a release. */
function plannedNames(result, base, inventory) {
  if (result.selection === 'full') return [...inventory.keys()];
  if (result.selection !== 'affected' || !base || result.base !== base) return null;
  const names = result.affected?.names;
  if (result.affected?.kind === 'none' || !Array.isArray(names) || !names.length) return null;
  return names;
}

/**
 * Release proof by scope: a full run, or an `--affected` run diffed from the previous release
 * (`base`), where every scenario it selected has a clean first-attempt row. A scenario that never
 * reported there may be supplied by another run on the tree. Any failure on the tree refuses it.
 *
 * @param {{ run: { id: number }, result: any }[]} evidence already `boundToTree`
 * @returns {{ run: object, reruns: object[], supplied: string[] } | null}
 */
export function scopeProof(evidence, { base }, inventory = releaseInventory()) {
  if (treeBlockers(evidence, inventory).length) return null;
  const cleanIn = ({ result }, name) =>
    rowsOf(result).some((row) => row?.name === name && rowVerdict(row, inventory) === 'clean');
  for (const scope of evidence) {
    const names = plannedNames(scope.result, base, inventory);
    if (!names) continue;
    const supplied = names.filter((name) => !cleanIn(scope, name)).sort();
    const sources = supplied.map((name) =>
      evidence.find((e) => e.result.rerunOf && cleanIn(e, name)),
    );
    if (sources.some((source) => !source)) continue;
    if (!names.some((name) => evidence.some((e) => passedIn(e.result, name)))) continue;
    const reruns = [...new Set(sources)].map((e) => e.run).sort((a, b) => a.id - b.id);
    return { run: scope.run, reruns, supplied };
  }
  return null;
}

const passedIn = (result, name) =>
  rowsOf(result).some((row) => row?.name === name && row.status === 'PASS');

/**
 * Every run that reported scenarios on `tree`. An artifact that exists but can't be read lands in
 * `unreadable`, because it may hold the failure that blocks this tree.
 */
export function treeEvidence(repo, tree, gh = runGh) {
  requireTree(tree);
  const evidence = [];
  const unreadable = [];
  for (const artifact of artifactsNamed(repo, scopeArtifactName(tree), gh)) {
    try {
      const run = actionsApi(repo, `actions/runs/${artifact.workflow_run.id}`, gh);
      if (run.head_repository?.full_name !== repo) continue;
      const result = readArtifactJson(repo, artifact.id, 'result.json', gh);
      if (reportsOnTree(run, result, { repo, tree })) evidence.push({ run, result });
    } catch (error) {
      unreadable.push(`artifact ${artifact.id}: ${error.message}`);
    }
  }
  return { evidence, unreadable };
}

/**
 * Whether `tree` may be released, and on what evidence. `blocked` is final for the tree.
 * `unreadable` and `missing` say nothing against it.
 */
export function releaseDecision(repo, tree, base, gh = runGh, inventory = releaseInventory()) {
  const { evidence, unreadable } = treeEvidence(repo, tree, gh);
  const blockers = treeBlockers(evidence, inventory);
  if (blockers.length) return { status: 'blocked', blockers };
  if (unreadable.length) return { status: 'unreadable', unreadable };
  const full = findReleaseTreeProof(repo, tree, gh, inventory);
  if (full) return { status: 'proven', kind: 'full', run: full, reruns: [], supplied: [] };
  const proving = evidence.filter(({ run, result }) => boundToTree(run, result, { repo, tree }));
  const scope = scopeProof(proving, { base }, inventory);
  if (scope) return { status: 'proven', kind: 'scope', ...scope };
  const partial = proving
    .filter(({ result }) => plannedNames(result, base, inventory))
    .sort((a, b) => b.run.id - a.run.id)[0];
  return { status: 'missing', partial: partial?.run ?? null };
}

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The decision in words, with the next command when there is one. */
export function describeDecision(decision, tree) {
  if (decision.status === 'proven') {
    const lines = [`e2e: ${decision.kind} proof for this tree, ${decision.run.html_url}`];
    if (decision.supplied.length) {
      const from = decision.reruns.map((run) => run.html_url).join(', ');
      lines.push(
        `e2e: the runner died before ${decision.supplied.join(', ')} reported; result from ${from}`,
      );
    }
    return lines.join('\n');
  }
  if (decision.status === 'blocked') {
    return [
      `${plural(decision.blockers.length, 'scenario')} failed or only passed on a retry on tree ${tree}:`,
      ...decision.blockers.map(
        ({ name, status, run }) => `  ${name}: ${status} in ${run.html_url}`,
      ),
      'A rerun does not clear them. Fix the cause and commit it, then run npm run e2e:remote -- --release on the new tree.',
    ].join('\n');
  }
  if (decision.status === 'unreadable') {
    return [
      `Could not read every e2e result for tree ${tree}, and one of them may be a failure:`,
      ...decision.unreadable.map((line) => `  ${line}`),
      'Run the same command again.',
    ].join('\n');
  }
  return decision.partial
    ? `Run ${decision.partial.html_url} has no result for some scenarios. Run npm run e2e:remote -- --rerun ${decision.partial.id}`
    : `No e2e proof for tree ${tree}. Run npm run e2e:remote -- --release, or --full`;
}

export function findFullTreeProof(repo, tree) {
  const { workflow_runs: runs } = actionsApi(
    repo,
    'actions/workflows/e2e.yml/runs?branch=main&event=schedule&status=success&per_page=50',
  );
  for (const run of runs) {
    if (!matchingNightly(run, tree)) continue;
    try {
      const { artifacts } = actionsApi(repo, `actions/runs/${run.id}/artifacts?per_page=100`);
      const available = (name) => artifacts.find((item) => item.name === name && !item.expired);
      const result = available('e2e-result');
      if (!result || !available('e2e-state')) continue;
      if (provesFullTree(run, readArtifactJson(repo, result.id, 'result.json'), tree)) return run;
    } catch (error) {
      console.warn(`Could not read nightly run ${run.id}: ${error.message}`);
    }
  }
  return null;
}
