# CLAUDE.md — operational gotchas

Only what will bite you and isn't discoverable from the tree. Rationale lives in the linked
spec/ADR/test, not here.

## Rules

- **Comments explain WHY, never what.** If the why lives in `docs/adr|specs|plans`, the comment
  is a one-line pointer (`// see ADR 0002 §3`), not a re-explanation. Hard rule.
- **Fix root causes, no band-aids**: no specificity escalation, source-order reliance,
  `!important`, magic offsets, swallowed errors, `as any`/`@ts-ignore`. If a reusable thing forces
  consumers to override it, fix the thing. If the clean fix is bigger, say so and let the user choose.
- **No backward compatibility.** Change settings, file formats, protocols and APIs directly: no
  migrations, legacy readers or support for older versions.
- **Gate: `npm run verify`**. Pre-commit runs `lint-staged`. Never disable, narrow or defer a check.
  Inner loop: `npm run verify:quick`. CI runs on **ubuntu** — never rely on win32 behaviour
  (`path`, `\`, drive-letter casing, `process.platform`) in a unit test; normalise in the code.
- **Test placement** follows [test/README.md](test/README.md). Colocate unit tests with their subjects
  and put repository-wide guards in `test/repository/`.
- **Prove a change in the cheapest layer that can fail for it** ([test/README.md](test/README.md)). Add an e2e
  scenario (`test/e2e/scenarios/<feature>/<name>.e2e.mjs`) only when the failure needs the real app: PTY bytes, native
  input, focus, restart, windows, installer. Extend the feature's scenario before adding a file. Never leave it as
  "needs human smoke".
- **E2E runs remotely**: `npm run e2e:remote` (`--affected` default, `-- --full`, or `-- <names>`).
  A release tags on a passing `--release` or `--full` run of its tree. A scenario that failed or was flaky
  on a tree blocks that tree: fix it and commit. `-- --rerun <runId>` only supplies scenarios whose shard never started.
  On Windows or Linux, build first and run ONE exact name with `npm run e2e -- <name>`.
  Launch only via `launchElectron` and exit only via `finishScenario`. Quarantine only by a reviewed edit to `test/e2e/quarantine.json`.
- **CI skips its Linux checks on a tree that already passed them** (`test/e2e/ci/ci-checks-proof.mjs`). A check
  whose result can change while the tree doesn't belongs in `verify.yml`'s `fresh` job.
- **A loaded machine fails PTY e2es like a broken PTY does.** Confirm a local failure remotely
  before bisecting. Never kill processes by name. The user's sessions may share those names.
- **Docs layout is ADR 0003.** Find specs via `docs/specs/INDEX.md`; never glob the archive.
  User-facing changes go in `CHANGELOG.md`.

## Gotchas

**Host / platform**
- Bridge global is `window.agentDeck` (legacy name; renaming is cross-cutting). The renderer runs a fake
  shell without the bridge (`packages/client/bridge.ts`). Guard host APIs for `undefined`.
- Spawn git only via `runGitBin` (`packages/git/git-exec.ts`, sets `GIT_OPTIONAL_LOCKS=0`); otherwise our
  own `git status` rewrites the index and the watcher loops.
- Watch directories only via `watchDir` (`packages/node-support/watch-dir.ts`): a deleted watched dir loops
  ~80k events/s on Windows and pins the dir. On a Mac each `fs.watch` that opens or closes makes all others of its
  thread lose changes (`packages/node-support/mac-watch.ts`).
- Terminal state spans the Electron app, Conduit server and `hc` (ADR 0007). The server owns
  the active terminal attach and writes, while Electron observes output directly from `hc`.
  Keep those roles when changing resize or input. Packaged builds use the `hc` pin in
  `packages/runtime/runtime-pins.json` on all three packaged platforms.
- Keep the GPU switches in `apps/desktop/main/main.ts` (`ignore-gpu-blocklist`, `enable-unsafe-swiftshader`).
  `disableDomainBlockingFor3DAPIs` is deliberately NOT called (web-tab safety).
- User config is in `app.getPath('userData')` (`agents.json`, `sessions.json`); plans and review
  notes are in `<project>/.conduit/` (ADR 0002).
- `.husky/_` is husky's generated output and is tracked, so every worktree gets the hook shims.
  After bumping `husky`, run `npm install` and commit the regenerated `.husky/_` (guard: `test/repository/hooks-path.test.ts`).

**Security (host-enforced; the renderer is never load-bearing)**
- `conduit-preview:` confinement is in `apps/engine/workbench/preview/confine.ts`: one token per root = one
  origin; every path checked with `isInsideRoot` AND `findPlace` against **that token's** root;
  URL hand-parsed because `new URL()` collapses `..`. Any widening is a security change (ADR 0005).
- Web-tab popups are on; only `createGuestOpenGate` (`apps/desktop/main/workbench/webview-guard.ts`) — a fresh real
  gesture per open — keeps them from being a page→OS-browser channel.

**Terminal**
- PTY size must equal the xterm's size, and each Windows `Terminal` needs the host's `windowsPty`
  (without it a rows-grow loses lines to ConPTY's repaint).
- The persisted scrollback ring holds exactly what the terminal was shown; bytes we inject
  mid-stream are framed `ESC7…ESC8` (xterm runs DECRC on `?1049l`, `ESC[r` homes the cursor).
- WebGL addons only through `packages/client/terminal/terminal-gpu.ts` — a GPU-process restart wipes the shared
  glyph atlas. See `docs/runs/2026-10-11-render-triad/report.md`.
- `Terminal.onScroll` doesn't fire for wheel scrolls; also listen to `.xterm-viewport` `scroll`,
  and e2e must scroll with a real wheel. Claude Code's mouse tracking depends on its version.
- E2E writes into an xterm go through `writeToTerminal` (harness) — a bare
  `page.evaluate(() => new Promise(r => term.write(d, r)))` flakes on the runner.

**Monaco**
- Cross-file navigation only works because of `registerEditorOpener` (`packages/client/monaco/monaco-opener.ts`).
  Goto commands are `registerAction2` — `getAction()` returns null; use `packages/client/monaco/monaco-commands.ts`.
- The TS worker is ours (`packages/client/ts.worker.ts`). Project sources go in as `extraLibs`, never a
  model per file; use batched `addExtraLib` (`setExtraLibs` re-versions everything).
- Monaco's DOM is in our cascade: no bare generic class names, no global resets inside it
  (guard: `packages/client/editor/monaco-class-collision.test.ts`; `npm run text-fit`). Floating chrome must
  beat Monaco's own z-index (`.minimap` is 5).

**Renderer / React**
- New exported components and screen states need Storybook coverage. Install from the isolated lockfile with
  `npm ci --prefix tools/storybook`, and run `npm run storybook:build` before unit tests in a fresh worktree.
- `.btn` is for labels and takes the theme’s case and tracking. Use [ChoiceRow](packages/client/components/choice-row.tsx) for choices with rich content.
- Add a [visual scene](test/e2e/visual/shoot.mjs) for each new or redesigned screen. Compare its screenshots with the design reference before merging.
- Name each `docs/design/reference/<target>/<scene>.png` after its screenshot scene ID, including any state suffix.
- Any overlay over `.topbar` needs `-webkit-app-region: no-drag` — the drag mask ignores z-order
  and no e2e can see it (guard: `packages/client/workbench/drag-region.test.ts`).
- React `onWheel` is passive; bind natively with `{ passive: false }` to `preventDefault`
  (`packages/client/use-pan-zoom-stage.ts`).
- Zoomable surfaces apply their fit in `useLayoutEffect`, gated on `ready`, never `useEffect`.
- Always pass our `PDFWorker` to `getDocument` (`packages/client/pdf/pdf-setup.ts`); omitting it lets a
  document switch destroy the shared worker.
- Virtualized list rows are direct keyed children — `flatMap`, never `[row, extra]` per row.
- A leftover variable named after a DOM global (`name`, `status`, `open`, `event`) still
  type-checks; grep when renaming state (`confirm`/`alert`/`prompt` are lint-banned).
