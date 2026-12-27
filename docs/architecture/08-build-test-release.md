# 8. Build, gates, testing and release

[← Architecture overview](README.md) · Previous: [7. Renderer](07-renderer.md)

Most of Conduit's code is written by coding agents. That changes what the tooling has to do:
a check that depends on someone remembering to run it, or on judgment, does not hold. This page
covers how source becomes an installer, what stops a bad change, and how a release reaches a
running app.

## Requirements

| # | Requirement | Why |
|---|---|---|
| B1 | One command is the gate, and nobody narrows it | Agents will take any documented shortcut. See the Rules in [CLAUDE.md](../../CLAUDE.md) and [ADR 0001](../adr/0001-solidify-agent-readiness.md) |
| B2 | End-to-end tests drive the real packaged shape: Electron, the server, `hc` and real PTYs | The bugs that matter are in process hand-offs and terminal timing, which mocks don't reproduce |
| B3 | The developer's machine is not the test farm | A loaded machine fails PTY tests the same way a broken PTY does, and the owner's own agents run on it |
| B4 | A tested app never shows a window | Tests run while the owner works on the same desktop |
| B5 | A release is proven on the exact tree that ships | A green run on a different commit proves nothing about the tag |
| B6 | Third-party runtimes are pinned by hash | The app ships two binaries it does not build: Node and `hc` |
| B7 | Three packaged platforms: Windows x64, Linux x64, macOS arm64 | [apps/desktop/packaging/check-runtime.mjs](../../apps/desktop/packaging/check-runtime.mjs) refuses any other |

## Build pipeline

```mermaid
flowchart TB
  SRC["Source<br/>apps/, packages/"] --> ESB["tools/build/esbuild.mjs"]
  ESB --> APPB["App bundles<br/>main, preload, renderer, workers"]
  ESB --> SRVB["Server bundles<br/>server and supervisor"]
  PINS["runtime-pins.json<br/>URL and SHA-256"] --> FETCH["fetch-runtime.mjs"]
  FETCH --> RT["Pinned Node<br/>and conduit-hc"]
  TRAY["Tray helper (Rust)<br/>Windows only"]
  APPB --> EB["electron-builder<br/>guarded by check-runtime.mjs"]
  SRVB --> EB
  RT --> EB
  TRAY --> EB
  EB --> OUT["Windows .exe, Linux .deb and AppImage,<br/>macOS .dmg and .zip"]
```

- **Bundles.** [tools/build/esbuild.mjs](../../tools/build/esbuild.mjs) builds everything in one parallel pass: the
  Electron main and preload scripts, the renderer, the Monaco, TypeScript, pdf.js and
  content-search workers, and the server and its supervisor. It also writes `out/index.html`
  with a strict Content Security Policy.
- **Pinned runtimes.** The server does not run inside Electron (see
  [1. Process model](01-process-model.md)), so the installer carries its own Node and the `hc`
  terminal runtime. [packages/runtime/runtime-pins.json](../../packages/runtime/runtime-pins.json) records a URL and
  a SHA-256 for each platform. [apps/desktop/packaging/fetch-runtime.mjs](../../apps/desktop/packaging/fetch-runtime.mjs)
  downloads into `apps/desktop/packaging/vendor/`, deletes anything whose hash does not match, and never
  commits the result.
- **Packaging guard.** electron-builder silently skips a missing extra resource. So
  [apps/desktop/packaging/check-runtime.mjs](../../apps/desktop/packaging/check-runtime.mjs) runs before packing and fails the
  build if Node, `hc`, their licences, the server bundles or the MCP shim are absent.
- **Tray helper.** The Windows tray icon is a small Rust program in
  [apps/desktop/tray](../../apps/desktop/tray). It is the only native code Conduit builds.
  [tools/build/tray-build.mjs](../../tools/build/tray-build.mjs) enforces a 2 MB size budget.

[apps/desktop/packaging/electron-builder.json](../../apps/desktop/packaging/electron-builder.json) defines the shared resources and platform-specific installers.
The `build` block in [package.json](../../package.json) loads that file and names the GitHub release
destination used by the updater, About dialog and signing tools.

## The gate

```mermaid
flowchart TD
  A[Edit] --> Q["npm run verify:quick<br/>changed files only, not a gate"]
  Q --> C[git commit]
  C --> H[".husky/pre-commit<br/>lint-staged → Biome on staged files"]
  H --> V["npm run verify<br/>the gate"]
  V --> E["npm run e2e:remote<br/>affected scenarios on CI"]
  E --> MG[Merge to main]
  MG --> CI[".github/workflows/verify.yml<br/>same checks on Ubuntu, authoritative scans"]
```

`npm run verify` runs these in order (see `scripts` in [package.json](../../package.json)):

