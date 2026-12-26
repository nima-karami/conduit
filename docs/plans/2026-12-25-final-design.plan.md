# Match the final design, with its motion

Tier: FULL. Owner, 2026-12-25: "GO AHEAD and match everywhere in the app to match the final design",
answering a question that named the morphing effect and spaces shown by name only.

**The final design** is the prototype "Every flow, step by step" (`MP01`), at the owner's saved values.
Its resting states are the pictures in `design/reference/liquid-night/`. Its motion is the prototype's own
code: `glass.js` (shapes and springs), `app.js` (`layout`, `frame`, `paint`, `reveal`), `marks.js`, `steps.js`.
Where an older drawing (NT*) disagrees, the final design wins.

## Rules for every lane

1. **Match the picture.** Sizes, gaps, order, case, weight and icons come from the reference, measured,
   at 1440x900. Look at the picture and at your own capture, full size, before reporting.
2. **Nothing in the app goes missing.** The prototype draws the main path, not every control. A control it
   does not draw stays reachable and is made quieter: shown on hover or keyboard focus of its row or panel,
   or moved into the menu that already belongs to that place. It never disappears for touch or keyboard.
3. **At rest the panels are separate**, with the 11 px gap. They join only while something moves.
4. Selected is a soft fill with no outline. The keyboard focus ring stays, only for `:focus-visible`,
   and a script that moves focus after a mouse click must not cause it.
5. State must never be carried by motion or colour alone: the accessible name says it, and with reduced
   motion the still pose says it.
6. No helper lines, subtitles or state words that structure or an icon already says.
7. The phone layout (below 600 px) keeps its structure; it takes the shared look only.
8. If an assumption here is wrong, stop that task and report it. No shim, second copy, `!important`,
   special case or widened type.

## Part A: at rest

### L1 Agents pane (Editor, left) `editor-files.png`
- Spaces: name and count only. No tile, no "1 agent", no state circle, no indentation. The word "agents"
  stays in the accessible name. A space holding an agent that needs the person shows that on its count
  (amber), said in the accessible name.
- Heads "SPACES" and "AGENTS": label style; `+` on both, search on Agents. No "1 live". Other actions in
  the head's `...` appear on hover or focus of the pane.
- Agents: one tree in the design's order, no "Idle"/"Working" headings by default. If grouping by state is
  an existing choice it stays in the view menu and is off by default.
- Row: 32 px, agent's own icon, name, person's picture when it belongs to someone else, machine icon, age
  in the mono face. No state circle.
- Owns: `sessions/**` except `agent-control*`, `session-bar*`; the `.space*`, `.session*`, `.sidebar*`,
  `.proj*` blocks of `styles.css`.

### L2 App bar, right side, bottom bar `editor-files`, `editor-changes`, `editor-messages`, `editor-rail-closed`, `editor-file-tab`, `menu-branch`
- View switch: the design's two icons (grid of four; panel with a left column), 72 x 32 in a rounded frame.
- Right rail: no line beside the panel, ever. Rail icons 30 px, 42 px apart.
- "Files", "Changes", "Messages" as plain titles at 13 px, sentence case, no line under them.
- Files: the search field and the folder actions become quiet: a search icon in the title row that opens the
  field in place; "Add folder" and the folder's actions in the row's menu and on hover or focus.
- Changes: one line "3 changes +73 -89" and the round REVIEW button, then the files. Stage and Discard on hover
  or focus of a row, and in its menu.
- Bottom bar: 32 px, its own panel. Branch is a button that opens the branch menu upward (reuse the branch
  menu that exists in Changes; do not write a second one).
- Agent bar: 34 px, role left, clock right; `...` on hover or focus.
- Owns: `shell/{app-bar,view-switch,right-rail,panel-toggles,right-pane,bottom-bar,status-bar*}*`, `files/**`,
  `source-control/**`, `messages/**`, `sessions/session-bar*`, `sessions/agent-control*`; the `.topbar*`,
  `.right*`, `.panel-head*`, `.panel-title`, `.statusbar*`, `.change*`, `.files*`, `.search__*`, `.tab*`
  blocks of `styles.css`.

### L3 Dashboard and Settings `dashboard-*`, `settings-*`, `menu-filter`, `menu-view`, `menu-row`, `dialog-*`
- Side list: spaces directly under Agents by name and count, no indentation, no mark; "New space" with its
  plus in the icon column. Sub-pages of People and Library stay, in the same column.
- Agents page: one panel, head with a line. Rows 52 px, icon 24 px, one line under each, machine right.
  No state circle; offline keeps its icon.
- Every other page: the head is its own panel (62 px) and each column or card is its own panel, 12 px apart:
  Machines cards, a machine's page (left panel, Access panel), People (list, person), Library (tree, document,
  Access), a space (Agents, Library, People). No lines between columns.
