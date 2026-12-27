# UI: Conduit

How Conduit looks. No flows or screen orders: those are in [UX.md](UX.md). Values are taken from
the code; anything not in the code yet is marked `[proposed]`.

| What | Where |
|---|---|
| The approved look, in pictures | [design/reference/liquid-night](../design/reference/liquid-night) |
| How themes are built, and how to add one | [ADR 0010](adr/0010-theme-system.md) |
| Theme facts: name, fonts, Colour choices | `packages/workspace/themes/registry.ts` |
| Colour, shadow and wash | `packages/client/themes/liquid-night/theme.css` |
| Shape and type | `packages/client/themes/liquid/shape.css` |
| Focus, states, layers, density, most components | `packages/client/styles.css` |

## 1. Character

A calm, dark working surface where the agent terminals are the content and the chrome steps back.
State speaks through small, precise marks and a few words. It must never feel noisy, never be a
dashboard of competing colours, and never hide what needs you. Reference points: VS Code for
structure, iOS and Apple for calm and clarity, Notion for readable text `[owner, 2026-11-14]`.

## 2. Tokens

**Rule:** a theme owns colour, shape and material; density owns spacing and size
`[evidence: packages/client/appearance/theme-tokens.test.ts]`. Component CSS reads tokens and never
names a theme `[evidence: test/repository/theme-names.test.ts]`.

**Theme:** there is one, **Liquid Night**: dark panels over a slowly moving coloured ground. It is
dark only, and Conduit doesn't follow the OS light/dark setting. Its one option is **Colour**, which
changes the accent, the selection wash, the code cursor and selection, and the light in the ground:

| Colour | Accent, also text `--accent` | Solid fill `--accent-fill` |
|---|---|---|
| Magenta (default) | #ff7dac | #ff4f90 |
| Violet | #b6a0ff | #9a7bff |
| Ember | #ffa271 | #ff8446 |
| Lagoon | #7be3d3 | #4fd8c5 |

The theme also sets the fonts, the code surface and the file icons, unless the user picked their own.

| Colour role | Value | Token |
|---|---|---|
| window ground | #060409, under a drawn scene; soft gradients where no scene is drawn | `--bg`, `--ground` |
| panel | #08080c | `--panel` |
| raised: menus, dialogs | #101117 | `--raise` |
| text / muted / faint | #ffffff / #b3b9cc / #8f96ae | `--text` / `--text-dim` / `--text-faint` |
| line | white at .158 / .22 | `--border` / `--border-2` |
| selected | the Colour's hue at .17, no outline | `--accent-soft` |
| text on an accent fill | #0b0a10 | `--on-accent` |
| success | #5fd0a0 | `--green` / `--success` |
| attention ("needs you") | #f2b24c | `--amber` |
| danger | #ff8a66 | `--red` / `--danger` |
| info | #a9b8ff | `--blue` |
| code and terminal surface | #060608 | `--code-base` |
| behind a dialog | rgba(4,2,8,.48) | `--scrim` |
| focus | layered ring in the accent | `--focus-ring`; `Highlight` under forced colours |

Other token families: interaction states `--state-*` (hover is a neutral wash; accent means
selected or on `[evidence: docs/specs/archive/2026-08-01-interaction-state-vocabulary.md]`), diff
and change, syntax `--syn-*`, agent marks `--mark-*`.

| Type role | Family | Weight | Size |
|---|---|---|---|
| UI text | Inter; the user can pick another in Settings | 400 | 13 Comfortable, 11.5 Compact, × font scale 0.9 / 1 / 1.12 / 1.25 |
| Label: buttons, section headings, segments, badges | IBM Plex Mono, uppercase, tracking -0.025em (`--label-*`) | 500 | 11 to 12 × font scale |
| Large title | Inter, tracking -0.03em (`--title-*`) | 300 | — |
| Dialog title | Inter (`--dialog-title-*`) | 400 | 18 |
| Code and terminal | IBM Plex Mono; the user can pick another | 400 | 13 each by default, with their own zoom from 8 to 32 |

