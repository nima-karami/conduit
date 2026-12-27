# Tests that can be trusted and resumed

Tier: FULL. No separate spec: the requirements are in the first section. Milestones 1 and 2 are
planned as tasks; 3 to 5 are outlines until 2 has run for a while.

Owner, 2026-12-26: "a CI/CD process that can be resumed or doesn't fail all the time and it doesn't
flake"; "I know we have a lot of tests but are they really needed?"; "Are we trying to fix something
that shouldn't exist to begin with?"

## Requirements

| # | Requirement | Measured by |
|---|---|---|
| R1 | One test that fails by chance does not cost a new commit or a new full run | A run whose only trouble is one flake ends green |
| R2 | A result that was earned is kept. Running again runs only what is missing | A second run on the same code starts only scenarios without a result |
| R3 | An old secret or a new advisory does not turn an unrelated change red | No branch run fails on either |
| R4 | A bug that appears often still blocks a release | The table under decision 3 |
| R5 | A behaviour is proven once, in the cheapest layer that can fail for it | Milestone 4 |
| R6 | The suite can shrink as well as grow | The rules in task 1.5 |

Not goals: paid or self-hosted runners, end-to-end tests on Macs, a faster unit suite.

Not solved here: GitHub sometimes has no Mac free, and that job then shows red (13 of the failures
below). It doesn't block the Windows and Linux release today. For Previews it could, so the release spec (§4) publishes those two without waiting for a Mac. Semgrep's rules can also change overnight;
no such failure turned up in the measured week, so it stays as it is.

## What was measured

From 500 GitHub runs of 20 to 26 December and 354 end-to-end results.

- 46 runs had 300 scenarios or more. 5 had no failing scenario. 65 rows were FLAKY, over 53
  scenarios; 9 of those flaked more than once.
- In the 14 broad runs after 26 Dec 04:00 UTC a scenario flaked in 13 of 5,752 executions (0.23%).
  With 413 scenarios that gives a clean run 39% of the time. The sample is small.
- 24 jobs failed on the full-history secret scan, 4 on new advisories, 13 because no Mac came.
- A shard takes 670 to 1,100 s, of which about 130 s is setup (run 52011469872).
- All 14 `--affected` runs that week selected the full suite. One large branch dominated that week.
- 1,380 unit test files and 428 scenarios were reviewed by 9 subagents. 1,056 of the unit files were
  judged from test titles only.

The download failures of 25 December are not in this plan: `08b687b7` added a mirror that night and
none has happened since.

## Settled decisions

1. **The end-to-end workflow runs end-to-end tests only.** `verify.yml` already runs on every pull
   request, on `main` and at release.
2. **A result belongs to what was tested, not to the commit.** Each scenario gets a key made from the
   app, the harness and its own file. Release notes, docs, unit tests and other scenarios don't
   change it. This replaces requirement B5 of `docs/architecture/08-build-test-release.md`
   ("proven on the exact tree that ships") with "proven on the exact app that ships", so it gets
   an ADR.
3. **A flake is tried again ten times instead of blocking for good.** First attempt passes: passed. Fails, and the
   retry fails: failed. Fails, and the retry passes: ten more runs on two fresh machines. Two or more failures
   among the ten: failed. Otherwise passed, and recorded as flaky.

   | The bug fails this often | Gets through today | Gets through with this rule |
   |---|---|---|
   | always | 0% | 0% |
   | 50% | 50% | 50% |
   | 30% | 70% | 73% |
   | 10% | 90% | 97% |
   | 1% (noise) | 99% | 99.99% |

   Today's column is for one run. The owner accepts the weaker 10% row by accepting this plan. The
   table assumes a bug fails as often on a fresh machine as in the middle of a shard. One that needs
   load or a certain order will be confirmed as good more often than the table says.
4. **`failed` stays until something in the key changes.** There is no command that clears it. This includes a
   failure in the nightly run, which tests a given key at most once.