- Settings: own list on the left like the Dashboard's, page title as the head. "Back" and "This computer" stay.
- Owns: `dashboard/**`, `shell/dashboard-*`, `settings/**`, their `styles.css` blocks and `.viewmenu*`.
  Dialogs, menus, the folder browser and New agent moved to L11 and L12.

### L5 Living icons and controls `marks.js`, `settings-general.png`
- `packages/client/icons/`-side component `LiveMark` for Claude and Codex: the prototype's poses
  (work, need, idle, done), eased between poses; other agents' icons get the same four states by simpler means
  (small lift, hop, dimmed breathing, one settle). One shared frame loop for all marks; it stops when no mark on
  screen moves, when the window is hidden and with reduced motion (then the still pose).
- Switch, check box, radio, segmented control and number stepper move as in the prototype (`win.css`).
- The rows that show the marks belong to L1 and L3; the lead connects them at the merge.

## Part B: motion (L4, then L6)

**The app at rest paints itself with CSS, as today. While something moves, a canvas behind the content paints
the panels instead.** So a machine without WebGL, or a lost context, loses only the motion.

- L4 builds `packages/client/motion/` and proves it on two surfaces; L6 connects the rest.
- `spring.ts`, `piece.ts`: the prototype's `Spring` and `Piece` (four edges, leading edge quick, trailing slow).
- `shapes.ts`: the renderer, the prototype's `FRAG` reduced to what Night needs, colours read from tokens
  (`--panel`, `--raise`, `--border`), device pixel ratio up to 2, any window size. One WebGL context.