There is no named type scale; most sizes are literals × font scale. `[proposed]` five steps:
10.5 · 11.5 · 13 · 15 · 18.

**Spacing and density:** Comfortable and Compact set the `--density-*` tokens. On a phone or a small
touch screen, controls are 44 high in both.

| | Comfortable | Compact |
|---|---|---|
| band (panel headers, tab row) | 38 | 31 |
| app bar | 1.5 × the band | 1.5 × the band |
| agent and Space row | 32 | 26 |
| button height | 32 | 28 |
| button padding | 6×14 | 4×11 |
| field height | 38 | 30 |

The window padding is 12 and the gap between panels 11, both set by the theme's shape. The left panel starts at 264
wide and the right one at 385. `[proposed]` a spacing scale of 4 · 8 · 12 · 16 · 24 · 32 for new components.

**Radius:** window 14 · panel 15 · floating (dialogs, toolbars over content) 13 · menu 10 · card and
control 7 · badge 5 · Space tile and switch knob 4 · round 999.

**Elevation:** `--elev-1` panels, `--elev-2` terminal, `--elev-3` menus and popovers. Layers
(`--layer-*`): page 50, modal 60, toast 80, popover 200.

**Motion:** short transitions, mostly 0.12 s ease. One level, `full`,
`reduced` or `off`, comes from the Animations and Reduce motion settings and the OS preference
(`data-motion`, packages/client/motion/allowed.ts). CSS times are written
`calc(0.12s * var(--motion))`.

Panels, menus and dialogs that open or change into each other are moved by `packages/client/motion/`,
which belongs to the app and not to the theme. A menu pours out of the control you press and drains
back into it; notices, list rows, groups and chips move the same way. At rest, CSS alone draws every
surface. The ground and these shapes move only at `full`; the shapes also need a GPU and more room
than a phone (`motionAllowed`).

## 3. Components

Renderer components live under `packages/client/` by feature. Shared components are in `packages/client/components/`.

| Component | Role | Anatomy · variants | States | Do / don't |
|---|---|---|---|---|
| Button `.btn` | An action | Label; primary, ghost, small, pill, danger, warn | rest, hover (neutral wash), focus ring, pressed, disabled | One primary per surface. Don't colour a button to show state |
| Choice row `ChoiceRow` | Choose between options that need a sentence | Title + description | as button | Use it instead of `.btn` for rich content |
| Icon button `.iconbtn` | A compact action in a band | 16-grid icon + tooltip | as button; `aria-pressed` for toggles | Always has a tooltip and an accessible name |
| Segmented control `Segmented` | Choose one of a few, or switch the panel shown | Words, icons, swatches or counts; radio or tabs; regular or small | selected is a soft accent fill that slides | The only one: don't build another |
| Select `.selectfield`, popover, context menu `.ctxmenu` | Choose from a list; actions on a thing | Items, checks on the right, separators, submenus. Open, it is one shape with its control | active, checked, disabled | Every context-menu action also has a visible path (UX rule) |
| Table `DataTable` | The Dashboard's rows: agents, machines, people, roles, activity | Sortable headings, groups, a choice of columns (`packages/client/dashboard/table/`) | sorted, grouped, filtered, empty | A phone gets a list instead |
| Modal `.modal` + confirm | One focused task | Title, body, actions | — | Confirm only what can't be undone |
| Toast `.toast` | A brief result | Message + one action (Undo, Renew) | info, error | Silence means success; no "Saved!" toasts |
| Settings page | Configure Conduit | Back, machine picker, left navigation, section content | Section selected | MCP uses tabs and side panels for role and agent details |
| Tabs `.tab` | Switch documents | Icon, name, close | active, dirty, overflow | The terminal tab is always first |
| Agent mark `LiveMark` | One agent and its state | The agent's own icon; its pose shows the state | Working, Needs you, Idle, Done, Offline, Ended | The state is also in words for screen readers and tooltips, never colour alone |
| Chip (branch, timer, scope) | A small status you can act on | Icon + short text | rest, hover | — |
| Empty state `EmptyState` | Say why it's empty and the next step | Line + one action | inline, pane, panel | One action, not a menu |
| Banner (server, agent scope, MCP setup) | Trouble or a suggestion in place | Message + fix buttons | — | Says the fix, with a button |
| Request card | One request in the bell's list | Type icon (Approve check, Answer bubble "?", Review page), Conduit chip when Conduit wrote it, session + agent, one-line ask, why now (countdown, urgent, machine, size) | rest, selected, waiting | Two lines; no kind tags; never answered in place `[evidence: packages/client/attention/needs-you-pane.tsx; packages/client/requests/request-type-icon.tsx]` |
| Request pop-up / tab | Answer one request | Header · Context · Answer (options, own words, Send) · Footer (this request · the queue) | open, sending, ended (withdrawn, answered elsewhere) | Permission options start unselected; Send is plain "Send" |
| Session pill | A blocked agent's state in its terminal header | "Waiting on you", with a countdown while waiting and a count for multiple requests | — | One per session; links to its request |

