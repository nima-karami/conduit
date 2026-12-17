# Storybook for every component and screen — implementation plan

**Spec:** docs/specs/2026-12-16-storybook.md  **Tier:** FULL

S1 is buildable below. S2 and S3 are lane outlines, to be detailed once S1's exit check has passed.

## Goal
A Storybook in `storybook/` shows the real Conduit components and screens in any theme, and the gate fails when an exported component has no story.

## Architecture
`storybook/` is its own npm package with its own lockfile and TypeScript 6. Vite serves the app's source from `../webview` and takes React from the app's `node_modules`. Before any app module loads, a fake `window.agentDeck` is installed, so the app runs its hosted code path against story data. The preview page reloads whenever the story changes, so module state never carries over.

## Trial evidence for DN-2
Headless, Storybook 11.0.7, 2026-12-16, on a copy of this tree whose root `node_modules` was a symlink, as in our worktrees.

| Question | Result |
|---|---|
| Types resolve | Yes. The app's own TypeScript 7.0.2 checks stories, config and typed host handlers (`tsc -p storybook/tsconfig.json`). It rejected a story with a missing required prop |
| Controls populated | Yes. Toggle listed all 6 props with types and required marks. Docgen loads `typescript` 6.0.3 from `storybook/node_modules` |
| One React | Yes, **only with the `resolvedReact` override** in Contracts. `@storybook/addon-docs` has React as a hard dependency, so a second copy is always on disk, and Storybook aliases to it by default. `resolve.dedupe` and a Vite `resolve.alias` both lost to that alias. With the override, the bundle held only the app's `react`, `react-dom` and `scheduler` |
| DOMPurify | One copy, the app's 3.5.1 |
| Root compiler | Root `typescript` still 7.0.2; `tsc -p tsconfig.webview.json` exits 0 |
| Reset between stories | Yes. A window mark and a stored value were gone after navigating; theme and story id survived the reload |
| Three themes side by side | Yes. Three frames, and one Controls click changed all three |
| Composition mapping | Yes, in static and dev builds: 58 exported components on the main window with element counts, the toast portal included; on Settings, private parts too |
| Dead-code rule | By default a story counts as a use. With `storybook/**` in fallow's `ignorePatterns`, a story-only export is reported |
| Audit | 0 advisories in the new lockfile |
| Install and build | `npm ci --prefix storybook` honours `storybook/.npmrc`; 115 MB; build 6.9 s, 51 MB |

Not tried: PDF, Mermaid and the markdown editors (T3.7 proves them), and Composition's outlines.

If a later Storybook release removes `resolvedReact`, use `typescript.docgenSpecifier` with a second, differently named TypeScript 6 package in the root install. That is a supported option, and better than DN-2's fallback: it leaves the root `typescript` name, and `tools/verify-quick.mjs`, alone.

## Data flow
```
toolbar globals (in the URL) ──► StoryFrame ──update()──► SettingsProvider ──► <html data-*> and tokens
story parameters.host ─setStoryHost()─► story host (window.agentDeck)
   component ──post()──► webview/bridge.ts ──► host handler ──emit()──► message bus ──► component
                                             └─ none ──► HostFault ──► banner, console.error ──► render check fails
webview/**/*.tsx ──► checks/components.mjs ─┬─► coverage check (gate)
                                           ├─► virtual:conduit-components ──► docs page "Used by", "Private parts"
                                           └─► component marks ──► React commit hook ──► Composition panel
story id changes ──► location.reload() ──► fresh modules, empty storage
```

## Settled decisions — do not re-litigate
- Own folder, own lockfile, TypeScript 6 there only. Stories live in `storybook/stories/`, mirroring `webview/`.
- Exported components need a story. Private ones show inside their parents.
- `webview/mock.ts` is not reused: it holds personal paths. Fixtures are new and typed.
- Stories use the app's real styles. Nothing under `storybook/` restyles a component.
- Accessibility results are reported and never fail a check in v1. Text-fit findings are printed, not failed, because the detector calls itself a heuristic.
- Each worktree runs its own `npm ci --prefix storybook`. `storybook/node_modules` is never symlinked: it holds Storybook's Vite cache.

## Spec staleness
- **DN-2 "sharing the app's React"** needs the explicit override above. A second copy stays on disk, unused. Invariant 5 is enforced on the built bundle.
- **§2.1 "reusable private ones … are exported"** conflicts with invariant 6: an export used only by a story is reported as dead code. `Slider`, `Segmented` and `ColorField` therefore move to their own files, imported by `settings-page.tsx`. Exported components go from 245 to 248.
- **§4 "the list may only shrink"** would block every new component that truly can't be shown alone. The plan enforces the rule as written; see Decisions Needed.
- **§2.4 "Window size (screens)"**: a story that fixes a Storybook global also locks its toolbar control. The size therefore applies to every story, default 1440×900.
- **§2.4 "the app's minimum"** measured: 900×560 (`electron/main.ts:948-949`).
- **§2.3 "opens already in its state"**: `App` keeps open panels in private state, so screen stories click their way there under a cover that lifts when the page is ready.