5. **No result is not a failure, and never a pass.** A lost machine or a lost report leaves its scenarios
   `missing`. They have to earn a pass before a release, so nothing is recovered from a dead run. The price: a failure
   whose report is lost gets another try, and a scenario that sometimes kills its machine is simply run again. The
   ADR says so, because `test/e2e/README.md` promises the opposite today. A scenario that was running when the
   step hit its time limit is a suspect, and is confirmed.
6. **Full secret history and advisories are checked nightly and at release.** A pull request checks
   its own commits, and advisories only when it changes dependencies.
7. **A scenario starts with no folder open.** One that needs the launch folder asks for it.
8. **No scenario is deleted on a reviewer's word.** The lower test is broken on purpose first and
   seen to fail. Two reviewers each proposed deleting the test the other one relied on
   (`tree-chevrons.e2e.mjs` and `tree-chevron.test.ts`).

Rejected: counting any retry as a pass (a bug that fails half the time would pass 75% of the time);
quarantining after one flake (raises green runs from 39% to about 47%, because flakes are spread
out); only cutting scenarios (200 scenarios would still be red one time in three); a limit on flaky scenarios per run (running
again would get past it, and each one is judged on its own anyway).

## Together with Preview and Stable releases

The spec "Preview and Stable releases" (pull request 6) decides what results are used for. This plan decides how they are earned and kept.

- **A Preview doesn't wait for this suite.** It needs the checks of `verify.yml` and a packaged app that opens. So a flake never holds one up, even before milestone 2.
- **The nightly run on `main` earns the results for a Stable.** A Stable starts at a Preview's commit, and its version and notes don't change the build key, so
  that night's passes count for 14 days. Only scenarios that depend on the tree, at most 42, and those without a result run again.
- **A nightly failure blocks a Stable of that code, not the next Preview.** The fix changes the key, so the next night judges it afresh.
- **Previews don't change keys.** Their version is written during the build and never committed. The Preview workflow is not a source of results.
- **Two new checks belong to the release spec, not to this suite:** the installed app opens and starts a terminal (its §4), and a Preview works with
  a machine on the last Stable (its §7). They test packages, so they have no scenario key and run for each Preview.

**Order:** milestone 1, then Previews (slices 1 and 2 of the spec), then milestone 2, then Stable from a Preview (slice 3). Milestone 1 comes first because `main` will
then require green checks, and a check that is red for another reason would stop every merge. Milestone 2 and slice 3 both change `release.mjs`, so they are not built at the same time.
Milestones 3 and 4 fit anywhere in between.

## Data flow after milestone 2

```
prepare   keys of every scenario ──► earlier results with the same build key
             │                              │
             └── verdict per scenario ◄─────┘
                    │ missing                     │ unconfirmed
shard 1..16     run once, retry once              │
                    │ failed then passed          │
triage          all of them ──────────────────────┤
confirm         one machine per scenario and half: 2 × 5 runs
report          merge rows ──► result.json ──► artifact e2e-build-<build key>
                                                   │
release gate    keys of the tag ──► the same verdicts ──► all passed? publish
```

The artifacts are the only stored state. `prepare`, the release command and the release workflow
ask the same function for the verdicts.

## Contracts

```js
// test/e2e/ci/ci-build-key.mjs
/** @typedef {{ path: string, blob: string }} TreeFile   one line of `git ls-tree -r` */
/** @returns {TreeFile[]} */
export function treeFiles(cwd = process.cwd())
/**
 * @param {TreeFile[]} files
 * @param {(path: string) => string} read
 * @param {{ tree: string }} meta
 * @returns {{ build: string, scenarios: Record<string, string> }}  40 hex characters each
 */
export function scenarioKeys(files, read, { tree })

// test/e2e/ci/ci-verdict.mjs
export const CONFIRM_RUNS = 10
export const CONFIRM_FAILURES_ALLOWED = 1
/** @typedef {'passed'|'failed'|'unconfirmed'|'missing'|'exempt'} Verdict */
/** `raw` is the status before quarantine rewrote it.
 * @typedef {{ name: string, key: string, status: string, raw: string, attempts: number, cancelled?: boolean, confirm?: { runs: number, failed: number } }} Row */
/** @returns {Map<string, { verdict: Verdict, flaky: boolean, run?: object }>} */
export function verdicts(inventory, keys, rows)

// test/e2e/ci/ci-evidence.mjs
/** @returns {{ rows: (Row & { run: object })[], unreadable: string[] }} */
export function buildEvidence(repo, build, { gh, now })
/** @returns {{ status: 'proven'|'missing'|'blocked'|'unreadable', scenarios: Map, unreadable: string[] }} */
export function releaseDecision(repo, keys, { gh, inventory, now })
export function describeDecision(decision)
```

