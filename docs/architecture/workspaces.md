# Conduit workspaces

The repository has five source directories, and two small ones beside them.

| Directory | Responsibility |
|---|---|
| `apps/` | Desktop, Engine, Cloud and Web code, with each application's packaging, deployment and shipped resources |
| `packages/` | Shared code and assets with explicit workspace exports |
| `tools/` | Build, verification, release, deployment and owner commands, including Storybook |
| `test/` | Repository guards, integration tests, end-to-end scenarios, helpers and fixtures |
| `docs/` | Architecture, decisions, specifications and design references |
| `design/` | The approved design, as reference images |
| `build/` | `cloud.json`, the Cloud address that Desktop and Engine are built with |

Run npm from the repository root. The root lockfile pins the application builds. Install Storybook
with `npm ci --prefix tools/storybook` for its separate toolchain. Declare each dependency in the
workspace that imports it. Workspace packages are private and their versions are independent of the
wire protocol.

Component stories use the feature folders under `tools/storybook/stories/components/`.
Screen stories are grouped by area under `tools/storybook/stories/screens/`. Foundations,
shared primitives and standalone surfaces have their own folders. Keep Storybook titles and
explicit IDs stable when moving story files so catalogue links keep working.

| Application | Source | Responsibility | Output |
|---|---|---|---|
| Conduit Desktop | `apps/desktop/{main,preload}` and `packages/client` | Installed Electron host, isolated bridge and React workspace | `out/main.js`, `out/preload.js`, `out/webview.js` |
| Conduit Engine | `apps/engine` | Machine sessions, files, Git, search, language servers, terminal arbitration, peer connections and Cloud sign-in | `out/server/` |
| Conduit Cloud | `apps/cloud` | Authentication, machine directory, relay and signed Library | `out/network/server.mjs` |
| Conduit Web | `apps/web` | Browser entry for the same client as Desktop: Editor, Dashboard, Library and settings of every machine | `out/client/` |

Desktop and Engine ship together. The local path works without Cloud. The separate hc process owns terminal lifetime. Keep existing output paths, profile formats and service names stable across updates. The [deployment guide](../../apps/cloud/deploy/README.md) covers setup and backup.

## Reuse

| Package | What it shares | What stays local |
|---|---|---|
| `packages/protocol` | Message schemas, the peer connection, sealing and certificate checks, Git failure and timeout contracts | Web stores device credentials. Cloud verifies approval. |
| `packages/ui` | Accessible status messages and count formatting for Desktop and Web | Screens, styling, focus and navigation |
| `packages/node-support` | Directory watchers and SQLite transaction handling | Database opening and domain rules |
| `packages/runtime` | hc commands, runtime pins, supervisor startup, shutdown and preparation | Session and window ownership |
| `packages/workspace` | Local session and workbench data, state transformations and Desktop–Engine contracts | Desktop window state, Engine storage and the Cloud protocol |
| `packages/git` | Git process invocation and cancellation | UI, repository discovery and features that use Git |
| `packages/assets` | Licensed fonts, shared icon and asset declarations | Desktop-specific artwork and installer icons |
| `packages/test-support` | Frozen protocol examples and the baseline decoder | Actual app adapters under test |

Use the existing contract before writing another validator. For example, Engine emits terminal events and Web validates them with the schema that defines TerminalEvent. The host receives launch metadata and a deferred action. The Engine adapter retains the original launch message until execution. An accepted schema alone confers no authority.

Use `packages/workspace/workbench` for workbench logic and types shared by the Desktop host, Engine and Client. Keep code used by a single process in that process's directory. For shared modules, specify
the public subpath in the package exports, declare the workspace dependency and import via the
`@conduit` package name. Keep producer and consumer changes together.

## Gates

Unit tests live beside their subjects under `apps/`, `packages/`, and `tools/`. Repository-wide
guards live in `test/repository/` and integration tests in `test/integration/`. See the
[test placement guide](../../test/README.md).

- `npm run check:boundaries` resolves imports and re-exports, including types, literal lazy imports and require calls. It blocks cross-app imports, test dependencies, private package entry points and package cycles. Browser value imports are checked transitively. esbuild inspects resolved bundle inputs during builds.
- `npm run typecheck` covers Desktop main and Engine through `tsconfig.json`, the renderer through
  `tsconfig.webview.json`, Cloud and Web through `tsconfig.network.json` and stories through
  `tools/storybook/tsconfig.json`.
- `npm run build` builds Desktop and Engine. `npm run build:network:server` and `npm run build:network:client` build Cloud and Web. CI checks all four, including network types.
- `npm run test:compatibility` exercises terminal fixtures and current Engine and Web behavior. Keep frozen examples independent of current schema changes. This suite also runs under the normal unit-test gate.
- For mixed builds, use an isolated Linux development checkout with the pinned hc binary, Playwright and its Chromium installed. Build both revisions separately. Run `npm run test:compatibility:builds -- /path/to/trusted-baseline/out` from the candidate checkout. This executes trusted code from each build. The command runs all eight baseline and candidate combinations of Web, Cloud and Engine against disposable local data. It checks native terminal input, reconnect and signed approval. Hashes and completed combinations are recorded under `.autoloop/compatibility/`. A failure stops the run. This additional command is manual. It does not certify installer upgrades or persistent-state rollback.

Deploy compatible readers before changing producers. Keep signed payloads versioned. Require explicit owner approval for a live Library cutover. For an unsupported operation, leave local work intact and report the required update.

## Sources

The checker uses [Oxc parser](https://github.com/oxc-project/oxc) and [Oxc resolver](https://github.com/oxc-project/oxc-resolver), both MIT licensed. The repository supplies its own dependency policy. Existing Zod, esbuild and Vitest integrations handle runtime validation, bundle metadata and tests. The frozen Web decoder comes from this repository at `024e898e`.
