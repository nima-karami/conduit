/**
 * release.yml's e2e gate, on the decision `npm run release -- tag` uses.
 *
 *   before   refuse a tree with a known failure; otherwise say whether the suite can be skipped
 *   after    refuse again once the suite has run, so re-running failed jobs can't clear a failure
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { describeDecision, previousReleaseBase, releaseDecision } from './ci-full-proof.mjs';

const { GITHUB_REPOSITORY, GITHUB_REF_NAME, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
const phase = process.argv[2];
if (phase !== 'before' && phase !== 'after')
  throw new Error('Usage: ci-release-gate.mjs before | after');

const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();

function decide() {
  try {
    return releaseDecision(GITHUB_REPOSITORY, tree, previousReleaseBase(GITHUB_REF_NAME));
  } catch (error) {
    return { status: 'unreadable', unreadable: [error.message] };
  }
}

const decision = decide();
const text = describeDecision(decision, tree);
const refused =
  decision.status === 'blocked' || (phase === 'after' && decision.status === 'unreadable');
appendFileSync(GITHUB_STEP_SUMMARY, `${text}\n`);
console.log(text);
if (refused) {
  console.log(`::error title=Release refused::${text.replaceAll('\n', '%0A')}`);
  process.exitCode = 1;
} else if (phase === 'before') {
  const reused = decision.status === 'proven';
  appendFileSync(GITHUB_OUTPUT, `reused=${reused}\n`);
  if (!reused) console.log('Running the full suite on this tag.');
}