Rules the code must hold:

- **Build key.** SHA-256 over sorted `path blob` lines. `package.json` and `package-lock.json` are hashed
  with the project's own version removed. Left out: `docs/`, Markdown at the root, `*.test.*`, `*.stories.*`,
  `tools/storybook/`, `tools/verification/`, `tools/release/`, `test/repository/`, `test/integration/`,
  scenario files, the quarantine, exclusion and timing files, and every workflow but `e2e.yml`.
  `test/e2e/ci/` **is** in the key: a branch that changes how results are written can't write them
  under `main`'s key. **Any path not on the list counts**, so a new folder makes keys stricter, never looser.
- **Scenario key.** The build key plus the scenario file. A scenario that opens this repository, or checks the release
  notes or the version shown to a person, also gets the Git tree. It says so by calling `checkoutFolder()` (harness) or `releaseText()` (`test/e2e/release-text.mjs`),
  itself or through a helper; the key looks for those two names in everything the scenario imports except
  `harness.mjs` and `release-text.mjs`, which define them. `launchApp` takes `openFolder: checkoutFolder()`; `openFolder: true` no longer exists.
  `test/e2e/e2e-harness-guards.test.ts` refuses `process.cwd()` and `REPO` as a session folder, and `CHANGELOG.md`
  read any other way. Two uses are fine without the tree: `REPO` to find a fixture or `out/`, and the version in `package.json` to match a
  test client to the build (`net-helpers.mjs`, which 84 scenarios import).
- **Verdict** does not depend on the order of the rows. First match wins:

  | Verdict | When |
  |---|---|
  | `exempt` | The scenario is excluded or quarantined now |
  | `failed` | A row whose `raw` is FAIL or TIMEOUT after its retry, or a `confirm` with two or more failures, complete or not |
  | `unconfirmed` | A FLAKY or UNFINISHED row, or a QUARANTINED-FAIL (never retried), and no `confirm` of ten finished runs |
  | `passed` | PASS or SKIP on the first attempt, or a `confirm` of ten runs with at most one failure |
  | `missing` | No row, or only INFRA or EXCLUDED |

  A `confirm` settles every FLAKY, UNFINISHED or QUARANTINED-FAIL row with the same key, also one from another run.
  A failure stored while a scenario was quarantined counts again once the quarantine is lifted: it has to be confirmed.
  A release also needs at least one PASS, as today.
- **Repeat runs a person starts** (`--repeat`) never enter the verdicts, neither their passes nor their failures. Looking into a flake must not
  block a release.
- **Cancelled runs** keep every finished row, passes and failures, so cancelling clears nothing. Only the row that was running is
  dropped. `report` sets `cancelled` when the workflow's conclusion is a cancel and the "Run scenarios" step did not reach its own time
  limit; GitHub calls both a cancel, so the step's duration decides.
- **Trust.** A row counts only when its artifact comes from `e2e.yml` or `release.yml` in this repository and its result names
  the run's own commit. From `test-plan.yml` only failures count, as today: its runs are `isolated` and never prove a release. A pass
  counts for 14 days (the limit `verify.yml` already uses for reuse), a failure for the 90 days its artifact is kept.
