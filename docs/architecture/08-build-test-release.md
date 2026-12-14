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
| B7 | Three packaged platforms: Windows x64, Linux x64, macOS arm64 | [build/check-runtime.mjs](../../build/check-runtime.mjs) refuses any other |

## Build pipeline

```mermaid
flowchart LR
  subgraph Sources
    E["electron/ + src/"]
    W["webview/"]
    S["server/ + src/"]
    T["native/tray<br/>Rust"]
  end
  subgraph esbuild["esbuild.mjs"]
    M[out/main.js<br/>out/preload.js]
    R[out/webview.js + workers<br/>out/index.html with CSP]
    SV[out/server/main.js<br/>out/server/supervise.js]
  end
  subgraph Pinned["build/fetch-runtime.mjs"]
    N[node 24.x]
    H[conduit-hc]
  end
  E --> M
  W --> R
  S --> SV
  T -->|tools/tray-build.mjs<br/>Windows only| TR[conduit-tray.exe]
  P[build/runtime-pins.json<br/>url + sha256] --> Pinned
  M & R --> ASAR[app.asar]
  SV & N & H & TR --> RT[resources/runtime/]
  ASAR & RT --> EB[electron-builder]
  CHK[build/check-runtime.mjs<br/>beforePack] -.guards.-> EB
  EB --> WIN[Windows NSIS .exe]
  EB --> LIN[Linux .deb + AppImage]
  EB --> MAC[macOS arm64 dmg<br/>unsigned, test only]
```

- **Bundles.** [esbuild.mjs](../../esbuild.mjs) builds everything in one parallel pass: the
  Electron main and preload scripts, the renderer, the Monaco, TypeScript, pdf.js and
  content-search workers, and the server and its supervisor. It also writes `out/index.html`
  with a strict Content Security Policy.
- **Pinned runtimes.** The server does not run inside Electron (see
  [1. Process model](01-process-model.md)), so the installer carries its own Node and the `hc`
  terminal runtime. [build/runtime-pins.json](../../build/runtime-pins.json) records a URL and
  a SHA-256 for each platform. [build/fetch-runtime.mjs](../../build/fetch-runtime.mjs)
  downloads into `build/vendor/`, deletes anything whose hash does not match, and never
  commits the result.
- **Packaging guard.** electron-builder silently skips a missing extra resource. So
  [build/check-runtime.mjs](../../build/check-runtime.mjs) runs before packing and fails the
  build if Node, `hc`, their licences, the server bundles or the MCP shim are absent.
- **Tray helper.** The Windows tray icon is a small Rust program in
  [native/tray](../../native/tray). It is the only native code Conduit builds.
  [tools/tray-build.mjs](../../tools/tray-build.mjs) enforces a 2 MB size budget.

The packaging configuration is the `build` block in [package.json](../../package.json).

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
| `check` | Biome, configured in [biome.json](../../biome.json) | Formatting, lint, banned calls such as `confirm` and `alert`, file naming |
| `typecheck` | `tsc` with [tsconfig.json](../../tsconfig.json) and [tsconfig.webview.json](../../tsconfig.webview.json) | Type errors, separately for host and renderer |
| `build` | esbuild | Bundling failures |
| `test:unit` | Vitest, configured in [vitest.config.ts](../../vitest.config.ts) | Logic regressions; many tests are structural guards (see below) |
| `tray:check` | cargo fmt, clippy, test via [tools/tray-check.mjs](../../tools/tray-check.mjs) | Rust tray regressions |
| `fallow:check` | Fallow | Dead code |
| `audit` | [tools/audit-gate.mjs](../../tools/audit-gate.mjs) | High or critical dependency advisories |
| `security` | [tools/security-scan.mjs](../../tools/security-scan.mjs) and [tools/secret-scan.mjs](../../tools/secret-scan.mjs) | Semgrep findings and committed secrets |
| `check:e2e-sleeps` | [tools/check-e2e-sleeps.mjs](../../tools/check-e2e-sleeps.mjs) | New fixed sleeps in e2e scenarios (a ratchet: the count may only fall) |

Two things about the gate are easy to get wrong:

- **Unit tests double as architecture guards.** A rule that used to live in a document is
  turned into a test that reads the source. Examples:
  [test/unit/hooks-path.test.ts](../../test/unit/hooks-path.test.ts) (hook shims are tracked),
  [test/unit/drag-region.test.ts](../../test/unit/drag-region.test.ts) (overlays over the title
  bar stay clickable) and
  [test/unit/e2e-harness-guards.test.ts](../../test/unit/e2e-harness-guards.test.ts) (every
  scenario launches and exits through the harness).
- **Local scans are best-effort; CI is authoritative.** Semgrep has no native Windows build, so
  the local `security` step skips with a notice when the tool is missing. The scans that count
  run in [.github/workflows/verify.yml](../../.github/workflows/verify.yml) on Ubuntu, with
  gitleaks run from a pinned binary over the full history.

`verify:quick` ([tools/verify-quick.mjs](../../tools/verify-quick.mjs)) is the inner loop: it
checks only files changed since the merge-base and runs only the affected unit tests. It is
explicitly not a gate.

## Testing

```mermaid
flowchart TB
  U["Unit — test/unit<br/>600+ files, runs in verify"]
  E["End-to-end — test/e2e/*.e2e.mjs<br/>real app, real PTYs, remote runners"]
  V["Visual scenes — test/e2e/visual<br/>screens in three themes vs design references"]
  S["Stress — test/e2e/stress<br/>many sessions, advisory timings"]
  U --> E --> V --> S
```