| Step | Tool | Catches |
|---|---|---|
| `check:boundaries` | [Workspace checker](../../tools/verification/workspace-boundaries.mjs) | Forbidden application imports and package cycles |
| `check` | Biome, configured in [biome.json](../../biome.json) | Formatting, lint, banned calls such as `confirm` and `alert`, file naming |
| `typecheck` | `tsc` with [tsconfig.json](../../tsconfig.json), [tsconfig.webview.json](../../tsconfig.webview.json), [Storybook](../../tools/storybook/tsconfig.json) and [network](../../tsconfig.network.json) | Type errors across applications and stories |
| `build` | esbuild | Bundling failures |
| `storybook:build`, `storybook:coverage` | Storybook | Broken stories and missing coverage |
| `test:unit` | Vitest, configured in [vitest.config.ts](../../vitest.config.ts) | Logic regressions; many tests are structural guards (see below) |
| `tray:check` | cargo fmt, clippy, test via [tools/build/tray-check.mjs](../../tools/build/tray-check.mjs) | Rust tray regressions |
| `fallow:check` | Fallow | Dead code |
| `audit` | [tools/verification/audit-gate.mjs](../../tools/verification/audit-gate.mjs) | High or critical dependency advisories |
| `security` | [tools/verification/security-scan.mjs](../../tools/verification/security-scan.mjs) and [tools/verification/secret-scan.mjs](../../tools/verification/secret-scan.mjs) | Semgrep findings and committed secrets |
| `check:e2e-sleeps` | [tools/verification/check-e2e-sleeps.mjs](../../tools/verification/check-e2e-sleeps.mjs) | New fixed sleeps in e2e scenarios (a ratchet: the count may only fall) |

Two things about the gate are easy to get wrong:

- **Unit tests double as architecture guards.** A rule that used to live in a document is
  turned into a test that reads the source. Examples:
  [test/repository/hooks-path.test.ts](../../test/repository/hooks-path.test.ts) (hook shims are tracked),
  [packages/client/workbench/drag-region.test.ts](../../packages/client/workbench/drag-region.test.ts) (overlays over the title
  bar stay clickable) and
  [test/e2e/e2e-harness-guards.test.ts](../../test/e2e/e2e-harness-guards.test.ts) (every
  scenario launches and exits through the harness).
- **Local scans are best-effort; CI is authoritative.** Semgrep has no native Windows build, so
  the local `security` step skips with a notice when the tool is missing. The scans that count
  run in [.github/workflows/verify.yml](../../.github/workflows/verify.yml) on Ubuntu, with
  gitleaks run from a pinned binary over the full history.

`verify:quick` ([tools/verification/verify-quick.mjs](../../tools/verification/verify-quick.mjs)) is the inner loop: it
checks only files changed since the merge-base and runs affected tests. It is
explicitly not a gate.

## Testing

| Layer | Where | What it proves | When it runs |
|---|---|---|---|
| Unit | `*.test.ts(x)` beside each module | Logic, and structural rules read from the source | In `verify`, on every change |
| Integration | [test/integration](../../test/integration) | Collaboration between components, real processes and filesystems | In `verify` |
| End-to-end | [test/e2e](../../test/e2e) | The real app with real PTYs behaves | On remote runners, before merge |
| Visual scenes | [test/e2e/visual](../../test/e2e/visual) | Each screen matches its design reference, in every registered theme | When a screen is added or redesigned |
| Stress | [test/e2e/stress](../../test/e2e/stress) | Many sessions at once; timings are advisory | On demand |

### End-to-end tests run remotely

A scenario is one file, `<feature>/<name>.e2e.mjs`, under
[test/e2e/scenarios](../../test/e2e/scenarios). It launches the built app through
`launchElectron` in [test/e2e/harness.mjs](../../test/e2e/harness.mjs), drives it with
Playwright and exits through `finishScenario`. The window is created hidden when
`CONDUIT_E2E=1`, and on Linux the harness adds `--ozone-platform=headless` (requirement B4).

Locally you run one named scenario. Everything else goes to GitHub Actions:

```mermaid
sequenceDiagram
  autonumber
  participant D as Developer or agent
  participant T as e2e-remote tool
  participant G as GitHub Actions
  D->>T: npm run e2e:remote
  Note over T: Require a clean tree.<br/>Diff against main
  T->>G: Push HEAD to a ci/e2e ref and dispatch
  Note over G: prepare: map changes to scenarios,<br/>plan up to 16 shards
  Note over G: shards, on Windows: build, fetch the runtime,<br/>run with retry and quarantine
  Note over G: report: merge results,<br/>store a proof for this tree if clean
  T->>G: Poll
  G-->>T: Result artifact
  T-->>D: PASS, FAIL or FLAKY per scenario
```

- **Affected selection.** [test/e2e/ci/ci-affected.mjs](../../test/e2e/ci/ci-affected.mjs) maps
  changed files to scenarios using function coverage recorded by the last nightly run. A change
  to shared infrastructure, or to code with no mapping, falls back to the full suite. A fixed
  core set always runs.
- **Flake policy.** [test/e2e/run-smoke.mjs](../../test/e2e/run-smoke.mjs) retries a failure
  once. A pass on retry is reported as `FLAKY`, and `FLAKY` fails the run. A scenario
  that failed or was flaky on a tree also blocks a release of that tree; the fix is a new commit.