- **Unreadable evidence** refuses a release and makes `prepare` run the scenario again.
- **Confirming runs** are planned as (scenario, 5 runs) pieces, one piece per machine, at most 16 machines at a time. Five runs
  at the 210 s limit take 18 minutes, inside the step's 38. Their artifacts are named `e2e-confirm-<n>`. More than 128 scenarios to confirm
  don't fit GitHub's 256 jobs; the run then ends red and says so.

## Producer and consumer map

| Behaviour changed | Produced by | Consumed by | Touched |
|---|---|---|---|
| `verify` inside e2e | `e2e-remote-lib.mjs` default, `e2e.yml` input | `runStatus`, the printed summary | both |
| Scope of the secret scan and audit | `verify.yml` `fresh` | pull requests, `main`, nightly, `release.yml` `gate` | both |
| Folder at launch | `harness.mjs` `launchApp` | 269 scenarios that never mention `openFolder` | both |
| Artifact `e2e-tree-<tree>` | `e2e.yml` report | `ci-full-proof.mjs`, `release-tool.test.ts`, `gate-workflows.test.ts` | both, replaced by `e2e-build-<key>` |
| Artifact `e2e-ran-<tree>` | `e2e.yml` prepare | `treeEvidence` recovery | both, deleted: decision 5 needs no recovery |
| Artifact `e2e-full-<tree>` | `e2e.yml` report | `findReleaseTreeProof` | both, deleted |
| Nightly skipped when its tree already passed | `findFullTreeProof` | `e2e.yml` prepare | both: skipped when a nightly has finished on this build key |
| Confirming runs | `confirm` job | `report`, and the nightly `state` job (flake history) | both; `state` waits for `confirm` and reads `e2e-confirm-*` apart from `e2e-results-*`, so timings stay clean |
| UNFINISHED rows | `run-smoke.mjs`, `withLostJournals` | `ci-merge-results.mjs`, `ci-state.mjs`, verdicts | both; `withLostJournals` and `startedShards` are deleted, since `mergeResults` already writes INFRA for a planned scenario without a row |
| Cancelled older runs | `supersededRuns` in `e2e-remote-lib.mjs` | verdicts of the newer commit with the same key | verdicts only: a cancelled run leaves `missing` |
| "No e2e needed" | `isE2eIrrelevant` in `ci-affected.mjs` | `e2e-remote.mjs` | consumer: it asks the verdicts instead, so one list decides. `ci-affected` keeps its own for `--affected` |
| FLAKY row | `run-smoke.mjs` | `ci-merge-results.mjs`, `ci-state.mjs` history, the summary | merge and summary; the history still counts them |
| `previousReleaseBase` | `ci-full-proof.mjs` | `ci-checks-proof.mjs`, `release.mjs` `describeChecks` | moved, behaviour unchanged |
| `releaseInventory` | `ci-full-proof.mjs` | `test-plan.mjs`, `gate-workflows.test.ts` | moved, behaviour unchanged |

## Global constraints

- Gate: `npm run verify`. Never lower a check to get it green.
- Comments say why, not what. CI scripts are `.mjs` with a `.d.mts` beside them when TypeScript imports them.
- Pure logic takes its inputs as arguments and has unit tests; `gh` calls go through `ci-artifact.mjs`.
- Workflows keep pinned versions. No marketplace action for gitleaks (ADR 0004).
- Work happens on branches with pull requests. The owner merges.

## Milestone 1: failures that are about the change

### Slice 1.A: checks run in one place

**Check:** `npx vitest run test/e2e/e2e-remote.test.ts test/repository/gate-workflows.test.ts`, then a
pull request whose `fresh` job scans only its own commits.

**Parallel groups:** G1: 1.1 · G2: 1.2

**1.1 End-to-end runs stop running `verify`.**
Files: `tools/verification/e2e-remote-lib.mjs`, `.github/workflows/e2e.yml` (dispatch default),
`test/e2e/README.md`, `test/e2e/e2e-remote.test.ts`.
`parseArgs` sets `verify` to false unless `--verify` is given. Failing test first: "a full run asks for
end-to-end tests only", `parseArgs(['--full']).verify === false`.

