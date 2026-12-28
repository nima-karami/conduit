# End-to-end tests (`test/e2e/`)

Scenarios in `scenarios/<feature>/<name>.e2e.mjs` drive the built Electron app through
Playwright. Run them by name. Vitest runs the harness unit tests alongside the harness code.
The GUI scenarios run separately from `npm run verify`.

- **The suite runs remotely:** `npm run e2e:remote` (= `--affected`), `-- --full` or
  `-- <name…>` shards it across GitHub-hosted `windows-latest` runners, retries a failure once
  (a pass is FLAKY), uploads a log, trace and screenshots per failed attempt, and writes the
  result JSON under `--out <dir>`, `$E2E_EVIDENCE_DIR`, or `conduit-e2e` in the caller’s temp
  directory, in that order. Needs a clean committed HEAD and `gh`.
- **Remote options** go after `npm run e2e:remote --`. Use `--repeat N` (2–50) with named
  scenarios, `--shards N` to set shard count, or `--no-wait` to dispatch and return exit code 3.
  The wait timeout defaults to 60 minutes. Set it with `--timeout <min>`. The timer starts
  when the run starts.
  A run is end-to-end tests only; `verify.yml` runs by itself on pull requests, `main` and releases.
  `--verify` adds that gate to the run and its verdict.
- **`--affected`** diffs HEAD against its merge-base with `origin/main`. Changes to host
  entry points, network code and link contracts, the build script, package manifests or the
  E2E workflow run the full suite. A docs-only diff can exit 0 without pushing. Changes under
  `test/e2e/` or `resources/`, and edits to `CHANGELOG.md`, always count.
- Run selection in `ci-affected.mjs` maps a scenario file to itself, import-only helpers to
  their consumers, and `CHANGELOG.md` to the update scenarios. Shared test infrastructure
  with unknown consumers runs the full suite. For other code changes, the selector uses
  function coverage from the last main nightly. Missing or out-of-function coverage falls
  back to the full suite. Selected runs include `core-smoke.json`. Coverage-based selections
  also include scenarios with older or missing coverage and scenarios marked to run every time.
- **Nightly** (`schedule` on main; `-f mode=nightly` on a dispatch): full suite with coverage, then
  the `e2e-state` artifact (timings, flaky history, coverage map) and a sweep of stale `ci/e2e/*`
  refs. The schedule can reuse a passing full-suite run for the same tree and skip new coverage.
  Only a run on `main` publishes `e2e-state`, and only main's is ever read; a
  `mode=nightly` dispatch elsewhere uploads `e2e-state-dry-run` instead.
- **Releases** need a clean `--release` or `--full` run on the release tree. `npm run release -- tag` and
  `release.yml` use the same decision (`releaseDecision` in `ci-full-proof.mjs`):
  - A scenario that failed, timed out or passed only on a retry, in any run or attempt on that tree,
    blocks the tree. A rerun doesn't clear it. Fix it, commit, and run `--release` on the new tree.
  - A scenario that started and never reported (UNFINISHED: a hang, the time limit, a lost machine) blocks
    the tree too. Each shard writes down a scenario before it starts it.
  - Only a scenario whose shard never started (INFRA) can be supplied by `-- --rerun <runId>`.
  - A run whose report was lost still counts against the tree: `prepare` leaves an `e2e-ran-<tree>`
    marker, and the decision reads the shards' journals and jobs. Evidence it can't read refuses the
    release.
  - With no results at all, the tag runs the full suite itself, and publishes only on that suite's proof.
  - "Previous release" is the last published GitHub release, so a refused tag's changes are tested again.
    When the releases can't be read, everything counts.
- **Mac files** wait for `mac-update.yml` to pass on the release tree, earlier or in the tag run itself.
  An attempt of it on that tree in the last 90 days, in any run, that failed, timed out or was cancelled
  after it began holds them back as a failed scenario does. A job no runner took doesn't count, and
  `restart-mac-jobs.yml` starts it again, up to eight times.
  Windows and Linux files don't wait.
- **The Linux checks** (`verify.yml`) are skipped when the same tree already passed them on `main`, in a
  dispatched run or in the nightly, on the same Node and Ubuntu version within 14 days. Pull requests
  always run them. Semgrep and the secret scan run every time. A pull request or a push to `main` scans its own
  commits and audits dependencies only when it changes them; the nightly, a release and a run started by
  hand check the full history and all advisories. On a tag, the earlier
  run must also have rendered every story affected since the previous release, or all of them.
- **Stories** are rendered on up to four runners: those a change affects on pull requests, pushes and
  tags, and all of them in `verify.yml`'s nightly run. The Storybook build lists what each story imports,
  including fonts and worker code, and what builds and renders them. A changed file that none of those
  name, and that isn't in a known unrelated folder, renders every story, and so does a base that isn't an
  ancestor of the tree. The nightly has its own README badge, red until a nightly passes, and
  `npm run release -- tag` prints its result before tagging. It doesn't block a release. To render everything by hand, run
  `gh workflow run verify.yml --ref <branch> -f stories=all`.
- **`quarantine.json`** (`{ "scenarios": { "<name>": { "reason", "since" } } }`, reviewed edits
  only): a listed scenario still runs, but its failure is `QUARANTINED-FAIL` and doesn't fail the
  run. The report lists quarantine candidates (FLAKY 3+ times in 14 nightly days).
