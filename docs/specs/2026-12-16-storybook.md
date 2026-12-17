---
status: active
date: 2026-12-16
---

# Feature Spec: Storybook for every component and screen

**Tier:** FULL   **Feature type:** UI (developer tool; the shipped app doesn't change)

**One-line request:** "We need Storybook set up for our UI pieces and components. Every component, I
want to see it there so that I can view them and control them … we have different themes … I want to
see each individual component but also each screen and the composition of the components in each screen."

## 1. Problem frame

- **Job:** see and adjust any part of Conduit's interface without getting the app into the right state first.
- **Actors:** the owner, reviewing looks; agents, building and checking UI.
- **Success outcomes:**
  - Every exported component and every screen in §2.3 has a story, and a check keeps it that way.
  - Any story can be seen in any theme, density, text size and background from one toolbar.
  - Each screen can be seen whole, in its main states, and traced down to the components in it.
- **Non-goals:** redesigning components; replacing real-app e2e or the sign-off against design
  references; publishing Storybook online; shipping it in the app.

## 2. Behavior & states

### 2.1 What's in the sidebar

| Section | Holds | Count today |
|---|---|---|
| Foundations | Colours, type, spacing, radius, elevation, motion, every icon in one gallery, button styles | 49 icons |
| Primitives | Toggle, choice row, popover, menu, dialog and so on | 28 |
| Components | Composites, grouped by area: Agents, Spaces, Links, Permissions, Review, Editor, Requests, Sessions | 115 |
| Surfaces | Large panes and viewers: terminal, diff, board, canvas, PDF | 52 |
| Screens | The places in §2.3, whole, inside the app frame | 18 places |

- Every exported component (245 today, including the settings provider) has its own story. Each of
  the 178 file-private ones is named on its parent's page and visible in at least one of its stories.
  Reusable private ones, such as the Settings slider, segmented control and colour field, are exported
  so they get their own.
- There is no Button component today, only `.btn` classes. Foundations shows every button style and
  state as it really is. Extracting a component is separate work.

### 2.2 Each component

1. One story per meaningful state, from the state list in `docs/UI.md` §3 where it has an entry, plus
   long text and empty content where they can occur.
2. Controls for its props, generated from the types, with fixed choices as pickers and callbacks
   logged in the Actions panel. Using the component updates its controls, so a toggle really toggles.
3. A generated docs page, with a list of the components and screens that import it.

### 2.3 Each screen

| Screen | States beyond populated |
|---|---|
| Main window (top bar, sidebar, centre, right pane, status bar) | No agents; server trouble banner; split panes |
| Sidebar: Agents, Spaces, Links | Empty; filtered to nothing; grouped; helper sessions |
| Right pane: Files, Changes, Messages, Needs you | Empty, loading and error for each |
| Centre documents: file, markdown, diff, image, PDF, web | Loading; missing; too large |
| Review, commit and history | Nothing to review; loading |
| Board | Empty; drawer open |
| Canvas | Empty; proposal waiting |
| Request: pop-up and tab | Answered elsewhere; withdrawn |
| Settings › General, Appearance, Shortcuts, Skills, Links | Offline server where it applies |
| Settings › MCP: Settings, Roles, Agents, Grants, Activity | Empty; drawer open; conflict |
| Settings › Library | Empty; preview open |
| Settings › About | Update available; release notes |
| Machine page and person page | Offline; pairing |
| New session | Folder missing; launch refused |
| Command palette | No results |
| Other dialogs: confirm, schedule, compare, what's new | Error where it can occur |
| Floating stack: approval, toasts, update | Several at once |
| First run | — |

1. Each is shown in the real app frame at a chosen window size, with the app's components and styles.
2. A screen story opens already in its state and is marked ready only once its content has settled.
3. A **Composition** panel lists the components on that screen, including those in overlays. Each has
   a button that outlines it and a link to its own stories.
4. Screens that need the Electron shell or a live process use recorded content: terminals replay a
   captured output, web tabs show a labelled placeholder.
5. The tray is native and isn't shown.

### 2.4 Toolbar

| Control | Choices | Default |
|---|---|---|
| Theme | Aero Dark, Aero, Neon, **All three side by side** | Aero Dark |
| Density | Comfortable, Compact | Comfortable |
| Text size | 0.9, 1, 1.12, 1.25 | 1 |
| Background | The app's six | The app's default (Aurora) |
| Reduce motion | On, off | Off |
| Window size (screens) | 1440×900, 1100×720, the app's minimum | 1440×900 |

Choices go through the app's own settings, so a theme brings its fonts, icons and code surface as it
does in the app. They stay put when moving between stories and are part of the link, so a view can be shared.
Side by side renders three isolated frames, because the app applies a theme to a whole page. Controls
drive all three. Actions, Accessibility and Composition follow the first frame, labelled "Primary".

### 2.5 Running it

- `npm run storybook` starts it locally; `npm run storybook:build` makes a static copy outside `out/`.
  Both prepare the editor, TypeScript and PDF workers first.
- A Conduit web tab can show it, so the owner can browse it inside the app.

### 2.6 Current behavior

Measured in a throwaway trial on the v0.80.3 tree, 2026-12-16.

| Claim | How it was measured | Status |
|---|---|---|
| Storybook 11.0.7 renders primitives, composites, a Monaco diff and the whole app without changing app code | Built and opened headless; no page errors or 404s in Aero and Neon | Measured |
| A build takes about 6.5 s and 49 MB; the dev server is ready in 1.7 s | Timed | Measured |
| Prop controls are mostly empty under TypeScript 7 and complete with TypeScript 6 | Both tried | Measured |
| No high or critical advisories are added | Audit of a copied lockfile | Measured |
| Duplication stays at 3.4% with 5 story files | `fallow` on a copy | Measured; hundreds of stories not measured |
| PDF, Mermaid and the markdown editor render | Not tried | ASSUMED (DN-1) |
| Stories can leak state through the shared fake host and other module-level state, such as toasts | Code read: `webview/bridge.ts:163` onward | ASSUMED (DN-1) |
| The fake host silently drops messages it doesn't know and has no Library data | Code read: `webview/bridge.ts` | ASSUMED (DN-1) |

## 3. Data / interface contract

- **Fake host.** The app already runs without Electron against a fake host. Each story must be able to
  give its own starting data and replies. It is installed before the app's code loads, and each story
  starts in a fresh page with cleared storage, because the app keeps state in many modules. Docs
  pages show each story in its own frame for the same reason. An unhandled message is
  reported in the story, never silently ignored.
- **Fixtures** are typed against the real host messages, so a changed message fails type-checking.
- **Invariants:**
  1. Stories render the product's components and styles. No copies, no Storybook-only styling of them.
  2. No Storybook code or dependency reaches the packaged app.
  3. The main type checker stays TypeScript 7. The older version Storybook needs is isolated to it.
  4. Fixtures contain no real names, paths, addresses or tokens. The existing mock data has personal
     paths, which are replaced before reuse.
  5. There is exactly one copy of React, the app's.
  6. Every lockfile added is covered by the audit, and stories don't count as a use when checking for
     dead code.
  7. The audited DOMPurify copy is the one used here too.
  8. Stories need no network.

| Data / state | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| Host messages | The fake host, per story | Components through the bridge | Yes |
| Real host messages | Electron main and server | The app | No: unchanged; types shared with the fixtures catch drift |
| Theme and display settings | The toolbar | The app's settings provider | Yes |
| Component list | Source exports | Coverage check | Yes |
| "Used by" list | Source imports | Docs pages | Yes |
| Composition list | The rendered screen | Composition panel | Yes |

## 4. Edge cases & failure modes

| Condition | Expected behavior / recovery |
|---|---|
| New exported component without a story | The check fails and names the component and file |
| Component that can't be shown alone | Listed as an exemption with a reason; the list may only shrink |
| A story throws or logs an error | The story shows it, and the smoke check fails |
| Switching stories quickly | Workers, editors and WebGL contexts from the last story are released |
| Side by side with a heavy screen | Frames load in turn, so the page stays responsive |
| Dates, random ids and animation | Fixed clock and seeds, so a view looks the same each time |
| Window-positioned screens | Always shown inside the app frame, never alone |
| Two checkouts running it at once | The second picks a free port and prints it |

## 5. Defaults vs. settings

| Decision | Default | Configurable? | Rationale |
|---|---|---|---|
| Exported components only | Yes | No | Private parts show inside their parents |
| Where stories live | Their own folder, mirroring `webview/` | No | Keeps Storybook's packages and older compiler away from the app |
| Coverage check | In the normal gate | No | Otherwise it goes stale |
| Render check in every theme | In CI, on changed stories; all before a release | No | Keeps normal CI short |

## 6. Scope slicing

- **MVP (S1):** setup, toolbar, per-story host, Foundations, all primitives, coverage check with the
  remaining components and screens listed as "not yet", a Composition trial, and three screens: the
  main window, Settings › Appearance, Review.
- **v1 (S2):** every component, then (S3) every screen with its states and the Composition panel. The
  "not yet" list is empty; only reasoned exemptions remain.
- **Vision:** accessibility as a failing check; picture comparison between versions; design references shown beside each screen.
- **Out of scope:** hosting it online; a Button component; new themes.

## 7. Acceptance criteria

**EARS**

- Every exported component and every screen and state in §2.3 shall have a story or a reasoned exemption.
- For each toolbar choice, the page's theme attributes and computed design tokens shall equal those of
  the app with the same setting.
- When a story opens, it shall not show state left by another story.
- If a story throws, logs an error, requests the network or sends a message the fake host doesn't
  know, then the render check shall fail and name it.
- The app's bundle and package shall contain no story or Storybook module.
- The main gate shall still run TypeScript 7.

**Gherkin**

```gherkin
Feature: Browse the interface
  Scenario: Adjust a component
    Given the Toggle story is open
    When I turn "value" on in Controls and choose Neon
    Then the toggle is on and looks as it does in the app in Neon

  Scenario: From a screen to a component
    Given the Settings › Appearance screen is open
    When I choose "Slider" in Composition
    Then each slider on the screen is outlined
    And I can open the Slider stories from there

  Scenario: A component is added without a story
    Given a new exported component
    When the gate runs
    Then it fails and names that component
```

## 8. State catalog (UI)

| Component | State | What the user sees | Action / CTA |
|---|---|---|---|
| Story | Loading | Storybook's own loading frame | — |
| | Error | The message and component name | Reload story |
| Controls | No props | "This component has no controls" | — |
| Composition | Screen loading / none found | Placeholder / "No components found" | — |
| | Item has no story | Name, marked "No story yet" | — |
| Side by side | One frame failed | The others stay; that frame shows its error | Reload frame |

## 9. Interaction inventory (UI)

| Component | Actions | Pointer | Keyboard | Touch | Context menu | ARIA |
|---|---|---|---|---|---|---|
| Toolbar choices | Pick a value | Click | Storybook's toolbar keys | Tap | — | Storybook's own menus, each labelled |
| Composition list | Outline, open stories | Click | Tab, Enter, Space | Tap | — | `list`; a toggle `button` and a `link` per row |
| Story canvas | Use the real component | As in the app | As in the app | As in the app | As in the app | The component's own |

## 10. Accessibility & i18n (UI)

- The accessibility panel runs on every story and reports only in v1, so known gaps are visible
  without blocking the gate.
- Components keep their own focus, names and keyboard behavior; stories never override them.
- The outline in Composition is paired with the component's name, not colour alone.
- Copy stays in the components. Stories include a long-text case to show expansion. The existing
  text-fit check runs on stories. The app has one language and no right-to-left layout; neither is added.

## 11. Design tokens (UI)

- Foundations reads values from the live stylesheet, so it can't drift from the app.
- Storybook's own frame uses a neutral theme, so it isn't mistaken for Conduit's interface.

## 12. Assumptions

- The owner views it on their own machines; no hosted copy is needed.
- Terminal and web content may be recorded, since the aim is the interface around it.

## 13. Decisions Needed

- [normal] DN-1: PDF, Mermaid, the markdown editor, state leaking and the Composition panel weren't
  tried. Default taken: S1 proves each before S2 is split into parallel work. If Composition can't read
  the rendered screen reliably, its list comes from source imports, without outlines.
- [high] DN-4: 178 file-private components have no controls of their own. Default taken: shown through
  their parents, with the reusable ones exported.
- [normal] DN-2: controls need TypeScript 6. Default taken: install Storybook in its own folder with
  its own lockfile and compiler settings, sharing the app's React. S1 proves this first. If that can't work, use the alias the trial
  proved, and fix the one script that relies on the compiler's path.
- [normal] DN-3: adding Storybook changes protected files (CI, package scripts). Default taken:
  covered by the owner's "Build everything", shown plainly in the change, and no existing check is loosened.