**1.2 A pull request answers for its own commits.**
Files: `.github/workflows/verify.yml` (`fresh`), `test/repository/gate-workflows.test.ts`,
`docs/adr/0004-secret-scanning-and-precommit.md` (status note).
Full history and the audit are the default for every event. Two cases narrow it: `pull_request` scans
`--log-opts="<base>..<head>"`, and a `push` whose `github.ref_type` is `branch` scans the pushed range. In both the
audit runs only when `package-lock.json` changed. A release tag also arrives as `push`, so the test on `ref_type` is what keeps
its scan whole. Semgrep is unchanged. Failing tests first: "a release tag scans the full history", "a run
started by hand scans the full history".

### Slice 1.B: scenarios start clean

**Check:** two `npm run e2e:remote -- --full` runs with no scenario failing both of its attempts.

**Serial:** 1.3, then 1.4 (same file: `test/e2e/harness.mjs`).

**1.3 No folder at launch.** `launchApp` defaults `openFolder` to false. The harness gains `checkoutFolder()` and
`releaseText()` with the guard described under "Scenario key", and scenarios that open or read the repository use them
(also `view-switch` and `panel-motion`, which open `process.cwd()`). A fixture folder replaces the repository wherever its content doesn't
matter. The task prints how many scenarios still use either function. About 63 scenarios open the repository today, so a third or more need a fixture folder: this is the largest task of the milestone and
may become several pull requests by feature. **More than 42 left (a tenth of the suite) stops milestone 2**, since those can't carry a
result over to a release. Expect 53 scenarios that never
mention the option but name `REPO` to need a look; run the full suite and handle what fails. A scenario about the
launch folder passes `openFolder: checkoutFolder()`; any other opens its own temporary folder. Adding it just to
make a scenario pass is a failed task. `settleColdOpen` throws instead of logging when the folder it was asked for
never opens.

**1.4 A lost start is reported where it happens.** `openSession` stops swallowing the wait for the
terminal's first output, and stops taking any new session after 10 s. A caller whose agent prints nothing passes
`silent: true`.

### Slice 1.C: rules that let the suite shrink

**Check:** the owner has read the wording in the pull request.

**1.5** Files: `CLAUDE.md`, `test/README.md`.

- `CLAUDE.md`, instead of "Host/PTY/IPC changes get a `test/e2e/scenarios/…`": "Prove a change in the cheapest
  layer that can fail for it (test/README.md). Add an e2e scenario only when the failure needs the real app: PTY
  bytes, native input, focus, restart, windows, installer. Extend the feature's scenario before adding a file."
- `test/README.md`, added: "Acceptance criteria are not tests: one scenario per behaviour, not per criterion,
  machine or client. A sweep for a migration is deleted when the migration is done. Fixing a flake includes asking
  whether the test should exist."
- `test/README.md`, "A test that passes only on a second try is a bug" becomes the rule in decision 3,
  and only in the pull request of milestone 2.

## Milestone 2: results that are kept

Ships in one pull request: half of it would leave two release rules side by side. Old code stays in
use until slice 2.D switches over.

### Slice 2.A: keys and verdicts (pure code)

**Check:** `npx vitest run test/e2e/ci/ci-build-key.test.ts test/e2e/ci/ci-verdict.test.ts`

**Parallel groups:** G1: 2.1 · G2: 2.2

**2.1** Create `test/e2e/ci/ci-build-key.{mjs,d.mts,test.ts}`. Tests: a version bump and a changelog line
keep the build key; an app file, a lockfile dependency, the harness, `test/e2e/ci/` and an unknown new folder each change
it; editing one scenario changes only that scenario's key; a scenario that calls `checkoutFolder()`, or whose helper's
helper does, gets the tree; so does one that passes `openFolder: checkoutFolder()`; importing the harness alone does not.