- **Locally, one scenario at a time:** build with `npm run build`, then run
  `npm run e2e -- <exact-name>`. A Mac runs only `mac-*` (see below). More than one refuses
  (`CONDUIT_E2E_LOCAL_FULL=1` is a human-only escape hatch). A second local run waits on the
  machine-wide lock and names the owner. The harness lowers process priority unless
  `CONDUIT_E2E_PRIORITY=normal`. The wait is outside the scenario's 210 s budget. The runner
  reports LOCK-TIMEOUT after 20 min.
- **Scenarios launch only through `launchElectron` and exit only through `finishScenario`**
  (harness.mjs); `test/e2e/e2e-harness-guards.test.ts` enforces both. A profile dir a scenario
  keeps across relaunches comes from `profileDir()`: `launchElectron` refuses any other.
- **A scenario starts with no folder open.** One that needs a folder opens `sampleProject()`
  (`helpers/sample-project.mjs`) or its own temporary one. `checkoutFolder()` and `releaseText()` tie a scenario
  to every file in the repository, so use them only when nothing smaller shows the behaviour. `openSession` fails
  when the agent never starts or prints; an agent that prints nothing passes `silent: true`.
- **`remote-exclusions.json`** lists scenarios the hosted runner can't run (no OS focus, small
  display). They are skipped remotely, reported EXCLUDED with the reason, and run locally.

## Mac scenarios (`mac-*`)

A Mac runs only the scenarios whose name starts with `mac-`, and nothing else runs them. They use the
same commands: `npm run build`, `node apps/desktop/packaging/fetch-runtime.mjs`, then `npm run e2e -- mac-menu`.
`.github/workflows/mac-e2e.yml` runs all of them on `macos-latest`, every night, by hand, and for a pull
request that touches the Mac files. `linux-native.yml` does the same on Ubuntu for the scenarios that
only Linux can run. In both jobs a SKIP is a failure (`platform-results.mjs`).

GitHub often has no Mac free, and gives up on a job after about 15 minutes. So the Mac jobs of one branch or
pull request wait for each other (`mac-machine-…`), and `restart-mac-jobs.yml` restarts a job that never got a
machine. It never restarts one that did. In a release that waits for the `mac-signing` approval, another lost
Mac job restarts only after the decision, and a restarted signed build asks for approval again.

The nightly suite runs on Windows. If you add a check that only Linux makes to a shared scenario, add the
scenario to `SCENARIOS` in `linux-native.yml` and to `LINUX_HALVES` in `test/repository/platform-jobs.test.ts`.
Otherwise the check never runs in CI.

- **Exit code 69 means nothing ran.** A scenario named on a platform that can't run it ends with 69 and
  prints `NOT RUN` with the reason, through the runner or directly. In the remote suite on Windows,
  `mac-*` scenarios are SKIP rows instead, because the report and the full-suite proof read those.
- **Windows stay hidden**, so macOS never gives them focus, menu-bar keys or real full screen. The
  scenarios send the Electron events those cause and click menu items through Electron. A real key
  press, a real Dock click and Finder are checked by hand.
- **A real signed update** is `mac-signed-update.mjs`, run by `mac-update.yml` every night and for pull
  requests that touch the updater or the signing. It installs a packaged app into `/Applications`, so it
  refuses to run outside CI. It isn't a `.e2e.mjs` scenario, because the runner only drives unpackaged builds.
- **`mac-preload-helpers.mjs`** installs what must exist before the app starts: a stand-in for macOS's
  updater, a record of the status icon's tooltip and menu, and an `open-file` before `ready`.

See the [remote E2E spec](../../docs/specs/archive/2026-09-29-remote-e2e-lean-loop.md).

`native-file-drag` covers the Files tree drag handoff and `image-diff-compare` covers the image
comparison modes. Run both with `npm run e2e:remote -- native-file-drag image-diff-compare`.

## `paste.e2e.mjs` — terminal bracketed paste (Windows)

Regression test for the terminal paste fix in
`webview/components/terminal-pane.tsx`. The app removes the native Edit menu
(`Menu.setApplicationMenu(null)`), so **Ctrl+V has no accelerator** — the terminal
must handle it itself and route through xterm's `paste()`, which applies
**bracketed-paste mode**. Without that, a multi-line paste reaches a TUI (e.g.
Claude Code) as N separate lines and gets garbled.

The test launches the app, runs a bracketed-paste-aware reader in a real shell (it
enables `ESC[?2004h` so xterm brackets, and `ENABLE_VIRTUAL_TERMINAL_INPUT` so
ConPTY forwards the markers), presses a real **Ctrl+V**, and asserts the child
received the paste wrapped in `ESC[200~ … ESC[201~`:

```
Ctrl+V → terminal-pane handler → xterm.paste() (bracketed) → IPC → Conduit server → hc/ConPTY → child
```

Run it (Windows only):

```sh
npm run build            # ensure out/ has current code
npm run e2e -- paste
```

Exit code `0` on Windows means the scenario passed. The harness looks for Playwright in
`node_modules` and the npx cache. Run `npx playwright@1.63.0 --version` if it is missing. The scenario
uses a throwaway `--user-data-dir` to isolate it from your Conduit sessions and agents.
