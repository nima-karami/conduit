# Water loading and the app start

Tier: FULL. Spec: `docs/specs/2026-12-26-ui-polish-and-search.md` §4, §11 "Loading". The owner approved both
drawings on 2026-12-26: "approved still water", and for the app start "Go with 2" (1.7 s) and "approved".
The rest of that spec is not approved and is not part of this plan.

## Locked decisions

1. **One loading component**, `packages/client/loading/`. Every place that waits uses it, or `IconWorking` for a control.
   The looks it replaces are deleted in the same commit as their last user.
2. **A skeleton knows only the kind, the box and a usual row height.** It never gets content, counts or lengths.
3. **Timing:** nothing for 150 ms; the look fades in; a look that wasn't seen leaves no trace; Still water takes 1.12 s.
4. **It never blocks.** A press, key, wheel or touch in content that is still arriving ends the arrival at once, and
   does what it would have done.
5. **Nothing is left at rest:** no filter, mask, clip, canvas or `will-change` on settled content.
6. **Who gets what:** `motionAllowed()` decides. Without it: a still, blurred skeleton and a 200 ms fade. With motion
   off: the same without the fade. `<webview>` and `<iframe>` content always gets the fade.
7. **First load:** the drawing code (`water.ts`, `entrance.ts`, `logo.ts` in the app) comes on demand and is asked for once the
   page is idle. `start.js` counts as first load in `test/repository/browser-first-load.test.ts`. The limit stays 400 kB.
8. **The entrance works on the live page.** The drawing painted its panels from a picture of the app; here a canvas behind
   the page paints the shapes, and the page's own elements are uncovered on them. At its end nothing changes place or colour.
9. **It never delays a person.** The start screen and all canvases take no pointer events; focus and keys go to the app
   from its first render. If the entrance's code isn't there when the app is, or the graphics card is still busy with
   the first picture 300 ms later (`motion/gpu-ready.ts`), the app fades in.
10. **Real start only:** a navigation of type `navigate`, the first in its tab (`sessionStorage`), and on Desktop only the
    first window. Everything else (reload, crash, another window) shows the same waiting logo and ends in the fade.
11. Durations are CSS or constants of their module, never settings. No new dependency.

## Slice 1: the two foundations (groups A and B, side by side)

### Group A: `packages/client/loading/`

| File | What |
|---|---|
| `loading/skeleton.ts` new | `type Kind = 'code'\|'review'\|'rows'\|'history'\|'changes'\|'folders'\|'text'\|'picture'\|'page'\|'settings'`; `skeleton(kind, width, height): Segment[]`, `Segment = readonly [x, y, width, height, strength?]` |
| `loading/water.ts` new, on demand | the CPU field, the melt, the map and the SVG filter, from the drawing's `Water` and `filterFor` |
| `loading/arrival.ts` new, on demand with water | one place: waiting, landing, at rest; no React |
| `loading/clock.ts` new | one `requestAnimationFrame` loop for all places; stops when none moves or the window is hidden |
| `loading/loading.tsx`, `.css` new | `Loading`, `Waiting`, `LogoWaiting`, `IconWorking` |
| `loading/logo.ts` new, on demand | `loadLogo(src): Promise<Logo>`, `drawLogo(canvas, logo, size, seconds, options)`; works in a worker. Group B uses it as it is |
| `loading/*.test.ts(x)` new | beside each |
| `tools/storybook/stories/primitives/loading.stories.tsx` rewritten | every kind; hold; shorter, longer and different contents; reduced |

```tsx
/** `ready` content is drawn over what waited for it. `label` is said to screen readers while it waits. */
// `room`: the height in px it holds while it waits, where the box takes its height from its content.
export function Loading(p: { ready: boolean; kind: Kind; label: string; room?: number; children: ReactNode }): JSX.Element;
/** Only the waiting half, where the content comes in another element. */
export function Waiting(p: { kind: Kind; label: string; room?: number }): JSX.Element;
/** The logo, for a page, a dialog or a terminal. */
export function LogoWaiting(p: { label: string; size?: number }): JSX.Element;
/** In the place of a control's icon while it works. Decorative: the control says so itself. */
export function IconWorking(p: { size?: number }): JSX.Element;
```

`motion/loading.*` stays until slice 2 has moved its last user. Group A touches no user of it.

### Group B: the app start

| File | What |
|---|---|
| `start/start-screen.ts` new | entry of `out/start.js` (Desktop) and `/start.js` (web): the logo and tagline that the HTML already holds begin to move after 150 ms; the logo is drawn in a worker, so evaluating the app doesn't stop it. Exposes nothing global but `document.documentElement.dataset.start` = `first` or `again` |
| `start/start-worker.ts` new | draws the logo into the transferred canvas |
| `start/entrance.ts` new, on demand | the choreography: order, times and easing of the spec's table, for the panels that are really there |
| `start/entrance-stage.ts` new, on demand | draws it with `motion/shapes.ts`, uncovers the page's elements, carries the logo |
| `start/start.tsx`, `start.css` new | `<Start ready>` in `App`: starts the entrance or the fade, then removes the start screen |
| `start/*.test.ts(x)` new | beside each |
| `motion/shapes.ts` | `Shape.wet?: number`, 0 when absent: the wine fill and lit rim of the drawing, in the free fourth number of `C` |
| `motion/surfaces.ts` | `standing(): readonly Surface[]`, the surfaces in the page now |
| `motion/stage.tsx` | the engine starts once the entrance is over |
| `app.tsx` | mounts `<Start>`; ready when the sessions are loaded, or 300 ms after the first render |
| `apps/web/index.html`, `tools/build/{esbuild,browser-client,build-network}.mjs`, `tools/development/web.mjs` | the logo, the tagline and `start.js`; no inline script, for the CSP |
| `apps/web/index.tsx` | the two texts for a Cloud that can't be reached go under the logo |
| `apps/desktop/main/main.ts` | further windows load with `?window=more` |
| `test/repository/browser-first-load.test.ts` | counts `start.js` |
| `test/e2e/scenarios/app-lifecycle/app-start.e2e.mjs` new | see Checks |
| `tools/storybook/stories/screens/shell/start.stories.tsx` new | waiting, reduced |