**2.2** Create `test/e2e/ci/ci-verdict.{mjs,d.mts,test.ts}`. Tests: one per rule under "Verdict"; the same rows
shuffled give the same verdicts; a pass after a failure on the same key is still `failed`; a lifted quarantine brings the
stored failure back; one failure in five confirming runs with the other machine lost is `unconfirmed`;
a `--repeat` row changes nothing; a lifted exclusion is `missing`.

### Slice 2.B: evidence

**Check:** `npx vitest run test/e2e/ci/ci-evidence.test.ts`

**2.3** Create `test/e2e/ci/ci-evidence.{mjs,d.mts,test.ts}`, taking over `releaseInventory` and
`publishedTags`/`previousReleaseBase` with their tests. `recoverAttempt` and the run marker are not carried over. New tests: a row
from another repository or workflow does not count; a pass from 15 days ago does not, a failure from then does; a
cancelled run keeps its finished rows and drops the running one; a run that hit its time limit names a suspect; a test-plan pass does not count.

### Slice 2.C: the workflow

**Check:** on a branch, a temporary scenario that fails its first attempt on purpose. Run 1 ends green and lists it as flaky with
10 confirming runs. Run 2 on the same commit starts no shard. After a one-line edit to one scenario, run 3 starts
only that scenario. The temporary scenario is removed before the pull request.

**Serial:** 2.4, 2.5, 2.6 (all touch `.github/workflows/e2e.yml`).

**2.4** Move the setup steps of `shard` (not checkout, "Run scenarios" or uploads) into
`.github/actions/e2e-setup/action.yml` with input `names`, so `confirm` can use it too.

**2.5** `prepare` computes the keys, reads the evidence and plans only `missing`; `unconfirmed` goes straight to
`confirm`. A `fresh` input ignores earlier passes; the nightly sets it, since it measures how often tests flake, and is
skipped when a nightly already finished on this key. New jobs `triage` (ubuntu; reads the shard journals and plans the pieces) and
`confirm` (runs a piece through `--repeat 5 --attempt-base 1|6`). `repeatMatrix` would make 8 machines of 2 runs, so `ci-repeat-plan.mjs` gets
`confirmPieces(names)`. A `--repeat` run asked for by a person never counts as
`confirm`.

**2.6** `report` merges the confirming runs into the scenario's row, or makes one when it went straight to `confirm` (`ci-merge-results.mjs`), writes `key` on each row,
uploads `e2e-build-<key>` for 90 days and lists flaky scenarios in the summary. `runStatus`: a confirmed flake passes; earlier results count towards the
verdict and are shown as reused, with a link to their run.

### Slice 2.D: the switch

**Check:** `npx vitest run test/e2e tools/release test/repository/gate-workflows.test.ts`, and
`node test/e2e/ci/ci-release-gate.mjs before` on a prepared release branch finds the results `main` earned.

**2.7** `tools/verification/e2e-remote{,-lib}.mjs`: the default runs what is missing. `--rerun` and
`--release` are removed; running the command again does both jobs. `CLAUDE.md` and the text `release.mjs` prints name both
flags and change with it. `--fresh` is added. `--affected` stays, as an
early look only: its rows count, but it no longer decides a release.

**2.8** `tools/release/release.mjs`, `ci-release-gate.mjs`, `release.yml` use the new `releaseDecision`. The tag run executes only
missing scenarios. `ci-checks-proof.mjs` and `test-plan.mjs` import from `ci-evidence.mjs`.

**2.9** Delete `ci-full-proof.{mjs,d.mts}` and `e2e-full-proof.test.ts`. Write
`docs/adr/0011-end-to-end-results-by-build.md`; update `08-build-test-release.md`, `test/e2e/README.md` and `test/README.md`.

