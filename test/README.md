# Choosing what to run

Use Node 22 and the existing installs (`npm ci` and `npm ci --prefix tools/storybook`).
Preview any scope with `--plan`. For machine-readable paths and selection reasons, use
`npm --silent test -- --changed --plan --json`.

| Goal | Command |
|---|---|
| Run one suite | `npm test -- --focus packages/client/icons.test.ts` |
| Check a source file and its direct consumers | `npm test -- --focus packages/client/icons.tsx` |
| Check a feature locally | `npm test -- --focus apps/engine/sessions --local` |
| Review the branch and working tree | `npm test -- --changed --plan` |
| Check only uncommitted edits locally | `npm test -- --changed --base HEAD --local` |
| Run the local portion of the full matrix | `npm test -- --all --local` |
| Include GitHub runners for the pushed branch | `npm test -- --all --remote` |

Focus accepts a file, a directory, or a unique directory name. Exact tests and stories run by
themselves with their build prerequisites. Source focus prioritizes direct tests and stories.
Changed mode starts at the merge base with `origin/main` or your `--base`, includes staged,
unstaged and untracked files, and follows imports through consumers. Explicit rules cover IPC,
processes, shared fixtures and network contracts. Deleted inputs, renames, unknown ownership,
a missing base and changes to the planner or global build widen the run to all. A clean diff
records no proof. Run `--plan` before executing a large branch.

The runner returns 1 for errors and 2 for outstanding lanes. `--local` explicitly requests just
the local subset and can exit 0 with other lanes outstanding. Look in
`.autoloop/test-runs/<run>/receipt.json` for the plan, HEAD tree, dirty paths, completed lanes
and remaining work. A local receipt cannot authorize a release.

**Remote runs require opt-in.** `--remote` dispatches the Test plan workflow using GitHub CLI.
This requires a clean, pushed branch and the workflow on the default branch. GitHub Actions
also offers a manual scope picker. Hosted results cover hosted jobs only. Network checks require
the pinned hc binary from `node apps/desktop/packaging/fetch-runtime.mjs` and the browser from
`npx --yes playwright@1.63.0 install --only-shell chromium`. Use Linux for network runtime proofs.
For a complete run on an authorized, isolated proof host, use
`npm test -- --all --remote --two-machines --baseline /path/to/trusted/previous-build`.
The baseline must contain client, network and server builds. The two-machine proof uses the
preconfigured disposable server and guest under `.autoloop` and changes their test state.
Only use these inputs with trusted code. No mode publishes a release.

**CI adoption.** The pull request plan selects Linux native and Windows/Linux installation checks.
Four Vitest shards run the complete inventory in CI. The unit results job checks that each discovered
file appears in exactly one report, then compares failures with the test plan and warns on discrepancies.
The merge queue runs broad verification. Nightly comparison records the full inventory and looks up
scheduled jobs for the same commit. Main runs the native and installation workflows after each merge.
Use `npm run main:status` to see the latest push results for verify and the five platform workflows.
It exits 1 for a red workflow. If none is red, it exits 2 when a workflow has no result or its result cannot be read.
Windows scenario and macOS update failures on the same tree still block release. A hosted test-plan pass cannot replace
release evidence.

# Where a test goes

Put a test in the cheapest layer that can fail for the reason you care about. If a lower layer
already proves it, don't prove it again higher up; keep one real path through the app per behaviour.

| What could break | Layer | Where |
|---|---|---|
| Types, imports, source policy, build output | Static check | `npm run check`, `typecheck`, guards in `test/repository` |
| Logic with a definite answer | Unit | `*.test.ts` or `*.test.tsx` beside the module under `apps/`, `packages/`, or `tools/` |
| Git, files, processes, protocol, saved state, or collaboration between components | Integration: the real thing, no window | `test/integration` |
| How an individual component looks, reads or responds | Story, with assertions in `play` | `tools/storybook/` |
| Terminals, native input, focus across the shell, restarts, windows, installers | End-to-end | `test/e2e` |

- A lower-layer test replaces a higher one only when it fails for the same regression. Break the code,
  see both fail, then remove the higher one.
- Acceptance criteria are not tests: write one scenario per behaviour, not one per criterion, machine or
  client.
- Delete a sweep for a migration when the migration is done.
- Fixing a flake includes asking whether the test should exist.
- A test that passes only on a second try is a bug. Fix it; it doesn't count as a pass.
- A scenario for one platform must run on that platform somewhere. Skipping everywhere is a gap.

Vitest discovers colocated tests, repository guards and integration tests through `npm run test:unit`.
Shared test-only code and fixtures live in `test/helpers/` and `test/fixtures/`.

Install the Storybook toolchain with `npm ci --prefix tools/storybook`. Run `npm run storybook:build`
before running the story isolation or render-selection tests in a fresh checkout. Screenshot reference
images live in `docs/design/reference/`.

## When each layer runs

| When | What |
|---|---|
| Commit | Lint on staged files |
| Pull request | Static checks, unit, integration, affected stories, Linux native scenarios and Windows/Linux installation when their inputs change |
| Main | Broad verification, Linux native, installation on all three systems, and the three Mac workflows |
| Nightly | Everything: all stories in all themes, all scenarios on Windows, the platform scenarios on Mac and Linux |
| Release | The earlier results for that exact tree; a fresh dependency audit and secret scan; packaging |

An earlier Linux result must record complete unit coverage for the same tree. A missing, partial,
expired or failed result makes the checks run again. A full
Storybook render doesn't hold up a release, because Storybook isn't in the app people install.

Local Vitest runs and Storybook browser checks use at most 80% of available CPU slots, rounded down with a minimum of one worker.
Watch mode retains its lower 50% CPU limit.
At startup the runner budgets 80% of available memory, allowing 1 GiB for the controller and
768 MiB per worker. These estimates limit concurrency. They do not impose operating system
quotas. CI keeps its own defaults. Use `npm run test:unit -- --maxWorkers=2` for a smaller run.