### End-to-end tests run remotely

A scenario is one file in [test/e2e](../../test/e2e) that launches the built app through
`launchElectron` in [test/e2e/harness.mjs](../../test/e2e/harness.mjs), drives it with
Playwright and exits through `finishScenario`. The window is created hidden when
`CONDUIT_E2E=1`, and on Linux the harness adds `--ozone-platform=headless` (requirement B4).

Locally you run one named scenario. Everything else goes to GitHub Actions:

```mermaid
sequenceDiagram
  participant Dev as Developer or agent
  participant Tool as tools/e2e-remote.mjs
  participant GH as GitHub Actions (e2e.yml)
  participant Shard as Windows shards (up to 16)

  Dev->>Tool: npm run e2e:remote
  Tool->>Tool: Require a clean tree, diff against main
  Tool->>GH: Push HEAD to ci/e2e/<sha>-<rand>, dispatch with a nonce
  GH->>GH: prepare — map changed files to scenarios,<br/>plan shards from past timings
  GH->>Shard: build, fetch runtime, run-smoke --retry --quarantine
  Shard-->>GH: per-scenario results
  GH->>GH: report — merge results, store a proof for this tree if clean
  Tool->>GH: Poll, download the result artifact
  Tool-->>Dev: PASS / FAIL / FLAKY per scenario, exit code
```

- **Affected selection.** [test/e2e/ci-affected.mjs](../../test/e2e/ci-affected.mjs) maps
  changed files to scenarios using function coverage recorded by the last nightly run. A change
  to shared infrastructure, or to code with no mapping, falls back to the full suite. A fixed
  core set always runs.
- **Flake policy.** [test/e2e/run-smoke.mjs](../../test/e2e/run-smoke.mjs) retries a failure
  once. A pass on retry is reported as `FLAKY`, and `FLAKY` fails the run. A release needs a
  full run with no retries.
- **Quarantine.** [test/e2e/quarantine.json](../../test/e2e/quarantine.json) lists scenarios
  whose failure is known and tracked. They still run. Editing the file needs review.

The layout and rules are in [test/e2e/README.md](../../test/e2e/README.md).

### Visual scenes

Green end-to-end tests prove behaviour, not appearance.
[test/e2e/visual/shoot.mjs](../../test/e2e/visual/shoot.mjs) drives the hidden app to a named
scene and captures it in the Aero, Aero Dark and Neon themes. Each new or redesigned screen
gets a scene, and its captures are compared with the reference image under
[design/reference](../../design/reference) before merging.

## Release and update

```mermaid
sequenceDiagram
  participant Dev as Maintainer
  participant Rel as tools/release.mjs
  participant CI as GitHub Actions
  participant GHR as GitHub Releases
  participant App as Installed app (electron/updater.ts)

  Dev->>Rel: npm run release
  Rel->>Rel: Bump version, move Unreleased notes<br/>into a dated CHANGELOG section,<br/>commit on release/vX.Y.Z
  Dev->>CI: npm run e2e:remote -- --full
  CI-->>CI: Store a full-suite proof keyed by the git tree
  Dev->>Rel: fast-forward main, npm run release -- tag
  Rel->>CI: Look up the proof for this exact tree
  Rel->>Rel: Create the annotated tag only if the proof exists
  Dev->>CI: Push tag → release.yml
  CI->>CI: verify gate, release notes from CHANGELOG
  CI->>GHR: Windows .exe + latest.yml, then Linux .deb, AppImage + latest-linux.yml
  App->>GHR: Check at startup and every 4 hours
  GHR-->>App: Download in the background
  App->>App: Install on quit. Agents keep running in the server
```

- **Tree proof (B5).** The tag step in [tools/release.mjs](../../tools/release.mjs) refuses to
  tag unless [test/e2e/ci-full-proof.mjs](../../test/e2e/ci-full-proof.mjs) finds a passing
  full-suite run for the same git tree: first attempt, full inventory, no failures.
- **One publisher.** [.github/workflows/release.yml](../../.github/workflows/release.yml)
  builds with `--publish never` and uploads with a single `gh release create`.
- **Update without stopping agents.** [electron/updater.ts](../../electron/updater.ts) uses
  electron-updater against GitHub Releases. Because sessions live in the server and `hc`, not
  in Electron, replacing the app does not end them. That property is the reason for the
  three-process split in [1. Process model](01-process-model.md).
- **Release notes in the app.** `CHANGELOG.md` ships inside the installer.
  [src/changelog.ts](../../src/changelog.ts) extracts the section for the running version and
  [src/release-notes-decision.ts](../../src/release-notes-decision.ts) decides whether to
  announce it.

### Signing

| Platform | State | Detail |
|---|---|---|
| Windows | Unsigned, signing-ready | [docs/WINDOWS-SIGNING.md](../WINDOWS-SIGNING.md) |
| macOS | Ad-hoc signed test builds only, no auto-update | [docs/MACOS-TESTING.md](../MACOS-TESTING.md), [.github/workflows/build-mac.yml](../../.github/workflows/build-mac.yml) |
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
- `check:e2e-sleeps` runs in the local gate but not in the CI workflow.
- [ADR 0004](../adr/0004-secret-scanning-and-precommit.md) says pre-commit scans for secrets.
  Today pre-commit runs only Biome through lint-staged.