**What to expect.** With 413 scenarios and 0.23% flakes, about one scenario per run needs confirming. If flaky
scenarios really fail 2% of the time, 98% of runs end green; at 5%, 92%; at 10%, 78%. Which one is true is not known, so
the nightly records every `confirm`, and it is read after two weeks. These figures leave out scenarios that fail both attempts by
chance: all 4 seen in the sample had a real fault, in the app or in the test.

## Milestone 3: product bugs behind flakes (outline, can start at once)

Each starts with a test that shows the bug. No test is loosened for these.

| Bug | State | Where to start |
|---|---|---|
| An open menu of a sidebar row never updates: an agent that has just stopped gets no Relaunch in it | Confirmed in code. The same bug in dropdowns was fixed in 0.84.0 (`052ffd22`) | `packages/client/sessions/sidebar.tsx`, then the menus `app.tsx` builds |
| Input to a terminal that has not started yet is dropped while it says `running` | Described in the harness; `machine-page`, `typing-dropped-link` | Hold it until the terminal starts, or say "starting" |
| A folder made while its machine is offline never appears | Four runs | `folder-browser` |
| A new space can show twice | Not reproduced; `8cc6474e` may have fixed it | `packages/client/host/cloud-spaces.ts` |
| Two tabs after a drag that replaces a file | Not reproduced | `file-integrity-drag` |

## Milestone 4: fewer and better tests (outline)

One pull request per family. For each scenario: name the lower test, break the code, see it fail, then remove.

1. Tests that cannot fail or never run: `term-start-guard.test.ts` (tests a function written inside it),
   `large-folder-tree`, `headless-lite-enrollment`, `terminal-focus`.
2. Code nothing uses, with its tests: `repo-tracker-host.ts`, `session-resource-demand.ts`, `notes-watcher.ts`,
   `async-singleflight.ts`, `action-parity.mjs`. First move the guard for watching a home or root folder to
   `apps/engine/workbench/git/changes.ts`.
3. `editor-controls*`: 8 scenarios, 7.5 minutes, 20 failures in broad runs. Keep one walk on another machine and one typing check.
4. `overlay-popovers` and `panel-motion`: to stories, keeping one real resize.
5. Agent tools, auto-resume, permissions: rules to integration tests, one real path each.
6. Time limits (`folder-browser`, `terminal-on-open`, `terminal-cloud-loss`, `dashboard-agents`): to a nightly measurement that
   blocks nothing. Limits on how fast access is withdrawn stay.

The review marks 196 of 428 scenarios as movable, mergeable or removable. That is an upper bound from partial reading, not a target.

## Milestone 5: less machinery (outline, decided on data)

After two weeks of milestone 2, count how often `--affected` chose less than everything.

- Rarely: delete `ci-affected`, `ci-coverage-map`, nightly coverage and their tests. `render-plan.mjs` imports from
  `ci-affected.mjs`, so what it needs moves first.
- Often: keep it, as the default for early runs.
- Either way, decide on the "Test plan" workflow, which has only ever run beside the real checks: adopt it or delete it.

## Verification

Each task runs its named tests. Each slice runs its check. Each pull request runs `npm run verify`; slices 1.B, 2.C and 2.D also run the
full suite remotely.

Milestone 2 is done when a release is published using results earned on `main`, without a second full run. If Stables from a Preview don't exist yet, a release prepared from the commit of a nightly run shows it.

## Review

A separate reviewer without the backstory read the first version against the code and returned REVISE, with two blockers: a cancelled run became a
permanent failure, and the rule for the scenario key tied 260 of 428 scenarios to the whole tree. Both were checked and
hold. A second look found one more: a scenario that opens the launch folder was left out of the tree rule. All findings of both rounds are worked in. The reviewer has not
read the text after the second round, nor the section on Preview and Stable releases.

## Going back

Milestone 1 reverts by commit. Milestone 2 is one pull request: reverting it restores the old rule. Results stored by key are then
ignored, so the next release needs one full run.

## Deviation rule

If an assumption here turns out wrong, the task stops and the wrong piece is fixed or this plan is changed. No
special case, second copy or loosened check to get past it.
