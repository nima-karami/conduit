/**
 * The GitHub environment that holds the Mac signing secrets. Repository secrets are readable by any
 * workflow on any pushed branch; these need the owner's approval and a `v*` tag.
 * The release runs this file to learn whether signing is set up: docs/release/macos-signing.md.
 */
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run as runCommand } from '../../apps/desktop/packaging/mac-signature.mjs';

export const ENVIRONMENT = 'mac-signing';
const TAGS = 'v*';

const ownerOf = (repo) => repo.split('/')[0];
const pathOf = (repo) => `repos/${repo}/environments/${ENVIRONMENT}`;

export function describeProtection(repo) {
  return [
    `In ${repo} on GitHub, this creates an environment "${ENVIRONMENT}" if there is none:`,
    `  - every job that uses it waits until ${ownerOf(repo)} approves it on GitHub`,
    `  - only tags named ${TAGS}, such as v1.2.3, can use it, and no branch`,
    'The two secrets are then stored in that environment, out of reach of other workflows.',
  ];
}

function protectionProblems(repo, environment, policies) {
  const problems = [];
  const reviewers = (environment.protection_rules ?? [])
    .filter((rule) => rule.type === 'required_reviewers')
    .flatMap((rule) => rule.reviewers);
  const owner = ownerOf(repo).toLowerCase();
  const isOwner = ({ type, reviewer }) => type === 'User' && reviewer.login.toLowerCase() === owner;
  if (!reviewers.length || !reviewers.every(isOwner)) {
    problems.push(`${ownerOf(repo)} must be the only one who can approve its jobs`);
  }
  const onlyTags = policies.length === 1 && policies[0].name === TAGS && policies[0].type === 'tag';
  if (!environment.deployment_branch_policy?.custom_branch_policies || !onlyTags) {
    problems.push(`only ${TAGS} tags may use it`);
  }
  return problems;
}

/** Throws when the environment exists without its full protection. */
export function environmentState(repo, run) {
  let environment;
  try {
    environment = JSON.parse(run('gh', ['api', pathOf(repo)]));
  } catch (error) {
    if (/HTTP 404/.test(error.message)) return 'missing';
    throw error;
  }
  const policies = environment.deployment_branch_policy?.custom_branch_policies
    ? JSON.parse(run('gh', ['api', `${pathOf(repo)}/deployment-branch-policies`])).branch_policies
    : [];
  const problems = protectionProblems(repo, environment, policies);
  if (problems.length) {
    throw new Error(
      `The environment ${ENVIRONMENT} of ${repo} isn't protected: ${problems.join(', and ')}. ` +
        'Delete it under Settings > Environments, then run store-secrets.',
    );
  }
  return 'protected';
}

export function createEnvironment(repo, run) {
  const owner = JSON.parse(run('gh', ['api', `users/${ownerOf(repo)}`]));
  if (owner.type !== 'User') throw new Error(`${ownerOf(repo)} is not a user who can approve jobs`);
  const send = (method, path, body) =>
    run('gh', ['api', '--method', method, path, '--input', '-'], { input: JSON.stringify(body) });
  send('PUT', pathOf(repo), {
    reviewers: [{ type: 'User', id: owner.id }],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  });
  send('POST', `${pathOf(repo)}/deployment-branch-policies`, { name: TAGS, type: 'tag' });
}

export function releaseReadiness({ repo, signingFile, run }) {
  if (!existsSync(signingFile)) {
    return { ready: false, reason: 'apps/desktop/packaging/mac-signing.json is not committed' };
  }
  if (environmentState(repo, run) === 'missing') {
    return { ready: false, reason: `the environment ${ENVIRONMENT} does not exist` };
  }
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
  });
  appendFileSync(GITHUB_OUTPUT, `ready=${ready}\n`);
  if (!ready) {
    const notice = `No Mac files in this release: ${reason}. See docs/release/macos-signing.md.`;
    console.log(`::notice title=Mac build skipped::${notice}`);
    appendFileSync(GITHUB_STEP_SUMMARY, `${notice}\n`);
  }
}
