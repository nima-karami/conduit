/**
 * release.yml's e2e gate, on the decision `npm run release -- tag` uses.
 *
 *   before   refuse a tree with a known failure; otherwise say whether the suite can be skipped
 *   after    allow the release only with proof, whether earlier or from the suite this run just ran.
 *            "Re-run failed jobs" turns a failed scenario or a lost report green, so green isn't enough.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describeDecision, previousReleaseBase, releaseDecision } from './ci-full-proof.mjs';

/** @param {'before' | 'after'} phase */
export function gate(phase, decision) {
  const proven = decision.status === 'proven';
  return {
    refused: phase === 'after' ? !proven : decision.status === 'blocked',
    reused: phase === 'before' && proven,
  };
}

function main(phase) {
  if (phase !== 'before' && phase !== 'after')
    throw new Error('Usage: ci-release-gate.mjs before | after');
  const { env } = process;
  const repo = env.GITHUB_REPOSITORY;
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  let decision;
  try {
    const base = previousReleaseBase(env.GITHUB_REF_NAME, repo);
    decision = releaseDecision(repo, tree, base, { ownRun: Number(env.GITHUB_RUN_ID) });
  } catch (error) {
    decision = { status: 'unreadable', unreadable: [error.message] };
  }
  const { refused, reused } = gate(phase, decision);
  const text = describeDecision(decision, tree);
  console.log(text);
  appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (refused) {
    console.log(`::error title=Release refused::${text.replaceAll('\n', '%0A')}`);
    process.exitCode = 1;
  } else if (phase === 'before') {
    appendFileSync(env.GITHUB_OUTPUT, `reused=${reused}\n`);
    if (!reused) console.log('Running the full suite on this tag.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2]);
