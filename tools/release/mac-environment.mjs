/**
 * The GitHub environments that hold the Mac signing secrets. Repository secrets are readable by any
 * workflow on any pushed branch; these are not. A release needs the owner's approval and a `v*` tag. A Preview
 * needs neither, so its secrets are only as safe as `main`: docs/release/previews.md.
 * The workflows run this file to learn whether signing is set up: docs/release/macos-signing.md.
 */
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run as runCommand } from '../../apps/desktop/packaging/mac-signature.mjs';

export const RELEASES = { name: 'mac-signing', ref: { name: 'v*', type: 'tag' }, approved: true };
export const PREVIEWS = {
  name: 'mac-preview-signing',
  ref: { name: 'main', type: 'branch' },
  approved: false,
};
const CHECK = 'all-checks';

const ownerOf = (repo) => repo.split('/')[0];
const pathOf = (repo, place) => `repos/${repo}/environments/${place.name}`;

export function describeProtection(repo, place = RELEASES) {
  return [
    `In ${repo} on GitHub, this creates an environment "${place.name}" if there is none:`,
    ...(place.approved
      ? [
          `  - every job that uses it waits until ${ownerOf(repo)} approves it on GitHub`,
          `  - only tags named ${place.ref.name}, such as v1.2.3, can use it, and no branch`,
        ]
      : [
          `  - only the branch ${place.ref.name} can use it, and no other branch or tag`,
          '  - its jobs wait for nobody, so whatever reaches that branch can sign',
        ]),
    'The two secrets are then stored in that environment, out of reach of other workflows.',
  ];
}

function protectionProblems(repo, environment, policies, place) {
  const problems = [];
  const reviewers = (environment.protection_rules ?? [])
    .filter((rule) => rule.type === 'required_reviewers')
    .flatMap((rule) => rule.reviewers);
  const owner = ownerOf(repo).toLowerCase();
  const isOwner = ({ type, reviewer }) => type === 'User' && reviewer.login.toLowerCase() === owner;
  if (place.approved && (!reviewers.length || !reviewers.every(isOwner))) {
    problems.push(`${ownerOf(repo)} must be the only one who can approve its jobs`);
  }
  const [only, ...others] = policies;
  const right =
    others.length === 0 && only?.name === place.ref.name && only.type === place.ref.type;
  if (!environment.deployment_branch_policy?.custom_branch_policies || !right) {
    problems.push(`only the ${place.ref.type} ${place.ref.name} may use it`);
  }
  return problems;
}

/** Throws when the environment exists without its full protection. */
export function environmentState(repo, run, place = RELEASES) {
  let environment;
  try {
    environment = JSON.parse(run('gh', ['api', pathOf(repo, place)]));
  } catch (error) {
    if (/HTTP 404/.test(error.message)) return 'missing';
    throw error;
  }
  const policies = environment.deployment_branch_policy?.custom_branch_policies
    ? JSON.parse(run('gh', ['api', `${pathOf(repo, place)}/deployment-branch-policies`]))
        .branch_policies
    : [];
  const problems = protectionProblems(repo, environment, policies, place);
  if (problems.length) {
    throw new Error(
      `The environment ${place.name} of ${repo} isn't protected: ${problems.join(', and ')}. ` +
        'Delete it under Settings > Environments, then run store-secrets.',
    );
  }
  return 'protected';
}

/** Throws unless `main` takes only pull requests whose checks have passed. */
export function assertMainIsProtected(repo, run) {
  const rules = JSON.parse(run('gh', ['api', `repos/${repo}/rules/branches/main`]));
  const checks = rules
    .filter((rule) => rule.type === 'required_status_checks')
    .flatMap((rule) => rule.parameters?.required_status_checks ?? []);
  const missing = [
    ...(rules.some((rule) => rule.type === 'pull_request') ? [] : ['a pull request']),
    ...(checks.some((check) => check.context === CHECK) ? [] : [`the check ${CHECK}`]),
  ];
  if (missing.length)
    throw new Error(
      `main of ${repo} doesn't require ${missing.join(' and ')}, so a Preview may not sign. ` +
        'See docs/release/previews.md.',
    );
}

export function createEnvironment(repo, run, place = RELEASES) {
  const owner = JSON.parse(run('gh', ['api', `users/${ownerOf(repo)}`]));
  if (owner.type !== 'User') throw new Error(`${ownerOf(repo)} is not a user who can approve jobs`);
  const send = (method, path, body) =>
    run('gh', ['api', '--method', method, path, '--input', '-'], { input: JSON.stringify(body) });
  send('PUT', pathOf(repo, place), {
    reviewers: place.approved ? [{ type: 'User', id: owner.id }] : [],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  });
  send('POST', `${pathOf(repo, place)}/deployment-branch-policies`, place.ref);
}

export function releaseReadiness({ repo, signingFile, run, place = RELEASES }) {
  if (!existsSync(signingFile)) {
    return { ready: false, reason: 'apps/desktop/packaging/mac-signing.json is not committed' };
  }
  if (environmentState(repo, run, place) === 'missing') {
    return { ready: false, reason: `the environment ${place.name} does not exist` };
  }
  if (!place.approved) assertMainIsProtected(repo, run);
  return { ready: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  if (!GITHUB_REPOSITORY || !GITHUB_OUTPUT || !GITHUB_STEP_SUMMARY) {
    throw new Error('This check runs in the release workflow');
  }
  const signingFile = join(import.meta.dirname, '../../apps/desktop/packaging/mac-signing.json');
  const { ready, reason } = releaseReadiness({
    repo: GITHUB_REPOSITORY,
    signingFile,
    run: runCommand,
    place: process.argv[2] === 'previews' ? PREVIEWS : RELEASES,
  });
  appendFileSync(GITHUB_OUTPUT, `ready=${ready}\n`);
  if (!ready) {
    const notice = `No Mac files in this version: ${reason}. See docs/release/macos-signing.md.`;
    console.log(`::notice title=Mac build skipped::${notice}`);
    appendFileSync(GITHUB_STEP_SUMMARY, `${notice}\n`);
  }
}