**Which panel comes from which.** The bar from the logo. Then the page's panels from left to right, each out of the one
before it, starting with the bar; a second editor group is a middle panel like the first. A tab comes with the panel it stands on.
The bottom bar is last. Panels that aren't there are left out and the rest moves up in time, so the longest is 1.7 s.
With no app bar (sign-in, first run) or on a phone it is the fade.

## Slice 2: every place (groups C and D, side by side, after slice 1 is reviewed)

The list of places is the spec's inventory; each group gets its part verbatim in its brief.

| Group | Owns | Replaces |
|---|---|---|
| C | `sessions/`, `files/`, `folder-browser/`, `editor/`, `html/`, `images/`, `pdf/`, `diagrams/`, `markdown/`, `plans/`, `search/`, `navigation/`, `terminal/`, `web/`, `app.tsx`, `styles.css` | `agents__bone`, `fb-skeleton`, `plan__skel`, `htmlview__skeleton`, `mermaid-loading`, `LoadingNotice`, "Reconnecting" before the first connection |
| D | `source-control/`, `review/`, `messages/`, `attention/`, `requests/`, `permissions/`, `agent-setup/`, `dashboard/`, `library/`, `settings/`, `new-session/`, `pages/`, `components/`, `on-demand-view.tsx` | `Bones`, `PageLoading`, `Spinner`, the dialog's ring, `EmptyState` and plain text as loaders |

Kept as they are: old content that says "Updating", the "Closing…" scrim, Stop in place of Reload, and progress in percent.
Error states, retries and time limits don't change. `styles.css` belongs to C; D sends it the blocks to delete.
CON-193 (log lines) and CON-192 (small fixes) are merged before this and touch `app.tsx`, `bridge.ts`, `on-demand*`, `motion/engine.ts`,
`messages/`, `folder-browser/`, `files/`, `requests/`, `images/`, `terminal/` and `themes/`. In those files only the loading lines
change: nothing is moved or reformatted. A new log line gives type, code and place, never an error's text.

Then `motion/loading.*`, `components/spinner.*` and `editor/loading-notice.tsx` are deleted.

## Slice 3: one test step on the merged tree

`npm run verify`, the scenarios below by name on GitHub, captures beside their references, a code review, the owner's look.

## Checks

| What | How |
|---|---|
| Skeletons are a function of kind and box only; they fill the box and stay in it at 200×120, 480×320 and 1400×900 | `loading/skeleton.test.ts` |
| Under 150 ms no look is drawn; unseen leaves no trace; a press ends the arrival and reaches the content; nothing is left at rest; reduced and off | `loading/loading.test.tsx`, clock faked |
| One clock for many places; none runs hidden or at rest | `loading/clock.test.ts` |
| The order and times of the entrance for: Editor, Dashboard, split editor, no right panel; no body passes its place by more than 1 px; steps ≤ 1/240 s | `start/entrance.test.ts` |
| Real start plays it, reload and a second window don't | `app-start.e2e.mjs` |
| Typing in the terminal and a click on a tab while the start plays arrive | `app-start.e2e.mjs`, real mouse and keyboard |
| One loading family is left: no `Spinner`, `Bones`, `*skel*`, `agents__bone`, `mermaid-loading` | `test/repository/one-loading-look.test.ts` new |
| Existing scenarios that wait for "Loading diff…" and `loading-dialog.e2e.mjs` | adapted to the label, not loosened |
| With 20 agents and restored terminals, the first click that works comes no later than on `origin/main` | measured on the built app, both versions, 5 starts each, hidden, same profile |
| Memory is back at its level once the loading looks are gone | heap and canvas count after 50 arrivals, against before |
| GitHub's machines have no graphics card, so there the fade is tested; the full motion runs in the local capture step | said in the report, not hidden |

## SURFACES

References are saved from the approved boards into `design/reference/liquid-night/` before slice 1 is reviewed.

| Scene | Reference |
|---|---|
| `loading-code`, `-review`, `-rows`, `-history`, `-changes`, `-folders`, `-text`, `-picture`, `-page`, `-settings` | the waiting cell of the board "Still water" |
| `loading-dialog` | the logo cell of the same board; a terminal that connects is captured too and compared with it |
| `start-waiting`, `start-panels`, `start-done` | "Conduit starts" at 1.5 s, at 0.9 s after loading ends, and at rest |