- `stage.tsx`: four layers as in the prototype: `page` (behind the panels), `bar` (app bar, search, account,
  bell, bottom bar's menu), `dialog`, `menu`. A layer's canvas exists only while it is needed.
- Seams:
  ```ts
  type SurfaceLayer = 'page' | 'bar' | 'dialog' | 'menu';
  interface SurfaceSpec {
    id: string;                 // stable across pages: of the page's sections section-plan.ts decides which becomes which
    layer: SurfaceLayer;
    home?: string;              // surface it grows out of and returns into
    from?: () => DOMRect | null; // the control that opened it
    joined?: string;            // stays attached to this surface while open
  }
  function useSurface(ref: RefObject<HTMLElement | null>, spec: SurfaceSpec): void;
  function MotionStage(): JSX.Element | null;      // mounted once, in app.tsx
  function motionAllowed(): boolean;               // setting, media query, WebGL
  ```
- How a change runs: the last resting rectangles are known; after React commits, the new ones are measured once;
  the pieces spring from old to new; content already sits at its final place and is uncovered from the top
  (`reveal`), clipped by its piece. **Nothing is laid out per frame, and a terminal is resized once.**
- The sections of the page become each other by the rules in `section-plan.ts`, and move as the "Seam" the owner
  chose on 2026-12-26 (`sections.ts`): two that merge touch in the middle and close to both ends, one that splits is
  notched from both ends until its neck parts. Only those of one merge or split melt together; others keep their gap.
  What opens from a button still moves as `piece.ts` does (`floating-layer.ts`), until its design is decided.
- A new change during a move starts from where the pieces are. Typing, clicking and focus work from the first
  frame; nothing waits for the motion. A dragged divider follows the pointer exactly.
- Frames run only while something moves. Budget: 4 ms of main-thread work a frame with 12 surfaces.

L6, in this order: page changes and Dashboard/Editor; right panel, left pane, split, tabs; account menu, search,
bell, branch menu growing out of their bar; menus and dialogs growing out of their control; toasts; the sliding
selected fill; agent rows that travel between Dashboard and Editor; dragging (row, tab, file); loading shapes and
the uncovering.

## Part C: every other surface

Owner, 2026-12-25: "EVERYTHING, EVERY UI element must be updated to accomodate the liquid design! Use up to 10 sonnet
subagents in parallel". The prototype does not draw these surfaces, so they are derived from it, never invented.

### The design's language (exact values: `win.css` of the prototype and `themes/liquid*`)
- **Level 1, a panel**: panel fill, one hairline border, 14 to 15 px corners, 11 to 12 px gap to its neighbour.
  **Level 2, anything floating**: raised fill, slightly stronger border, 12 to 14 px corners, one soft shadow. No third
  level: inside a panel or a dialog there are no boxes in boxes, only space and one hairline between rows.
- Corners: panels 14 to 15, floating 12 to 14, controls 7, small marks 5. Take them from tokens; add a token, not a number.
- Type: page title light 22 px; dialog title 18 px regular; section and panel title 13 px semibold sentence case; body
  13 px; secondary 12 px dim; list heads and buttons in the mono label face, capitals, tracked. Code and paths mono.
- Rows: 32 px in the Editor's panes, 38 px in menus and dialogs, 52 px on Dashboard pages; hairline between rows on pages,
  none in panes and menus.
- Selected: soft accent fill, 7 px corners, no outline, no left bar. Hover: the same shape, fainter. Focus ring only for
  the keyboard. Disabled readable.
- One accent button per surface, the rest outlined; icon buttons have no box at rest.
- Colour carries meaning only: accent for the main action and selection, amber needs you, green and red for added and
  removed, red for a destructive action. No coloured panels, stripes, gradients or glows of a component's own.
- Quiet: no subtitles, helper lines or state words that an icon or structure already says. Error, empty and loading states
  use the same panel; loading uses the plain bars of the prototype ("bones"), not spinners, when content has a known shape.
- Old look to remove: tinted boxes, double borders, hard corners, pills around plain text, capital titles, dividers where a
  gap does the job, colours or sizes written into a component instead of a token.
- Motion comes from Part B. A lane here does not write its own opening or closing animation. It gives each thing that opens
  one root element and passes on the control that opened it, and lists both in its report, so L6 can connect them.

| Lane | Surfaces | Owns in `packages/client` |
|---|---|---|
| L5 icons, controls | agent icons alive; switch, check box, radio, segmented control, slider, stepper, select, text fields, buttons, icon buttons, choice rows, person marks, empty states, scroll bars, tooltips | `components/{toggle,segmented*,slider,select-field,choice-row,person-mark,empty-state,space-viewers,named-path}*`, `icons.tsx`, new `agent-marks/`; `.btn .iconbtn .icon .seg .toggle .choice .selectfield .range .colorfield .emptystate .agentmark` |
| L7 documents | code, Markdown view and editor, HTML, images, PDF, Mermaid, web tabs, breadcrumbs, save conflict | `editor/{code-viewer,doc-view,dirty-close-dialog,save-conflict-banner}*`, `markdown/`, `html/`, `images/`, `pdf/`, `diagrams/`, `web/`, `navigation/breadcrumb-bar*`; `.viewer .htmlview .imgstage .imgdiff .mermaid .monaco .peekview .breadcrumb .codeblock .docpage .docpanel .markdown .md .blame .pdfview .textLayer .webview` |
| L8 review and Git | review, diffs, commit view, history, compare, conflicts, commit and repository pickers | `review/`, `source-control/` except `changes-view`, `branch-chip`, `branch-switcher-menu`, `repo-head`; `.review .rcard .rhunk* .rline .rnav .rnote .rfold .cdec .ndec .peekzone .changepeek .diff* .commit* .cmp .compare .gh .git` |
| L9 plans, terminal | plans and their comments, notes, release notes, updates, terminal and what lies on it, agent setup | `plans/`, `notes/`, `release-notes/`, `terminal/`, `agent-setup/`, `shell/update-icon*`; `.plan* .update .whats .relnotes .term* .sr .transcript .composer .mcp .policy*` |
| L10 attention, permissions | needs you, away, requests and approvals, permissions, messages | `attention/`, `requests/`, `permissions/`, `messages/`; `.needs .askcard .reqtpl .refusal .permissions .permission .mcpmsg .tmdlg .msg .workspace .scope .launch .exit .server` |
| L11 overlays | dialogs, menus, popovers, toasts, trust, search everywhere, pickers, quit, connection notices | `components/{modal-layer,popover,context-menu,confirm-dialog,loading-dialog,toasts,trust-prompt,attachment-view-modal,menu-button,missing-home-state,error-boundary}*`, `navigation/{command-palette,path-candidate-picker,project-picker}*`, `shell/{quit-scrim,server-banner,view-menu}*`; `.modal .popover .ctxmenu .menu .toast* .trust .palette .pathpick .projpicker .confirm .quit .iconpicker .omnibar` |
| L12 flows | New agent, folder browser, sharing, network settings, sign-in and account pages, entry pages | `new-session/`, `folder-browser/`, `sharing/`, `pages/`, `sign-in/`, `library/`, `host/` |

L13, after the first of these is done: phone and small windows (`shell/compact-editor*`, `terminal/phone-*`) over the merged look.

## Order and checks

| Slice | Lanes | Check |
|---|---|---|
| 1 | L1, L2, L3, L4 side by side | unit tests, stories, own captures beside the references |
| 1b | L5, L7 to L12 side by side | same |
| 2 | L6, L13 | same, plus short films of each step beside the prototype's |
| 3 | lead | every picture retaken and compared with the final design; full Windows run; owner's review |

Shared files: `styles.css` is split by the blocks named above; `app.tsx` changes only through the lead except L4's
one mount and what L2 needs for the branch menu. CHANGELOG is the lead's.
SURFACES: the 26 pictures in `design/reference/liquid-night/`.
