import { execFileSync, spawnSync } from 'node:child_process';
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

/** `git describe` args naming the release before `tag` (which may not exist yet). */
export const previousReleaseArgs = (tag) => [
  'describe',
  '--tags',
  '--abbrev=0',
  '--match',
  'v[0-9]*',
  '--exclude',
  tag,
  'HEAD',
];

/**
 * The previous release's commit, or null when no earlier `v*` tag exists (a first release: only a
 * full run proves it). Any other git failure throws.
 */
export function previousReleaseBase(tag, cwd = process.cwd()) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  const r = spawnSync('git', previousReleaseArgs(tag), { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) {
    if (/No names found|No tags can describe|cannot describe/i.test(r.stderr)) return null;
    throw new Error(`git describe failed: ${r.stderr.trim()}`);
  }
  const name = r.stdout.trim();
  return execFileSync('git', ['rev-parse', `${name}^{commit}`], {
    cwd,
    env,
    encoding: 'utf8',
  }).trim();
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
 * (`base`), where every scenario it selected has a clean first-attempt row in that run or in a chain
 * of `--rerun`s from it. A FLAKY or retried row is never clean; rows outside the set don't count.
 *
 * @param {{ run: { id: number }, result: any }[]} evidence already `boundToTree`
 * @returns {{ run: object, reruns: object[] } | null}
 */
export function scopeProof(evidence, { base }, inventory = releaseInventory()) {
  for (const scope of evidence) {
    const { result } = scope;
    if (result.selection !== 'affected' || !base || result.base !== base) continue;
    if (!Array.isArray(result.affected?.names)) continue;
    const chain = [scope];
    for (let i = 0; i < chain.length; i++) {
      for (const e of evidence) {
        if (e.result.rerunOf === chain[i].run.id && !chain.includes(e)) chain.push(e);
      }
    }
    const clean = new Set();
    for (const { result: r } of chain) {
      if (!Array.isArray(r.results)) continue;
      for (const row of r.results) {
        const kind = inventory.get(row?.name);
        if (kind && eligibleRow(row, kind)) clean.add(row.name);
      }
    }
    if (result.affected.names.every((name) => clean.has(name))) {
      return { run: scope.run, reruns: chain.slice(1).map((e) => e.run) };
    }
  }
  return null;
}

export function findReleaseScopeProof(
  repo,
  tree,
  base,
  gh = runGh,
  inventory = releaseInventory(),
) {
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
  return scopeProof(evidence, { base }, inventory);
}

/** Either proof the release tree may carry: today's full run, else the scope proof from `base`. */
export function findReleaseProof(repo, tree, base, gh = runGh, inventory = releaseInventory()) {
  const full = findReleaseTreeProof(repo, tree, gh, inventory);
  if (full) return { kind: 'full', run: full, reruns: [] };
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
