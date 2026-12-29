import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { actionsApi } from '../../test/e2e/ci/ci-artifact.mjs';
import { findChecksProof } from '../../test/e2e/ci/ci-checks-proof.mjs';
import {
  describeDecision,
  previousReleaseBase,
  releaseDecision,
} from '../../test/e2e/ci/ci-full-proof.mjs';
import { printMainHealth } from '../../test/e2e/ci/ci-main-health.mjs';

const UNRELEASED = /^## \[Unreleased\][^\S\r\n]*\r?\n/m;
const SECTION = /^## \[/m;
const BULLET = /^[-*+]\s+\S/m;
const STATUS_VERSION = /^(> \*\*Status:\*\*[^\n]*?\(`v)(\d+\.\d+\.\d+)(`\))/m;

export function nextReleaseVersion(current, bump) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(current);
  if (!match || !['patch', 'minor', 'major'].includes(bump))
    throw new Error('Expected a stable version and a patch, minor or major bump');
  const [, major, minor, patch] = match;
  if (bump === 'major') return `${BigInt(major) + 1n}.0.0`;
  return bump === 'minor'
    ? `${major}.${BigInt(minor) + 1n}.0`
    : `${major}.${minor}.${BigInt(patch) + 1n}`;
}

function splitSection(text) {
  const end = text.search(SECTION);
  return end === -1 ? [text, ''] : [text.slice(0, end), text.slice(end)];
}

export function releaseChangelog(changelog, version, date) {
  const header = UNRELEASED.exec(changelog);
  if (!header) throw new Error('CHANGELOG.md needs an Unreleased heading');
  const end = header.index + header[0].length;
  const [notes, older] = splitSection(changelog.slice(end));
  const prefix = `${changelog.slice(0, header.index)}## [Unreleased]\n\n`;
  const title = `## [${version}]`;
  if (changelog.split(/\r?\n/).some((line) => line === title || line.startsWith(`${title} `))) {
    if (notes.trim() || !older.startsWith(`${title} — `)) {
      throw new Error(
        `Resolve the existing ${version} section and Unreleased before preparing the release`,
      );
    }
    const [planned, remainder] = splitSection(older.slice(older.indexOf('\n') + 1));
    if (!BULLET.test(planned)) throw new Error(`Add release notes to CHANGELOG.md for ${version}`);
    return `${prefix}${title} — ${date}\n${planned}${remainder}`;
  }
  if (!BULLET.test(notes))
    throw new Error('Add at least one release note under Unreleased in CHANGELOG.md');
  return `${prefix}${title} — ${date}\n\n${notes.trim()}\n\n${older}`;
}

export function releaseReadme(readme, current, version) {
  const status = STATUS_VERSION.exec(readme);
  if (status?.[2] !== current) throw new Error(`README.md status must show v${current}`);
  return readme.replace(
    STATUS_VERSION,
    (_match, prefix, _version, suffix) => `${prefix}${version}${suffix}`,
  );
}

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function requireCleanTree() {
  if (git('status', '--porcelain')) throw new Error('Commit or stash working tree changes first');
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

function prepareRelease(pkg, bump, allowNonMain) {
  try {
    git('var', 'GIT_AUTHOR_IDENT');
    git('var', 'GIT_COMMITTER_IDENT');
  } catch {
    throw new Error(
      'Set Git user.name and user.email, or set GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_COMMITTER_NAME and GIT_COMMITTER_EMAIL before preparing a release.',
    );
  }
  if (!allowNonMain) {
    git('fetch', 'origin', 'main');
    if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) {
      throw new Error('Prepare from origin/main or pass --allow-non-main');
    }
  }
  const current = pkg.version;
  const next = nextReleaseVersion(current, bump);
  const date = new Date().toISOString().slice(0, 10);
  const readme = releaseReadme(readFileSync('README.md', 'utf8'), current, next);
  const changelog = releaseChangelog(readFileSync('CHANGELOG.md', 'utf8'), next, date);
  const lock = readJson('package-lock.json');
  if (lock.version !== current || lock.packages?.['']?.version !== current) {
    throw new Error('package-lock.json version must match package.json');
  }
  const updates = {
    'README.md': readme,
    'CHANGELOG.md': changelog,
    'package.json': `${JSON.stringify({ ...pkg, version: next }, null, 2)}\n`,
    'package-lock.json': `${JSON.stringify(
      {
        ...lock,
        version: next,
        packages: { ...lock.packages, '': { ...lock.packages[''], version: next } },
      },
      null,
      2,
    )}\n`,
  };
  const branch = `release/v${next}`;
  git('switch', '-c', branch);
  for (const [file, text] of Object.entries(updates)) writeFileSync(file, text);
  git('add', '--', ...Object.keys(updates));
  git('commit', '-m', `release: v${next}`);
  console.log(
    `Prepared ${branch} at ${git('rev-parse', '--short', 'HEAD')}. Run npm run e2e:remote -- --release on this tree or --full. A scenario that fails or passes only on a retry needs a fix and a new tree; --rerun <runId> is for scenarios the runner never reported.`,
  );
}