## 4. Icons and imagery

- **Chrome icons:** the custom set in `packages/client/icons.tsx`: 16-grid, currentColor, a 1.4 stroke with
  round ends. Lucide covers some glyphs and the session icon picker.
- **Agent marks:** `packages/client/agent-marks/`, coloured by `--mark-*`. File-type icons: none, minimal or
  coloured (default).
- **Background:** the ground is one drawn scene behind the panels, `packages/client/themes/liquid-night/scene.ts`.
- The three request-type icons have distinct silhouettes `[evidence: packages/client/requests/request-type-icon.tsx]`.

## 5. Accessibility floor

- Text contrast 4.5:1, 3:1 for large text and controls. `packages/client/appearance/theme-tokens.test.ts`
  checks the main text, control and code tokens in all four Colours; add new ones there.
- **Focus:** one visible `--focus-ring` on every interactive role; an inset ring on clipped surfaces.
- **Forced colours:** supported in `packages/client/styles.css`. `prefers-contrast`: not handled today.
- **Targets:** at least 24×24, and 44 on a phone or small touch screen; frequent pointer targets (agent
  rows, request cards, Send) bigger, because the pointer is a main interface `[owner, 2026-11-14]`.
- Colour is never the only signal.
- **Known gaps** `[evidence: source read 2026-12-26]`:
  - The command palette has no dialog or listbox roles.
  - The Settings nav doesn't expose which section is selected (no tabs, `aria-current` or `aria-pressed`).
  - There's no skip link.

## 6. Do's and don'ts

- **Do** keep the accent for selection, "on" and the one primary action. Hover is a neutral wash.
- **Do** keep code and terminal surfaces dark.
- **Do** use attention (amber) for what needs you or warns, never as decoration.
- **Don't** add a colour without a role, or one that fails in any of the four Colours.
- **Don't** name a theme in component CSS.
- **Don't** put spacing in a theme block, or colour in a density block.
- **Don't** add `!important`, specificity escalation or magic offsets (CLAUDE.md).
- **Don't** let decoration (background, glow) sit behind text that must be read.

## 7. Decisions

| Date | Decision | By | Why |
|---|---|---|---|
| 2026-07-31 | A theme owns colour, shape and material; density owns size | owner | The revamp handoff `[evidence: docs/design-handoff/revamp/]`. Its three themes are gone |
| 2026-08-01 | Hover is neutral; accent means state | owner | `[evidence: docs/specs/archive/2026-08-01-interaction-state-vocabulary.md]` |
| 2026-11-14 | Request card, pop-up/tab template and session pill from CON-10 iter-7 | owner | Approved design |
| 2026-11-14 | Don't follow the OS light/dark setting, for now | owner | Not wanted now |
| 2026-12-24 | Liquid Night is the one theme; a theme is a registry entry and a stylesheet | owner | [ADR 0010](adr/0010-theme-system.md) |
| 2026-12-25 | Motion belongs to the app, not to a theme | owner | [ADR 0010](adr/0010-theme-system.md), decision 6 |
| `[proposed]` | A named type scale and a spacing scale for new components | — | Today's literal sizes drift |