## Global constraints
- Gate: `npm run verify`, run by the lead under the repo's gate lock. **Lanes run only `npm run verify:quick` and the named tests in their task.** Capture exit codes directly, never through a pipe.
- Node `^22.22.2 || ^24.15.0 || >=26`. Pinned: `storybook`, `@storybook/react-vite`, `@storybook/addon-docs`, `@storybook/addon-a11y` 11.0.7; `typescript` 6.0.3; `vite` 8.4.4.
- CI is Ubuntu. Normalise `\` to `/` in every path that becomes an id.
- Kebab-case files, PascalCase components, single quotes, width 100. No `any`, `@ts-ignore`, `!important` or swallowed errors. Comments say why only.
- Headless browsers only. Never open a window. Stop processes by the PID you started.
- Fixtures: paths under `/demo/`, people "Alex" and "Sam", hosts under `example.com`. No real names, paths, addresses or tokens.
- Commit per task in your own worktree, with the identity from `git log main`. No merge and no push from a lane. Lanes don't open sessions or launch agents.

## Out of scope
A Button component, new themes, hosting, picture comparison, changes to `webview/mock.ts`, and any change to how a component looks.

## Contracts
The lead commits all of these in Slices 1 and 2. Lanes never edit them; a misfit is a stop-and-report.

**C1. Config** — `storybook/main.ts`
```ts
const config: StorybookConfig & { resolvedReact: { react: string; reactDom: string } };
// Not in Storybook's public type, so the intersection is needed. Values: realpathSync of
// <repo>/node_modules/react and <repo>/node_modules/react-dom.
```
- `stories: ['./stories/**/*.stories.tsx']`; `staticDirs: ['./out/workers']`. `run.mjs` also copies `assets/icon.png` and `assets/icon-dev.png` there, because the app loads them as `./icon.png`.
- `core: { disableTelemetry: true, disableWhatsNewNotifications: true }`.
- `viteFinal` adds `server.fs.allow: [repo, realpath(repo/node_modules)]` and a DOMPurify redirect equivalent to `tools/monaco-dompurify.mjs`.
- `storybook/.npmrc` holds `legacy-peer-deps=true`, so no second `@types/react` is installed.
- `storybook/tsconfig.json` extends `../tsconfig.webview.json`, with `typeRoots: ["../node_modules/@types"]`, `include: [".", "../types"]`, `exclude: ["node_modules", "out"]`.

**C2. Fake host installer** — `storybook/host/story-host.ts`
```ts
export type HostBridge = NonNullable<Window['agentDeck']>;
export type StoryEmit = (msg: HostToWebview) => void;
export type StoryHandlers = {
  [K in WebviewToHost['type']]?: (
    msg: Extract<WebviewToHost, { type: K }>,
    emit: StoryEmit,
  ) => void;
};
export interface StoryHostSpec {
  /** Emitted in order once the story has mounted and subscribed. */
  messages?: readonly HostToWebview[];
  /** Story behavior. Overrides the base handler and may defer or omit its reply. */
  on?: StoryHandlers;
  /** Promise-style bridge calls, such as `library` or `lsp`. */
  bridge?: Partial<Omit<HostBridge, 'win' | 'windowsPty' | 'initialSettings'>>;
}
export interface HostFault { kind: 'message' | 'bridge'; name: string }
export function installStoryHost(initialSettings: AppSettings): void;
export function setStoryHost(spec: StoryHostSpec): void;
export function emitStoryMessages(): void;
export function hostFaults(): readonly HostFault[];
```
Invariants:
- `installStoryHost` runs from `storybook/host/install.ts`, the first import in `preview.tsx`, because `webview/bridge.ts` reads `window.agentDeck` once at import.
- It also replaces `localStorage` in the story page with an in-memory one (the manager shares the real one), fixes `Date` at 2026-01-15T10:00:00Z, and seeds `Math.random` and `crypto.randomUUID`. Timers stay real.
- A message with no handler, or a missing bridge method, records a `HostFault` and calls `console.error('[story host] unhandled <kind>: <name>')`. Handler replies run after the posting turn in order. Only base handlers are checked for required replies. Base visibility and change subscriptions send one repository snapshot per requested session, and settings updates broadcast state with the new settings. A missing method rejects with the same text. Optional bridge members (`trayAvailable`, `windowsPty`, `library`, `mcpSetup`) read as `undefined`.
- `storybook/host/base-handlers.ts` exports `baseHandlers: StoryHandlers`, which lists one-way messages individually (such as `log` and `term:facts`) and gives typed responses to request messages. No wildcard.

**C3. Fixtures** — `storybook/fixtures/base.ts`
```ts
export type StateMessage = Extract<HostToWebview, { type: 'state' }>;
export const demoAgents: AgentDefinition[];
export const demoSessions: Session[];
export const demoProjects: Project[];
export const demoRepos: RepoDTO[];
export function stateMessage(patch?: Partial<StateMessage>): StateMessage; // settings = the page's current ones
export function connected(): Extract<HostToWebview, { type: 'server:state' }>;
export const LONG_TEXT: string; // 180 characters, with one 60-character unbroken word
```
A lane's own fixtures go in `storybook/fixtures/<lane>.ts`, built on these types. `as` casts on messages are not allowed.

**C4. Story frame** — `storybook/lib/story-frame.tsx`, `storybook/lib/globals.ts`, `storybook/lib/controlled.tsx`
```ts
// globals.ts
export interface StoryGlobals {
  theme: 'aero-dark' | 'aero' | 'neon' | 'all';
  density: AppSettings['density'];
  fontSize: AppSettings['fontSize'];
  background: AppSettings['background'];
  reduceMotion: 'on' | 'off';
}
export const DEFAULT_GLOBALS: StoryGlobals; // aero-dark, comfortable, medium, aurora, off
export function globalsFromUrl(search: string): StoryGlobals; // unknown values fall back to the default
export function settingsFor(g: StoryGlobals): AppSettings; // through coupleThemeDefaults; 'all' reads as aero-dark
// story-frame.tsx
export function StoryFrame(p: { globals: StoryGlobals; children: ReactNode }): ReactElement;
// controlled.tsx — a story whose value prop follows its change callback and updates Controls
export function controlled<P extends object>(
  Component: ComponentType<P>,
  bind: { value: keyof P & string; onChange: keyof P & string },
): (args: P) => ReactElement;
```
`StoryFrame` sets `<html data-story-ready="true">` after boot fonts, the story's `play`, finite animations and two animation frames. A thrown error sets `data-story-error` to its message instead.

**C5. Screen story helper** — `storybook/lib/screen-story.ts`
```ts
export type ScreenStep = (page: HTMLElement) => Promise<void>;
export interface ScreenSpec {
  host: StoryHostSpec;
  /** Real clicks and keys that open the state. Empty for the main window. */
  open?: readonly ScreenStep[];
  /** CSS selector that exists only once this state is showing. */
  settled: string;
}
export function screenStory(id: ScreenStateId, spec: ScreenSpec): StoryObj<typeof App>;
```
- `id` must be a string literal: the coverage check reads it from source.
- The open steps and settled selector use the canvas owner document’s body, so they include portals. The settled wait gives up after 10 s with `screen <id> never showed <selector>`.
- Every screen file's meta is `{ component: App, title: 'Screens/<Place>', parameters: { layout: 'fullscreen' } }`.
- `ScreenStateId` is the union exported by `storybook/checks/screen-states.d.mts`.

**C6. Component catalogue** — `storybook/checks/components.mjs`, with `components.d.mts`
```ts
export interface ComponentEntry {
  id: string;           // 'webview/components/toggle.tsx#Toggle'
  name: string;
  file: string;         // repository-relative, '/' separators
  exported: boolean;
  importedBy: string[]; // ids of components whose file imports this one
}
export function componentsIn(source: string, file: string, loadSource?: (file: string) => string | undefined): Omit<ComponentEntry, 'importedBy'>[];
export function catalogue(root: string, onProblem?: (problem: string) => void): ComponentEntry[];
```
The catalogue recognizes top-level functions and classes that render JSX or create React elements, React wrappers such as `memo`, `forwardRef` and `lazy`, aliases of components, and component factories such as `glyph`. It includes private PascalCase and uppercase components as well as public exports. Portals and components that return children or null are included. Relative imports and re-exports are resolved to their source before classifying component and data exports. A public entry is keyed by its exported name, including `default`; unclassified capitalized runtime exports, destructured exports and star re-exports are reported together. Known data exports and non-rendering classes are excluded. Type-only declarations, React contexts and `X.Provider` aliases are excluded. The catalogue parses TSX with `oxc-parser`, an exact direct dependency of `storybook/package.json`. `virtual:conduit-components` exports `components: ComponentEntry[]`, declared in `storybook/virtual.d.ts`.

**C7. Coverage lists** — `storybook/coverage/<lane>.json`, one per lane, so lanes never share a file
```json
{
  "notYet": ["webview/components/board-view.tsx#BoardView", "screen:board/empty"],
  "exempt": [{ "id": "webview/settings.tsx#SettingsProvider", "reason": "Draws nothing; every story runs inside it" }]
}
```
```ts
// storybook/checks/coverage.mjs (+ coverage.d.mts)
export interface CoverageList { notYet: string[]; exempt: { id: string; reason: string }[] }
export interface CoverageInput {
  components: ComponentEntry[];
  screens: readonly string[];              // 'screen:<place>/<state>'
  stories: { file: string; covers: string[] }[];
  lists: Record<string, CoverageList>;     // keyed by file name
  baseline: string[] | null;               // ids listed at the baseline; null before the seed
  baselineScreens?: readonly string[] | null;
  historicalCoverage?: readonly string[];
}
export function coverageProblems(i: CoverageInput): string[]; // one line per problem; empty = pass
export function storyCovers(source: string, file: string): string[];
```
- Coverage requires a named story export. It counts the component its meta imports, an exported `screenStory` with a literal id, or the gallery's literal `parameters.coversFile: 'webview/icons.tsx'`.
- Problems include missing coverage, stale or duplicate listings, empty exemption reasons, listings added after the baseline, removed screen states and re-listing a previously covered id. Moving an id from `notYet` to `exempt` is allowed.
- The CLI reads the baseline from the merge base with `origin/main`. When that is HEAD, use its first parent. If the baseline has no lists, use the branch commit that first added `storybook/coverage/exempt.json` and seeded all 19 lists. It prints that commit and checks story history from the seed through the branch. A shallow clone or missing merge base fails with fetch advice.

**C8. Story files.** One per exported component: `storybook/stories/<source folder under webview>/<component-in-kebab>.stories.tsx`, such as `stories/components/commit-diff-view.stories.tsx`. Titles: `Foundations/…`, `Primitives/<Name>`, `Components/<Area>/<Name>`, `Surfaces/<Name>`, `Screens/<Place>`. Every file has one story per meaningful state, a long-text story where it takes text, and an empty one where it takes a list. Callbacks use `fn()` from `storybook/test`.

## Producer/consumer map
| Behavior changed | Produced by | Consumed by | Sides this plan touches |
|---|---|---|---|
| Host messages in stories | `storybook/host` | `webview/bridge.ts` subscribers | Producer. The consumer is unchanged: `agentDeck` is its existing seam |
| Display settings in stories | Toolbar globals | `webview/settings.tsx` | Producer. The provider's public `update` is used as it is |
| Settings controls | New `slider.tsx`, `segmented.tsx`, `color-field.tsx` | `webview/components/settings-page.tsx`, the only user (recursive search) | Both |
| `typecheck`, `verify` scripts | `package.json` | verify.yml, release.yml (through verify.yml), build-mac.yml, local runs | Both: both workflows gain the second install |
| `quickSteps` result | `tools/verify-quick.mjs` | Its `main` and `test/unit/verify-quick.test.ts` | Both |
| Audit result | `tools/audit-gate.mjs` | `npm run audit` | Both. `judgeAudit` is unchanged |

## Protected files that change (`nimbus.project.json` list)
| File | Change | Why |
|---|---|---|
| `package.json` | New scripts `storybook`, `storybook:build`, `storybook:coverage`, `storybook:check`; `typecheck` also checks `storybook/tsconfig.json`; `verify` also runs `storybook:coverage` | Running it, and keeping stories typed and complete |
| `tools/verify-quick.mjs` | Adds the Storybook type check and the coverage step when `webview/`, `src/`, `types/` or `storybook/` changed | Lanes run only this, and `vitest --changed` can't see a missing story |
| `.github/workflows/verify.yml` | Second install; coverage step; new `storybook` job | The gate needs both, and the render check belongs in CI |
| `.github/workflows/build-mac.yml` | Second install; `fetch-depth: 0` | It runs `npm run verify`, which now needs the merge-base |
| `nimbus.project.json` | Adds `storybook/checks/**` to `protected_paths`, at S1's end | Guards the new checks as the old ones are. Coverage lists stay out: S2 lanes must shrink them, and the baseline rule already stops them growing |

Not changed: `package-lock.json`, `biome.json`, `tsconfig.json`, `tsconfig.webview.json`, `vitest.config.ts`, `.husky/**`, `quarantine.json`, `check-e2e-sleeps.mjs`. Outside the list, `.fallowrc.json` gains one ignore pattern, which makes the dead-code check stricter for `webview/` (measured), and `tools/audit-gate.mjs` gains a second lockfile. S2 and S3 lanes may only remove lines from their own coverage file.

## File map
| Path | Action | Responsibility |
|---|---|---|
| `storybook/package.json`, `package-lock.json`, `.npmrc`, `tsconfig.json`, `storybook.lock` | create | The isolated package (C1); `storybook.lock` is written by the Storybook CLI |
| `storybook/main.ts` | create | Storybook and Vite config |
| `storybook/preview.tsx` | create | Decorators, toolbar, page reset, docs page |
| `storybook/manager.ts` | create | Neutral frame; registers Composition |
| `storybook/run.mjs` | create | `dev` or `build`: bundle workers, pick a free port, start Storybook |
| `storybook/virtual.d.ts` | create | Types for `virtual:conduit-components` |
| `storybook/plugins/component-catalogue.ts` | create | Vite plugin for the virtual module |
| `storybook/plugins/bundle-report.ts` | create | Writes `out/site/story-modules.json`: module ids, and each story's import closure |
| `storybook/plugins/component-marks.ts` | create | Registers each component's identity for Composition |
| `storybook/host/install.ts`, `story-host.ts`, `base-handlers.ts` | create | The fake host (C2) |
| `storybook/fixtures/base.ts` | create | Shared typed data (C3) |
| `storybook/fixtures/viewers.ts`, `review.ts` | create | Data for T3.7 and T4.2 |
| `storybook/lib/globals.ts`, `story-frame.tsx`, `controlled.tsx`, `screen-story.ts` | create | C4, C5 |
| `storybook/lib/side-by-side.tsx` | create | Three theme frames |
| `storybook/docs/docs-page.tsx` | create | Docs page with "Used by" and "Private parts" |
| `storybook/composition/commit-hook.ts`, `read-composition.ts`, `outline.ts`, `panel.tsx`, `events.ts` | create | Composition panel |
| `storybook/checks/components.mjs`, `screen-states.mjs`, `coverage.mjs`, `render.mjs`, `render-judge.mjs`, `behavior.mjs` | create | Checks |
| `storybook/checks/components.d.mts`, `screen-states.d.mts`, `coverage.d.mts`, `render-judge.d.mts` | create | Types for the checks that tests or stories import |
| `storybook/coverage/{agents,links,permissions,messages,review,editor,plans,shell}.json` | create | S2 lanes' lists |
| `storybook/coverage/screens-{side,work,project,settings,people}.json` | create | S3 lanes' lists |
| `storybook/coverage/s1-{controls,display,foundations,viewers,screens}.json` | create, then delete | S1 lanes' lists |
| `storybook/coverage/exempt.json` | create | `SettingsProvider` |
| `storybook/stories/**` | create | Stories, placed by C8 and named in each task |
| `storybook/stories/foundations/live-tokens.ts` | create | Reads token values from the live stylesheet |
| `webview/components/slider.tsx`, `segmented.tsx`, `color-field.tsx` | create | Moved out of Settings |
| `webview/components/settings-page.tsx` | modify | Imports those three |
| `test/unit/story-coverage.test.ts`, `story-render-judge.test.ts`, `story-dead-code.test.ts`, `story-isolation.test.ts`, `story-globals.test.ts`, `story-fixtures.test.ts` | create | Gate tests |
| `test/unit/verify-quick.test.ts` | modify | Expects the two added steps |
| `tools/audit-gate.mjs`, `tools/verify-quick.mjs`, `tools/verify-quick.d.mts`, `.fallowrc.json` | modify | Gate wiring |
| `package.json`, `nimbus.project.json`, `.github/workflows/verify.yml`, `.github/workflows/build-mac.yml` | modify | As listed above |
| `CLAUDE.md` | modify | One line: a new exported component needs a story, and a new worktree needs `npm ci --prefix storybook` |

No `CHANGELOG.md` entry: the shipped app doesn't change.

## Scripts
1. `storybook/run.mjs <dev|build>`.
2. `storybook/checks/coverage.mjs`.
3. `storybook/checks/render.mjs [--only <file prefix>] [--base <sha>] [--all] [--theme <id>]`.
4. One-off `seed-coverage.mjs <repo>` in the OS temp directory: writes the 19 lists from the catalogue and the tables below, so nobody types the ids.

## Slices (S1)

### Slice 1: The folder and its gates
**Check:** `npm run storybook:build && npx vitest run test/unit/story-isolation.test.ts test/unit/story-dead-code.test.ts` passes, and `npm run typecheck` exits 0 with the root compiler at 7.0.2.

**Parallel groups:** none · Serial (lead): T1.1, T1.2, T1.3
**Claims (serial lane):** `package.json`, `.fallowrc.json`, `.github/workflows/verify.yml`, `.github/workflows/build-mac.yml`

#### Task 1.1: The isolated package
**Files:**
- Create: `storybook/package.json`, `storybook/package-lock.json`, `storybook/.npmrc`, `storybook/tsconfig.json`, `storybook/main.ts`, `storybook/preview.tsx`, `storybook/run.mjs`, `storybook/plugins/bundle-report.ts`, `storybook/stories/components/toggle.stories.tsx`
- Modify: `package.json` (scripts `storybook`, `storybook:build`)
- Test: `test/unit/story-isolation.test.ts`

**Interfaces:**
- Produces: C1; `out/site/story-modules.json` as `{ modules: string[]; stories: Record<string /* story file */, string[] /* repo files it imports */>; preview: string[] }`
- Consumes: `webBuild(out)` from `esbuild.mjs`

**Steps:**
- [ ] Failing tests: 'the Storybook bundle holds exactly one React, the app’s' — every `react`, `react-dom` and `scheduler` module resolves under the root `node_modules`, and at least one `react/` module is present. Without a built site the test fails with "run npm run storybook:build". 'the app bundle and package hold no story or Storybook module' — the metafile inputs of `webBuild()` and the `build.files` globs match nothing under `storybook/` or `node_modules/@storybook`.
- [ ] Run — expect FAIL: no site.
- [ ] Build it. `run.mjs` runs Storybook with its working directory at `storybook/` and `-c .`, as in the trial. Workers and site go to `storybook/out/`, which `.gitignore` already covers.
- [ ] Watch the React test fail once with `resolvedReact` removed, then restore it.

`story-isolation.test.ts` needs a built site, so T1.2 puts `storybook:build` before `test:unit` in `verify` and in verify.yml.

#### Task 1.2: Types, install and audit in the gate
**Files:**
- Modify: `package.json` (`typecheck`, `verify`), `tools/audit-gate.mjs`, `.github/workflows/verify.yml`, `.github/workflows/build-mac.yml`

**Interfaces:**
- Produces: `npm run typecheck` ends with `&& tsc -p storybook/tsconfig.json --noEmit`, run by the root compiler
- Consumes: `judgeAudit` from `tools/audit-policy.mjs`, unchanged

**Steps:**
- [ ] `audit-gate.mjs` judges `.` and `storybook` in turn with the same exceptions, prefixes each line with the folder, and fails if either fails.
- [ ] Prove each: a wrong prop type in the toggle story fails `typecheck`; a known-vulnerable package in a scratch copy of the second lockfile fails `audit`. Revert both.
- [ ] Add `npm ci --prefix storybook` after `npm ci` in both workflows, and `fetch-depth: 0` in build-mac.yml.

#### Task 1.3: Stories don't count as a use
**Files:**
- Modify: `.fallowrc.json` (`ignorePatterns` gains `"storybook/**"`)
- Test: `test/unit/story-dead-code.test.ts`

**Steps:**
- [ ] Failing test: 'an export used only by a story is reported as unused' — in a temp project with `webview/index.tsx`, one component file exporting `Used` and `OnlyInStory`, a story importing both, and the repo's own `ignorePatterns`, `fallow --skip health` names `OnlyInStory` and not `Used`.
- [ ] Run — expect FAIL: the story counts as a use (measured).
- [ ] Add the pattern. `npm run fallow:check` on the repo still passes.

### Slice 2: Contracts
**Check:** `npx vitest run test/unit/story-coverage.test.ts test/unit/story-globals.test.ts test/unit/story-fixtures.test.ts` passes, `npm run storybook:coverage` exits 0, and `screens-main-window--populated` reaches `data-story-ready="true"` headless with no host fault.

**Parallel groups:** none · Serial (lead): T2.1 → T2.5. Lanes branch from the commit that ends this slice.
**Claims (serial lane):** `storybook/main.ts`, `storybook/preview.tsx`, `package.json`, `tools/verify-quick.mjs`, `.github/workflows/verify.yml`, `CLAUDE.md`

#### Task 2.1: Settings from the toolbar
**Files:**
- Create: `storybook/lib/globals.ts`, `storybook/lib/story-frame.tsx`, `storybook/lib/controlled.tsx`
- Modify: `storybook/preview.tsx`, `storybook/stories/components/toggle.stories.tsx` (uses `controlled`)
- Test: `test/unit/story-globals.test.ts`

**Interfaces:**
- Produces: C4
- Consumes: `coupleThemeDefaults(prev, patch)` from `webview/themes.ts`; `loadBootFonts` from `webview/terminal-fonts.ts`

**Steps:**
- [ ] Failing test: 'choosing Neon brings its fonts, icons and code surface' — `settingsFor({ ...DEFAULT_GLOBALS, theme: 'neon' })` equals `{ ...DEFAULT_SETTINGS, ...coupleThemeDefaults(DEFAULT_SETTINGS, { theme: 'neon' }) }`. Also: 'an unknown value in the link falls back to the default'.
- [ ] Implement. Window size uses Storybook's viewport global with 1440×900 (default), 1100×720 and 900×560.

#### Task 2.2: Fake host, fixtures and page reset
**Files:**
- Create: `storybook/host/install.ts`, `storybook/host/story-host.ts`, `storybook/host/base-handlers.ts`, `storybook/fixtures/base.ts`
- Modify: `storybook/preview.tsx`
- Test: `test/unit/story-fixtures.test.ts`

**Interfaces:**
- Produces: C2, C3
- Consumes: `globalsFromUrl(search: string): StoryGlobals`, `settingsFor(g: StoryGlobals): AppSettings`

**Steps:**
- [ ] Failing test: 'story files hold no personal paths, addresses or tokens' — scans `storybook/**/*.{ts,tsx}` for drive letters, `/home/`, `/Users/`, emails outside `example.com`, and strings starting `ghp_`, `github_pat_`, `sk-` or `xox`; a planted sample string is caught.
- [ ] `preview.tsx` `beforeEach`: if another story has already shown in this page, call `location.reload()` and never resolve; otherwise `setStoryHost(parameters.host ?? {})`. Docs pages set `parameters.docs.story.inline: false`.
- [ ] `StoryFrame` calls `emitStoryMessages()` in its mount effect. Parent effects run after the story's, so every subscriber exists by then.

#### Task 2.3: Component catalogue and docs page
**Files:**
- Create: `storybook/checks/components.mjs`, `storybook/checks/components.d.mts`, `storybook/plugins/component-catalogue.ts`, `storybook/virtual.d.ts`, `storybook/docs/docs-page.tsx`
- Modify: `storybook/main.ts`, `storybook/preview.tsx`, `storybook/package.json` and its lockfile (`oxc-parser`)
- Test: `test/unit/story-coverage.test.ts`

**Interfaces:** Produces: C6

**Steps:**
- [ ] Failing test: 'finds functions, classes, memo components and same-file factory constants, and skips contexts, Provider aliases and the factory' — on inline source. 'every icon export is in the catalogue': `webview/icons.tsx` gives 49 exported entries on v0.80.3, `SessionGlyph` included. Also, on the real tree: `Toggle` and `SettingsProvider` are found, `SidebarTreeProvider` and `PlanDocContext` are not. No total is asserted, since it changes with every component. Check it once by hand: 245 exported on v0.80.3, 49 of them icons.
- [ ] Docs page: title, primary story, controls, all stories, "Used by" (names linked to their docs) and "Private parts".

#### Task 2.4: Coverage check
**Files:**
- Create: `storybook/checks/coverage.mjs`, `storybook/checks/coverage.d.mts`, `storybook/checks/screen-states.mjs`, `storybook/checks/screen-states.d.mts`, `storybook/coverage/*.json` (19, from the file map)
- Modify: `package.json` (`storybook:coverage`, `verify`), `tools/verify-quick.mjs`, `tools/verify-quick.d.mts`, `test/unit/verify-quick.test.ts`, `.github/workflows/verify.yml`, `CLAUDE.md`
- Test: `test/unit/story-coverage.test.ts`

**Interfaces:**
- Produces: C7; `SCREEN_STATES: readonly ScreenStateId[]` from `screen-states.mjs`
- Consumes: `catalogue(root: string): ComponentEntry[]`

**Steps:**
- [ ] Failing test: 'names a new exported component that has no story' — `coverageProblems` with one unlisted component returns exactly `webview/components/new-thing.tsx#NewThing has no story`. One test each for: a stale entry, a missing component, an empty reason, an id listed twice, an id added since the baseline, and a `notYet` to `exempt` move that passes. Plus, in a temp git repository whose main has no lists: an id added after the seed commit fails.
- [ ] Failing test in `verify-quick.test.ts`: 'a webview change also type-checks the stories and checks coverage'. The existing expectations keep their order; the new steps come before vitest. `docs/**`-only changes add neither. The steps are tool `tsc` on `storybook/tsconfig.json`, with `/` replaced by `-` in its build-info name, and a new tool `storyCoverage` running `storybook/checks/coverage.mjs`.
- [ ] Seed the lists with the one-off script.
- [ ] Prove it on the tree: add an exported component to `webview/components/toggle.tsx`, see `npm run storybook:coverage` exit 1 naming it, revert.

#### Task 2.5: Screen helper and the first screen
**Files:**
- Create: `storybook/lib/screen-story.ts`, `storybook/stories/screens/main-window.stories.tsx` (populated only)

**Interfaces:**
- Produces: C5
- Consumes: `stateMessage(patch?: Partial<StateMessage>): StateMessage`, `connected()`, `StoryHostSpec`

**Steps:**
- [ ] Add base handlers until the main window has no faults. The trial's list: `mcp:ownerPermissions:get`, `getReleaseNotes`, `visible`, `changes:subscribe`, `network:get`, `watchFiles`, `log`, `term:facts`, `readDir`, `review:loadNotes`, `requestProject`, `term:start`, `updateSettings`, `persistDocs`, `indexProject`, and the bridge method `lsp`. Those with a reply get a typed one, and `term:start` replays a recorded capture.
- [ ] A story whose `settled` never appears shows the named error.

### Slice 3: Parallel lanes
**Check:** every lane's own check passes, and `npm run storybook:coverage` exits 0 after they merge.

**Parallel groups:** G1: T3.1 · G2: T3.2 · G3: T3.3 · G4: T3.4 · G5: T3.5 · G6: T3.6 · G7: T3.7
**Claims:** `storybook/main.ts`, `storybook/preview.tsx` and `storybook/manager.ts` belong to G6 only. No lane edits `package.json` or another lane's coverage list.

Each lane that owns listed ids has its own temporary list, removes ids as their stories land, and deletes the file when it is empty: G1 `s1-controls.json`, G2 `s1-display.json`, G3 `s1-foundations.json`, G7 `s1-viewers.json`, and G9 (Slice 4) `s1-screens.json`. So every lane's `verify:quick` stays green on its own.

#### Task 3.1: Primitives — controls (G1, 14 components)
**Files:** Create `storybook/stories/components/` `choice-row`, `disclosure`, `segmented-radios`, `select-field`, `popover`, `context-menu`, `modal-layer`, `confirm-dialog`, `rename-input`, `auto-save-delay-field`, `image-zoom-controls`, `diff-controls-bar`, `quit-scrim` `.stories.tsx`; modify `toggle.stories.tsx` (all states); delete `storybook/coverage/s1-controls.json`.
**Interfaces:** Consumes `controlled(Component, { value, onChange })`, `LONG_TEXT`.
**Check:** `node storybook/checks/render.mjs --only components/` once G5 has merged; before that, each story opens headless with `data-story-ready="true"`.
- [ ] States from `docs/UI.md` §3 (rest, focus, disabled, selected), open state for popovers and dialogs, long text.

#### Task 3.2: Primitives — display (G2, 14 components)
**Files:** Create `storybook/stories/components/` `panel-frame`, `tree-chevron`, `tree-chevron-spacer`, `empty-state`, `refusal-chip`, `request-type-icon`, `agent-mark`, `lines-pending`, `header-diffstat`, `repo-tag-pill`, `toasts`, `session-pill`, `error-boundary` `.stories.tsx`, and `storybook/stories/file-type-icon.stories.tsx`; delete `storybook/coverage/s1-display.json`.
**Interfaces:** Consumes C2, C3.
**Check:** as T3.1.
- [ ] `error-boundary` shows its fallback through a child that throws. That story sets `parameters.expectedErrors: ['story: planned error']`.

#### Task 3.3: Foundations (G3)
**Files:** Create `storybook/stories/foundations/` `colours`, `type`, `spacing-radius-elevation`, `motion`, `icons`, `buttons` `.stories.tsx`, and `storybook/stories/foundations/live-tokens.ts`; delete `storybook/coverage/s1-foundations.json`.
**Interfaces:** Produces `liveTokens(prefixes: readonly string[]): { name: string; value: string }[]`, read from the page's stylesheets.
- [ ] No literal token value appears in these files. `icons` shows every export of `webview/icons.tsx` and sets `parameters.coversFile: 'webview/icons.tsx'`. `buttons` shows `.btn` plain, primary, ghost, danger, warn and small in each state.

#### Task 3.4: Settings controls in their own files (G4)
**Files:** Create `webview/components/slider.tsx`, `webview/components/segmented.tsx`, `webview/components/color-field.tsx` and their three stories; modify `webview/components/settings-page.tsx`.
**Interfaces:** Produces, copied unchanged from `settings-page.tsx:959`, `:1058`, `:1082`:
```ts
export function Slider(p: { min: number; max: number; step: number; value: number; onChange: (v: number) => void; format: (v: number) => string }): JSX.Element;
export function Segmented<T extends string>(p: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }): JSX.Element;
export function ColorField(p: { value: string; onChange: (v: string) => void }): JSX.Element;
```
**Call sites:** `settings-page.tsx:733`, `:748`, `:775`, `:927` (Segmented); `:794`, `:808`, `:914` (Slider); `:899` (ColorField).
- [ ] A move: same markup, classes and labels. Proof: existing Settings unit tests stay green, and a headless capture of Settings › Appearance in all three themes is pixel-equal before and after.

#### Task 3.5: Render check (G5)
**Files:** Extract `loadPlaywright` into `test/e2e/load-playwright.mjs`, re-export from `test/e2e/harness.mjs`, and test in `test/unit/load-playwright.test.ts` in a separate commit. Create `storybook/checks/render.mjs`, `storybook/checks/render-judge.mjs`, `storybook/checks/render-judge.d.mts`. Test: `test/unit/story-render-judge.test.ts`.
**Interfaces:**
```ts
export interface StoryVisit {
  id: string; theme: string; ready: boolean; storyError: string | null;
  consoleErrors: string[]; pageErrors: string[]; foreignRequests: string[];
  faults: HostFault[]; expectedErrors: string[];
}
export function judgeVisit(v: StoryVisit): string[];
export function storiesToVisit(i: {
  stories: Record<string, string[]>; preview: string[]; changed: string[]; all: boolean;
}): string[];
```
Consumes `out/site/story-modules.json` (T1.1), `loadPlaywright()` from `test/e2e/load-playwright.mjs`, `auditTextFit(page)` from `test/e2e/visual/text-fit.mjs`.
- [ ] Failing test: 'a thrown error, a logged error, a network request and an unknown message each fail and name the story' — four visits, each giving one line that starts with the story id and theme. Also: 'a change to a file the preview loads selects every story'; 'a change to one component selects only the stories that import it'; 'an expected error that never happens fails'.
- [ ] Each visit is a new page at `iframe.html?id=…`, reduced motion on, 4 at a time, 20 s limit. Any origin but the local server's is blocked and recorded.
- [ ] Prove it: plant a story that posts an unknown message, see exit 1 naming it, remove it.

#### Task 3.6: Composition panel (G6)
**Files:** Create `storybook/plugins/component-marks.ts`, `storybook/composition/events.ts`, `commit-hook.ts`, `read-composition.ts`, `outline.ts`, `panel.tsx`, `storybook/manager.ts`. Modify `storybook/main.ts`, `storybook/preview.tsx`.
**Interfaces:**
```ts
export interface CompositionItem { id: string; name: string; count: number; storyId: string | null }
export function readComposition(): CompositionItem[];   // exported components only, in tree order
export function outlineComponent(id: string | null): void;
export const COMPOSITION_LIST = 'conduit/composition/list';
export const COMPOSITION_OUTLINE = 'conduit/composition/outline';
```
- [ ] As proven: the plugin appends `globalThis.__conduitMark?.(file, { A, B })` to each `webview/**/*.tsx` module, because minifying loses names. The reader takes roots from `__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot`. `commit-hook.ts` installs that hook and is imported in `preview.tsx` straight after `./host/install`. The reader matches `fiber.type` then `fiber.elementType`, and takes each match's nearest DOM elements, portals included.
- [ ] Outlines are labelled boxes in a fixed layer outside the story's root. They never touch the component's own elements.
- [ ] Panel: a `list`; each row has a toggle `button` and a `link`. States: "Reading the screen…", "No components found", "No story yet".
- [ ] Check, headless, on `screens-main-window--populated`: the list includes `Sidebar` and `Toasts`; choosing `AgentRow` draws as many outlines as there are rows; `StatusBar` links to its stories or says "No story yet".

#### Task 3.7: Heavy viewers (G7) — settles DN-1
**Files:** Create `storybook/stories/components/` `pdf-viewer`, `mermaid-diagram`, `markdown-viewer`, `plan-editor` `.stories.tsx`, and `storybook/fixtures/viewers.ts`. Delete `storybook/coverage/s1-viewers.json`.
- [ ] Each opens headless in three themes with no error, and shows its content: a PDF page canvas with non-blank pixels, a Mermaid `svg`, a rendered heading, and typed text appearing in the editor.
- [ ] Open the PDF, plan editor and Mermaid stories in turn 10 times and compare worker and WebGL context counts on the first and last visits. The S2 review group adds the diff story to `storybook/checks/viewer-resources.mjs` when it adds the story.
- [ ] If one can't render, stop and report the cause. Don't exempt it.

### Slice 4: Screens, side by side and CI
**Check (S1 exit):** `npm run storybook:check -- --all` and `node storybook/checks/behavior.mjs` pass, `npm run verify` passes on the merged tree, and no `storybook/coverage/s1-*.json` is left.

**Parallel groups:** G8: T4.1 · G9: T4.2 · Serial (lead): T4.3, T4.4
**Claims (serial lane):** `package.json`, `.github/workflows/verify.yml`, `nimbus.project.json`

#### Task 4.1: Side by side and behaviour checks (G8)
**Files:** Create `storybook/lib/side-by-side.tsx`, `storybook/checks/behavior.mjs`. Modify `storybook/preview.tsx`.
**Interfaces:** Produces `SideBySide(p: { storyId: string; args: Args; globals: StoryGlobals }): ReactElement`.
- [ ] As proven: three same-origin frames, one per theme; changed args go to each frame's `__STORYBOOK_ADDONS_CHANNEL__` as `updateStoryArgs`. Frames load in turn, each starting when the last is ready. The first is labelled "Primary", and its Actions, Accessibility and Composition events are forwarded to the manager. A failed frame shows its error and a Reload button.
- [ ] `behavior.mjs` fails by name on any of: a value left in storage or on `window` after changing story; Toggle's control not following a click; a control not reaching all three frames; Actions not following the first frame; a second server not choosing another port.
- [ ] Token parity, same script: for each theme, density, text size and background, the `<html>` data attributes and every custom property named in `webview/styles.css` equal those of the built app (`out/index.html`, opened headless with an `agentDeck` whose `initialSettings` is the same `AppSettings`).

#### Task 4.2: Three screens (G9)
**Files:** Create `storybook/stories/screens/settings-appearance.stories.tsx`, `storybook/stories/screens/review.stories.tsx`, `storybook/fixtures/review.ts`. Modify `storybook/stories/screens/main-window.stories.tsx`. Delete `storybook/coverage/s1-screens.json`.
**Interfaces:** Consumes `screenStory(id: ScreenStateId, spec: ScreenSpec): StoryObj<typeof App>`.
- [ ] `main-window/populated`, `no-agents`, `server-trouble`, `split-panes`; `settings-appearance/populated`; `review/populated`, `nothing-to-review`, `loading`. Each opens through real clicks and waits on its own selector.

#### Task 4.3: CI
**Files:** Modify `.github/workflows/verify.yml`, `package.json` (`storybook:check`), `nimbus.project.json`.
- [ ] New job `storybook` beside `verify`: full-history checkout, both installs, `npm run build`, `npm run storybook:build`, Playwright at e2e.yml's pin (1.63.0, `--no-save --ignore-scripts`) with its headless shell, `behavior.mjs`, then the render check in three themes. Tag refs use `--all`; pull requests use `--base origin/<base>`; pushes use `--base` with the previous commit.
- [ ] Watch the job fail once on a branch with a planted broken story, then pass.

#### Task 4.4: Close S1
**Files:** none; evidence only.
- [ ] With `npm run storybook` running, open its URL in a web tab of a hidden app started by `launchElectron`, see Storybook's sidebar in the guest page, and capture it.
- [ ] Capture the three screens and the primitives in all themes for the owner.
- [ ] Record the render check's CI time. Over 10 minutes for `--all`: report it before S2 starts.

## S2 outline: every component
Eight lanes, one Codex session and worktree each. A lane owns the stories for its components, `storybook/fixtures/<lane>.ts` and `storybook/coverage/<lane>.json`. Story files are named by component, so lanes can't collide. Shared files are the lead's. Each exported component is in exactly one row, checked by script against the spike's `inv.json`: 162 here, 28 primitives, `App`, T3.7's four and the exempt `SettingsProvider` make the 196 that aren't icons.

| Lane | Count | Components |
|---|---|---|
| agents | 27 | AgentScopeBanner, AgentSetupDialog, AgentSetupGroup, AwayBanner, AwayMenu, IconPickerModal, MissingFolder, MissingHomeState, StartRefusedState, NewSessionFolders, NewSessionLaunchRow, NewSessionModal, NewSessionPreview, NewSessionProjectChip, NewSessionRoleBrief, SpaceRow, AgentGroupHeader, ProjectPicker, SessionBar, AgentRow, AgentRowPreview, LiveSessionPill, Sidebar, TermSearchBar, TerminalPane, TimedMessageDialog, ViewMenu |
| links | 18 | AddMachineDialog, GuestAccess, GuestPairingDialog, MachineCapabilities, LinkPage, ConnectionTile, LinksPanel, NewLinkDialog, OwnMachinePermissions, RemoteChangesView, RemoteConflictBanner, RemoteDiffView, RemoteDocView, RemoteFilesView, RemoteHistoryView, RemotePane, RemoteSessionRow, ServerBanner |
| permissions | 25 | ApprovalCard, NativeImpactNotice, PermissionStoreNotice, PermissionsActivityWhy, PermissionsActivity, PermissionsAgentsList, PermissionsAssignmentExceptions, PermissionsAssignments, PermissionsCheckRequest, PermissionsDrawer, PermissionsGrants, PermissionsProfileEditor, PermissionsRequestBody, PermissionsRoleDrawer, PermissionsRoleList, PermissionsRoles, PermissionsUpgradeDialog, SessionPermissionActivity, SessionPermissionExceptions, SessionPermissionAddChange, SessionActiveGrants, SessionPermissionsDetails, SessionPermissionsNative, TrustPrompt, WorkspacePermissions |
| messages | 19 | AttachmentViewModal, LibraryTree, LibraryPreview, LibraryRoleAccess, LibrarySettings, McpInstallRow, McpProjectEntries, McpSection, McpSetupBanner, MessageCompose, MessageThread, MessagesPane, NeedsYouDigest, NeedsYouMenu, NeedsYouPane, NeedsYouPanel, RequestPopup, RequestTab, RequestTemplate |
| review | 25 | BranchChip, BranchSwitcherList, ChangePeek, ChangesView, CommitPickerMenu, CommitView, CommitDiffView, CompareDialog, DiffViewer, GitHistoryView, ImageDiff, ImageStage, ImageViewer, NoteThread, NoteComposer, DetachedNotes, RefFilterDropdown, RepoHead, RepoPickerMenu, ReviewFileNav, ReviewFindBar, ReviewNavigator, ReviewRepoChip, ReviewSourceControl, ReviewView |
| editor | 15 | BreadcrumbBar, CodeViewer, ConflictDialog, DirtyCloseDialog, DocTabs, DocView, EditorGroupPane, EditorGroups, HtmlViewer, MarkdownToc, MdFindBar, MermaidZoomOverlay, PathCandidatePicker, WebPromptModal, WebView |
| plans | 15 | AnimatedBg, ArchitectureView, TicketHeader, LinkedSessions, BoardView, FlowEditor, PlanActionBar, PlanCodeBlock, CommentComposer, PlanCommentsPanel, PlanFlowBlock, PlanView, BoardProposalBanner, ArchProposalBanner, ShaderBg |
| shell | 18 | CenterPane, CommandPalette, CenterEmptyState, FilesView, FolderBar, FolderSection, ReleaseNotesMarkdown, ReleaseNotesPage, RightPane, SearchPane, SearchScopeChip, SettingsPage, CustomShaderEditor, ShortcutsTab, StatusBar, TopBar, UpdateCard, WhatsNewDialog |

A new base handler that two lanes need goes through the lead, as its own commit. Lane check: empty `notYet`, plus `render.mjs --only <its files>` in three themes. If components land on main meanwhile, they come with stories, because the gate already demands it.

## S3 outline: every screen
Five lanes. Each owns its screen files, `storybook/fixtures/screens-<lane>.ts` and `storybook/coverage/screens-<lane>.json`. These ids are the contents of `screen-states.mjs`.

| Lane | Screens and states |
|---|---|
| S1 (done) | main-window: populated, no-agents, server-trouble, split-panes · settings-appearance: populated · review: populated, nothing-to-review, loading |
| side | sidebar-agents: populated, empty, filtered-to-nothing, grouped, helper-sessions · sidebar-spaces: populated, empty, filtered-to-nothing · sidebar-links: populated, empty, filtered-to-nothing · new-session: populated, folder-missing, launch-refused · command-palette: populated, no-results · first-run: populated |
| work | right-files, right-changes, right-messages, right-needs-you: populated, empty, loading, error each · document-file, document-markdown, document-diff, document-image, document-pdf, document-web: populated, loading, missing, too-large each (document-web/too-large exempt: a web page has no size limit) |
| project | commit: populated, loading · history: populated, nothing-to-review, loading · board: populated, empty, drawer-open · canvas: populated, empty, proposal-waiting |
| settings | settings-general, settings-links: populated, offline each · settings-shortcuts, settings-skills: populated each · settings-mcp-settings: populated · settings-mcp-roles, settings-mcp-agents: populated, empty, drawer-open, conflict each · settings-mcp-grants, settings-mcp-activity: populated, empty each · settings-library: populated, empty, preview-open · settings-about: populated, update-available, release-notes |
| people | machine-page, person-page: populated, offline, pairing each · request-popup, request-tab: populated, answered-elsewhere, withdrawn each · dialog-confirm, dialog-whats-new: populated each · dialog-schedule, dialog-compare: populated, error each · floating-stack: populated, several-at-once |

The S3 detail pass checks each state against the screen's code before work starts; one that can't occur is moved to `exempt` with its reason.

Then, serial, by the lead: every `notYet` is empty; `render.mjs --all` also fails when a private component in the catalogue appears in no story, using T3.6's marks (this closes DN-4); and the composition of each screen is spot-checked against its source imports.

## Surfaces
A developer tool; the app's own screens don't change. `no reference` rows need the owner's acceptance before the build.

| Surface | Reference |
|---|---|
| Settings › Appearance in the app, after T3.4's move | none in the repository; T3.4 captures the current screen first and compares with that |
| Composition panel | no reference: spec §8 and §9 define it |
| Side by side | no reference: spec §2.4 defines it |
| Docs page with "Used by" | no reference: spec §2.2 defines it |
| Foundations pages | no reference: drawn from live tokens |

## Verification
- Per task: the named test, then `npm run verify:quick`.
- Per slice: its check, on the merged tree, by the lead.
- S1 exit: `npm run verify`, `storybook:check -- --all`, `behavior.mjs`, then `npm run e2e:remote -- --full` on the merge SHA, because T3.4 touches Settings.

## Deviation rule
If a task's assumption turns out wrong, that task **stops**, and fixing the misaligned piece becomes the work. No shim, second copy, special case, widened type, fallback, loosened check or exemption to get past it. Report the fix that keeps the locked decision first.

## Decisions Needed
- [high] A new component that can't be shown alone can't be added once the list may only shrink. Default taken: the rule as the spec states it; the owner approves each such case.
- [normal] Window size applies to every story, not only screens. Default taken: yes, at 1440×900.
- [normal] Five surfaces have no design reference. Default taken: build from the spec and show the owner at S1's end.