/** What the tag run will do about the Linux checks. It looks again itself, so this only informs. */
function describeChecks(repo, tree, tag) {
  try {
    const need = previousReleaseBase(tag, repo) ?? 'all';
    const { run, refused } = findChecksProof(repo, { tree, need });
    if (run) return `Linux checks: already passed for this tree, ${run.html_url}`;
    return [
      'Linux checks: no earlier pass covers this release, so the tag run repeats them.',
      ...refused.map((line) => `  ${line}`),
    ].join('\n');
  } catch (error) {
    return `Linux checks: could not look for an earlier pass (${error.message}). The tag run decides.`;
  }
}

/** The nightly full render never blocks a release, so the owner is told about a red one here. */
export function describeNightlyStories(runs) {
  const run = runs.find((candidate) => candidate.status === 'completed');
  if (!run) return 'Nightly checks with every story: no finished run yet';
  const result = run.conclusion === 'success' ? 'passed' : `NOT PASSING (${run.conclusion})`;
  return `Nightly checks with every story: ${result} at ${run.head_sha.slice(0, 7)}, ${run.html_url}`;
}

function nightlyStories(repo) {
  try {
    const path = 'actions/workflows/verify.yml/runs?branch=main&event=schedule&per_page=10';
    return describeNightlyStories(actionsApi(repo, path).workflow_runs);
  } catch (error) {
    return `Nightly checks with every story: could not be read (${error.message})`;
  }
}

function tagRelease(version) {
  if (git('branch', '--show-current') !== 'main') throw new Error('Tag from the main branch');
  const tag = `v${version}`;
  const branch = `release/${tag}`;
  const sha = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', `${sha}^{tree}`);
  const prepared = git('rev-parse', '--verify', `refs/heads/${branch}^{commit}`);
  if (
    git('merge-base', sha, prepared) !== prepared ||
    git('rev-parse', `${prepared}^{tree}`) !== tree
  ) {
    throw new Error(`Fast-forward main to ${branch} before tagging`);
  }
  git('fetch', 'origin', 'main');
  if (git('merge-base', sha, 'origin/main') !== sha) throw new Error('Push main before tagging');
  const repo = execFileSync(
    'gh',
    ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'],
    {
      encoding: 'utf8',
    },
  ).trim();
  // First, so a red nightly is known before the tag exists.
  console.log(nightlyStories(repo));
  printMainHealth(repo);
  const decision = releaseDecision(repo, tree, previousReleaseBase(tag, repo));
  if (decision.status !== 'proven')
    throw new Error(`${tag} was not tagged. ${describeDecision(decision, tree)}`);
  git('tag', '-a', tag, sha, '-m', `Conduit ${tag}`);
  console.log(`Created local tag ${tag} at ${sha}`);
  console.log(describeDecision(decision, tree));
  console.log(describeChecks(repo, tree, tag));
}

function main([action = 'patch', ...extra]) {
  const allowNonMain = extra.length === 1 && extra[0] === '--allow-non-main' && action !== 'tag';
  if ((extra.length && !allowNonMain) || !['patch', 'minor', 'major', 'tag'].includes(action)) {
    throw new Error(
      'Usage: npm run release -- patch|minor|major [--allow-non-main] or npm run release -- tag',
    );
  }
  requireCleanTree();
  const pkg = readJson('package.json');
  if (action === 'tag') tagRelease(pkg.version);
  else prepareRelease(pkg, action, allowNonMain);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[release] ${error.message}`);
    process.exitCode = 1;
  }
}
