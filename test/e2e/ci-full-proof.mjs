import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

const runGh = (args) => execFileSync('gh', args, { encoding: 'utf8' });

function downloadResult(repo, runId, name, gh = runGh) {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-full-proof-'));
  try {
    gh(['run', 'download', String(runId), '-R', repo, '-n', name, '-D', dir]);
    return JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function actionsApi(repo, path, gh = runGh) {
  return JSON.parse(gh(['api', `repos/${repo}/${path}`]));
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
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error('Expected a Git tree SHA');
  const name = `e2e-full-${tree}`;
  const pages = JSON.parse(
    gh([
      'api',
      '--paginate',
      '--slurp',
      `repos/${repo}/actions/artifacts?name=${name}&per_page=100`,
    ]),
  );
  for (const artifact of pages.flatMap((page) => page.artifacts)) {
    if (artifact.expired || artifact.name !== name || !artifact.workflow_run) continue;
    try {
      const run = actionsApi(repo, `actions/runs/${artifact.workflow_run.id}`, gh);
      if (run.run_attempt !== 1 || run.id !== artifact.workflow_run.id) continue;
      const result = downloadResult(repo, run.id, name, gh);
      if (provesReleaseTree(run, result, { repo, tree }, inventory)) return run;
    } catch (error) {
      console.warn(`Could not read release evidence artifact ${artifact.id}: ${error.message}`);
    }
  }
  return null;
}

/** The `e2e-tree-<tree>` artifact: an affected run's or a rerun's result, kept as scope evidence. */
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
    run.path === '.github/workflows/e2e.yml' &&
    run.head_repository?.full_name === repo &&
    run.head_commit?.tree_id === tree &&
    run.run_attempt === 1 &&
    run.event === 'workflow_dispatch' &&
    result?.runId === run.id &&
    result.sha === run.head_sha
  );
}

/**
 * Release proof by scope: an `--affected` run on the release tree diffed from the previous release
 * (`base`), where every scenario it selected has a clean first-attempt row. A scenario not clean in
 * that run may be cleared once per tree: only the earliest rerun on the tree that ran it counts,
 * whichever run it repeated. Every selected scenario with a non-clean row anywhere on the tree (any
 * scope run or rerun) is returned in `rerunCleared`, so a second `--release` can't hide a flake.
 * An empty set proves nothing.
 *
 * @param {{ run: { id: number }, result: any }[]} evidence already `boundToTree`
 * @returns {{ run: object, reruns: object[], rerunCleared: string[] } | null}
 */
export function scopeProof(evidence, { base }, inventory = releaseInventory()) {
  const rowsOf = (result) => (Array.isArray(result.results) ? result.results : []);
  const clean = (row) => {
    const kind = inventory.get(row?.name);
    return Boolean(kind && eligibleRow(row, kind));
  };
  const cleanFor = (result, name) => {
    const rows = rowsOf(result).filter((row) => row?.name === name);
    return rows.length > 0 && rows.every(clean);
  };
  const dirty = new Set();
  for (const { result } of evidence) {
    for (const row of rowsOf(result)) if (row?.name && !clean(row)) dirty.add(row.name);
  }
  const firstRerun = new Map();
  for (const e of evidence.filter((x) => x.result.rerunOf).sort((a, b) => a.run.id - b.run.id)) {
    for (const row of rowsOf(e.result))
      if (row?.name && !firstRerun.has(row.name)) firstRerun.set(row.name, e);
  }
  for (const scope of evidence) {
    const { result } = scope;
    if (result.selection !== 'affected' || !base || result.base !== base) continue;
    const names = result.affected?.names;
    if (result.affected?.kind === 'none' || !Array.isArray(names) || !names.length) continue;
    const used = new Set();
    const proven = names.every((name) => {
      if (cleanFor(result, name)) return true;
      const once = firstRerun.get(name);
      if (!once || !cleanFor(once.result, name)) return false;
      used.add(once);
      return true;
    });
    if (proven) {
      return {
        run: scope.run,
        reruns: [...used].sort((a, b) => a.run.id - b.run.id).map((e) => e.run),
        rerunCleared: names.filter((name) => dirty.has(name)).sort(),
      };
    }
  }
  return null;
}

/** Scenarios some rerun on this tree already ran: a further rerun of them won't count. */
export function rerunOnTree(evidence) {
  const names = new Set();
  for (const { result } of evidence) {
    if (!result.rerunOf || !Array.isArray(result.results)) continue;
    for (const row of result.results) if (row?.name) names.add(row.name);
  }
  return [...names].sort();
}

/** The line `release -- tag` and release.yml print for scenarios a rerun had to clear. */
export function flakyReleaseLine(proof) {
  return proof.rerunCleared.length
    ? `flaky on this release, needs a fix: ${proof.rerunCleared.join(', ')}`
    : null;
}

/** Every scope-evidence run on `tree` (affected runs and reruns), bound to it. */
export function treeEvidence(repo, tree, gh = runGh) {
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error('Expected a Git tree SHA');
  const name = scopeArtifactName(tree);
  const pages = JSON.parse(
    gh([
      'api',
      '--paginate',
      '--slurp',
      `repos/${repo}/actions/artifacts?name=${name}&per_page=100`,
    ]),
  );
  const evidence = [];
  for (const artifact of pages.flatMap((page) => page.artifacts)) {
    if (artifact.expired || artifact.name !== name || !artifact.workflow_run) continue;
    try {
      const run = actionsApi(repo, `actions/runs/${artifact.workflow_run.id}`, gh);
      if (run.id !== artifact.workflow_run.id) continue;
      const result = downloadResult(repo, run.id, name, gh);
      if (boundToTree(run, result, { repo, tree })) evidence.push({ run, result });
    } catch (error) {
      console.warn(`Could not read release scope artifact ${artifact.id}: ${error.message}`);
    }
  }
  return evidence;
}

export function findReleaseScopeProof(
  repo,
  tree,
  base,
  gh = runGh,
  inventory = releaseInventory(),
) {
  return scopeProof(treeEvidence(repo, tree, gh), { base }, inventory);
}

/** Either proof the release tree may carry: today's full run, else the scope proof from `base`. */
export function findReleaseProof(repo, tree, base, gh = runGh, inventory = releaseInventory()) {
  const full = findReleaseTreeProof(repo, tree, gh, inventory);
  if (full) return { kind: 'full', run: full, reruns: [], rerunCleared: [] };
  const scope = base ? findReleaseScopeProof(repo, tree, base, gh, inventory) : null;
  return scope ? { kind: 'scope', ...scope } : null;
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
      if (provesFullTree(run, downloadResult(repo, run.id, result.name), tree)) return run;
    } catch (error) {
      console.warn(`Could not read nightly run ${run.id}: ${error.message}`);
    }
  }
  return null;
}