- **Quarantine.** [test/e2e/quarantine.json](../../test/e2e/quarantine.json) lists scenarios
  whose failure is known and tracked. They still run. Editing the file needs review.

The layout and rules are in [test/e2e/README.md](../../test/e2e/README.md).

### Visual scenes

Green end-to-end tests prove behaviour, not appearance.
[test/e2e/visual/shoot.mjs](../../test/e2e/visual/shoot.mjs) drives the hidden app to a named
scene and captures it in the default theme, or with `--theme=all` in every theme in
[the registry](../../packages/workspace/themes/registry.ts), which today holds one. Each new or redesigned screen
gets a scene, and its captures are compared with the reference image under
[docs/design/reference](../design/reference) before merging.

## Release and update

```mermaid
sequenceDiagram
  autonumber
  participant M as Maintainer
  participant C as CI
  participant R as Releases
  participant A as Installed app
  Note over M: npm run release:<br/>bump, date the changelog,<br/>commit on release/vX.Y.Z
  M->>C: e2e:remote --release, or --full
  C-->>M: Proof stored for the tree
  Note over M: Fast-forward main.<br/>Tag only if the proof exists
  M->>C: Push the tag
  Note over C: Verify gate, release notes,<br/>build the installers
  C->>R: Publish the installers
  A->>R: Check at start, then every 4 h
  R-->>A: Download in the background
  Note over A: Install on quit.<br/>Agents keep running
```

- **Tree proof (B5).** The tag step in [tools/release/release.mjs](../../tools/release/release.mjs) refuses to
  tag unless [test/e2e/ci/ci-full-proof.mjs](../../test/e2e/ci/ci-full-proof.mjs) finds proof
  for the same git tree. Either a full-suite run or a `--release` run will do. A `--release` run
  covers the scenarios affected since the previous release. No scenario may have failed or been
  flaky on that tree.
- **One publisher.** [.github/workflows/release.yml](../../.github/workflows/release.yml)
  builds with `--publish never` and uploads with a single `gh release create`.
- **Update without stopping agents.** [apps/desktop/main/updater.ts](../../apps/desktop/main/updater.ts) uses
  electron-updater against GitHub Releases. Because sessions live in the server and `hc`, not
  in Electron, replacing the app does not end them. That property is the reason for the
  three-process split in [1. Process model](01-process-model.md).
- **Release notes in the app.** `CHANGELOG.md` ships inside the installer.
  [packages/workspace/workbench/changelog.ts](../../packages/workspace/workbench/changelog.ts) extracts the section for the running version and
  [apps/desktop/main/workbench/release-notes-decision.ts](../../apps/desktop/main/workbench/release-notes-decision.ts) decides whether to
  announce it.

### Signing

| Platform | State | Detail |
|---|---|---|
| Windows | Unsigned, signing-ready | [docs/release/windows-signing.md](../release/windows-signing.md) |
| macOS | Self-signed with one long-lived certificate, updates itself; not notarized | [docs/release/macos-signing.md](../release/macos-signing.md), [.github/workflows/release.yml](../../.github/workflows/release.yml) |
| Linux | No signing step | `.deb` and AppImage from the release workflow |

## Alternatives we rejected

| Alternative | Why not | Recorded in |
|---|---|---|
| Run end-to-end tests inside `verify` | They need a real Electron and real PTYs, take minutes, and fail on a loaded machine for reasons unrelated to the change | [ADR 0001](../adr/0001-solidify-agent-readiness.md) |
| Run the full suite on the developer's machine | It competes with the owner's running agents and produces false failures | [Remote e2e spec](../specs/archive/2026-09-29-remote-e2e-lean-loop.md) |
| Self-hosted or paid CI runners | Cost and upkeep; hosted runners with sharding reach the 25-minute target | [Remote e2e spec](../specs/archive/2026-09-29-remote-e2e-lean-loop.md) |
| Treat a retry-pass as a pass | It hides real races; a flaky pass now fails the run | [test/e2e/run-smoke.mjs](../../test/e2e/run-smoke.mjs) |
| Block local commits on Semgrep | Semgrep has no Windows build; CI is authoritative instead | [ADR 0001](../adr/0001-solidify-agent-readiness.md) |
| The gitleaks marketplace action | Action tags can be moved; CI downloads a pinned binary | [ADR 0004](../adr/0004-secret-scanning-and-precommit.md) |
| Lefthook for git hooks | Husky with lint-staged was already enough | [ADR 0004](../adr/0004-secret-scanning-and-precommit.md) |
| electron-builder's own publisher | It raced with itself and created duplicate releases | [.github/workflows/release.yml](../../.github/workflows/release.yml) |
| Commit the runtime binaries | Large binaries in git; a pin file with hashes gives the same guarantee | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |

## Known gaps

- A local `verify` can pass without running Semgrep or gitleaks when neither is installed.
- [ADR 0004](../adr/0004-secret-scanning-and-precommit.md) says pre-commit scans for secrets.
  Today pre-commit runs only Biome through lint-staged.
