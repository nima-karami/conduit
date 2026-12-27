---
status: implemented
date: 2026-12-16
card: CON-130
---

# Markdown live editing

**Tier:** FULL   **Feature type:** UI
**Request (owner, 2026-12-16):** "I want the ability to view markdown files in the rendered format, but
also be able to edit them in the rendered format. Right now I can only edit them in the source mode
… Notion level control … select text … a toolbar or a contextual toolbar … drag different elements
up and down and regularly type and edit … map out the different specifications for this to make
sure we support all the different features that a Notion markdown editor would support."

**Owner decisions (2026-12-16):**
- **D1 "Editable right away."** The rendered page is editable as soon as it opens. There is no Edit switch.
- **D2 "Markdown only."** Offer only what markdown plus GitHub's extensions can store. The one
  exception is toggles, stored as `<details>`.
- **D3 "Untouched blocks exact."** A save changes only the blocks the user edited. An edited block
  may be written in standard style.

## 1. Problem frame

- **Job:** read and change a markdown file as the rendered page, and restructure it (move, retype,
  split, merge blocks) as fast as in Notion, without switching to source.
- **Actors:**
  - the human;
  - agents writing the same file on disk while it is open;
  - git, which shows every save as a diff.
- **Success:**
  - every construct in §2.2 can be edited on the page;
  - typing, the slash menu, the selection toolbar and block drag work without opening source;
  - `git diff` shows only touched blocks;
  - opening and leaving a file never changes a byte;
  - an agent's write never silently loses either side's text.
- **Non-goals:**
  - the Notion features D2 excludes (colors, underline, columns, mentions, synced blocks,
    databases, embeds, AI blocks);
  - multi-person live co-editing;
  - comments on ordinary markdown files;
  - rich editing of HTML/MDX;
  - find-and-replace on the page (source mode has it).

## 2. Behavior & states

### 2.1 Current behavior

Measured on 2026-12-16 against the v0.80.2 build, headless, with a fixture holding every construct
in §2.2.

| Claim about today | How measured | Status |
|---|---|---|
| The rendered view is not editable | `isContentEditable=false`. Typed text reached neither the DOM nor the file | Measured |
| No toolbar on a selection; nothing draggable | 0 `[role=toolbar]` after double-click; 0 `[draggable=true]` | Measured |
| Context menu is Copy and Select All | right-click, read the menu items | Measured |
| Source mode edits and saves | typed in Monaco, Ctrl+S, file changed | Measured |
| The plan editor (Milkdown, `.conduit/plans/*.md`) edits rendered markdown, and a one-paragraph edit changed only that line (`__strong__` kept) | `diff` of the plan file after typing | Measured |
| The plan editor does not render the viewer's GitHub constructs: the alert is literal `[!NOTE]` text, tasks have no checkboxes, the table has no grid, frontmatter is hidden, `graph TD;` mermaid is refused | screenshots of both views on the same file | Measured |
| A plain click on a `.md` link opens it in a tab | `test/e2e/md-file-links.e2e.mjs` exists; not run here | ASSUMED |
| Auto-save modes (off by default); the changed/deleted-on-disk banner; the remote conflict and degraded banners; read-only for EACCES, invalid UTF-8 and mixed EOL | read from `src/settings.ts`, `code-viewer.tsx`, `read-only-doc.ts`; not run | ASSUMED (§13) |

### 2.2 Block catalogue: Notion blocks and their markdown form

| Notion block | Stored as | Editing on the page | Slice |
|---|---|---|---|
| Text | paragraph | type; Enter splits; Backspace at start merges up | MVP |
| Heading 1–3 | `#` `##` `###` | type; turn-into | MVP |
| Heading 4–6 | `####`–`######` | shown and editable; not in menus, because Notion stops at 3 and the menu stays short | MVP |
| Bulleted / numbered list | `-` / `1.` (an untouched list keeps `*`, `+` and its start number) | Tab/Shift+Tab nest; Enter in an empty item leaves the list | MVP |
| To-do | `- [ ]` / `- [x]` | click the box or press Ctrl/Cmd+Enter to toggle | MVP |
| Quote | `>` | type; may hold other blocks. In Notion `> ` makes a toggle; here it makes a quote, because that is what markdown means | MVP |
| Divider | `---` | inserted by `---` + Enter, select and delete | MVP |
| Code | fenced block with a language | highlighting, a language picker, a copy button; Tab indents inside; ↓ on the last line or Ctrl/Cmd+Enter leaves the block; spellcheck off | MVP |
| Table cells | GFM table | edit cell text; Tab/Shift+Tab move cell to cell | MVP |
| Table structure | GFM table | add/remove row/column, alignment, header row | v1 |
| Image | `![alt](src)` | rendered; popover edits alt and source | MVP |
| Image paste/drop | a new file + `![](relative/path)` | §13 | v1 |
| Frontmatter | leading YAML block | the property card as today; editable as raw YAML in place | MVP |
| Raw HTML block | HTML | rendered sanitized as today; click to edit as raw text in place | MVP |
| Constructs the editor can't model (HTML comments, reference definitions, setext headings, indented code) | as in the file | kept byte-exact, shown as today, editable as raw text in place | MVP |
| File link (Notion page link) | `[text](relative.md)` | `[[` opens a file picker that inserts a relative link | v1 |
| Callout | GitHub alert `> [!NOTE]` (NOTE, TIP, IMPORTANT, WARNING, CAUTION) | rendered as today; kind picker | v1 |
| Toggle | `<details><summary>` (D2) | summary and body editable; open/closed is display only and never saved | v1 |
| Equation block / inline | `$$…$$` / `$…$` | KaTeX render; click to edit TeX with a live preview | v1 |
| Mermaid | fenced `mermaid` | rendered as today; click to edit source with a live preview | v1 |
| Footnote | `[^1]` + definition | popover edits the definition | v1 |
| Toggle heading, columns, synced block, database, bookmark/embed, media/file, TOC block, button | no markdown form | not offered. The viewer's TOC panel already covers the TOC | Out |

**Inline formatting:**
- **MVP:** bold, italic, strikethrough and inline code (`**` `*` `~~` `` ` ``), links, and autolinking
  of bare URLs typed or pasted.
- **v1:** inline equation.
- **Out (D2, or because it would change text the user typed):** underline, color, highlight,
  comments, @mentions, `:emoji:`, and smart quotes or `->` replacement.

### 2.3 Interactions

1. **Typing.**
   - Click places the caret.
   - Shift+Enter inserts a hard break, written as a trailing `\`, which is visible in diffs.
   - Backspace at the start of a heading or list item first turns it into text, as Notion does.
   - IME composition is never interrupted. While composing, Enter, `/`, the markdown shortcuts
     and the toolbar do nothing, and one composition is one undo step.
   - Spellcheck is on for prose and off in code, math, frontmatter and raw HTML.
2. **Markdown shortcuts** at the start of a block:
   - `# ` `## ` `### ` `- ` `* ` `1. ` `[] ` `> ` ` ``` ` `$$`;
   - `---` + Enter makes a divider;
   - inline: `**x**`, `*x*`, `` `x` ``, `~~x~~`.

   Undo right after a shortcut restores the literal characters.
3. **Slash menu.**
   - `/` at a block's start, or after a space, opens the blocks of the current slice.
   - Typing filters, case-insensitively.
   - ↑/↓ and Enter pick; Esc closes and keeps the `/`.
   - When nothing matches, it says "No matching blocks".
4. **Selection toolbar** on any non-empty text selection: Turn into, Bold, Italic, Strikethrough,
   Code, Link, and Inline equation (v1).
   - Alt+F10 focuses it. Esc returns to the text. It never covers the selection.
   - Over a mixed selection, marks apply to the prose parts only. Code, math and raw blocks are
     skipped.
   - Turn into on several blocks converts each one that can be converted.
   - Typing over a selection that spans blocks deletes the selection and merges the ends into the
     first block. If the selection starts in a table cell, only the cell's part is replaced.
5. **Block handle.** Hovering a block, or placing the caret in it, shows `+` and a six-dot handle in
   the left gutter. This covers top-level blocks, list items, and blocks inside quotes and toggles.
   - `+` inserts an empty block below and opens the slash menu.
   - Clicking the handle selects the block and opens the block menu: Turn into, Duplicate, Move up,
     Move down, Copy as markdown, Copy link (headings), Delete.
   - Turn into on a list item with children converts the item and keeps the children nested.
6. **Drag to move.**
   - Dragging the handle moves the block, or the selected blocks.
   - A drop line shows where it will land, and the page scrolls near its edges.
   - Esc cancels. A drop on itself is a no-op with no undo step.
   - MVP moves top-level blocks, and list items within their own list.
   - v1 adds moving items between lists, and selecting blocks by dragging in the gutter.
   - Dragging selected text natively moves the text.
   - Dropping a file that isn't an image inserts a relative link to it (v1). Before v1, the drop
     does nothing.
7. **Keyboard moves (the path that doesn't need a drag).**
   - Ctrl/Cmd+Shift+↑/↓ moves the block; Ctrl/Cmd+D duplicates it.
   - Esc selects the current block. In block selection:
     - ↑/↓ move the selection and Shift+↑/↓ extend it;
     - Delete removes the blocks;
     - Enter goes back to text editing;
     - Ctrl/Cmd+C copies as markdown;
     - **Tab and Shift+Tab move focus out of the page**, so the keyboard is never trapped.
   - Ctrl/Cmd+A selects the block's text first, then the whole document.
8. **Formatting keys.**
   - Ctrl/Cmd+B, I, E (code), Shift+S (strikethrough) and K (link).
   - Ctrl/Cmd+Alt+1/2/3 make headings and Ctrl/Cmd+Alt+0 makes text. These are Notion's keys,
     so Notion users already know them.
   - In RTL blocks, Tab, Shift+Tab and the arrows act logically: Tab nests, and → follows reading
     order.
9. **Links.**
   - A plain click places the caret, which changes today's behavior.
   - Ctrl/Cmd+click opens the link through the existing link rules.
   - Hovering shows a popover: the target, Open, Edit, Remove.
   - Pasting a URL over a selection makes a link.
10. **Paste.**
    - Markdown text is parsed into blocks.
    - HTML is sanitized and converted. What D2 excludes is dropped and its text kept. An `<img>`
      with an http(s) source becomes `![alt](url)`; a `data:` image is dropped until v1.
    - Ctrl/Cmd+Shift+V pastes plain text.
    - Pasting into a code block, a table cell or a raw block is always plain text.
    - A paste is one undo step.
11. **Copy and cut** put both markdown and HTML on the clipboard.
12. **Undo/redo:** Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y. A move, a turn-into and a paste are each
    one step. Undoing back to the saved text clears the dirty dot, and the block keeps its
    original bytes.
13. **Find, the TOC panel, scroll-spy and heading anchors keep working**, and update as text
    changes.
14. **Context menu:**
    - Cut, Copy, Paste, Paste as plain text, Select All, then the block menu for the block under
      the pointer;
    - spelling suggestions are v1.
15. **View source / View rendered** both edit one buffer, so switching never loses text. Undo
    history resets on a switch.
16. **Split panes** showing the same file share one buffer. Each pane keeps its own caret and
    scroll; undo is per buffer.

### 2.4 Saving

- **Save rules are the same as source mode:**
  - the `autoSave` setting applies;
  - Ctrl/Cmd+S saves;
  - the tab shows a dirty dot;
  - closing a dirty tab asks first.
- **Opening is not an edit.** Clicking, selecting, scrolling and opening a toggle never dirty the
  tab.
- **Focus moves inside the page are not a focus change.** Moving focus into the toolbar, a menu or
  a popover doesn't trigger an `onFocusChange` save.

### 2.5 Concurrent writes

- **Echo suppression.** The app's own save never comes back as an external change.
- **Buffer clean, external write:**
  - The page reloads in place.
  - Scroll and the caret's block are kept where that block still exists.
  - "Updated on disk" is announced.
  - Undo history clears at a reload.
  - If writes keep arriving while the caret is in the page, reloads are batched so the caret
    doesn't jump more than about once a second (§13).
- **Buffer dirty:** the existing changed/deleted-on-disk banner shows (Overwrite / Reload / Close).
  Nothing is merged silently. A drop or keystroke during an agent write dirties the buffer, so this
  path applies.
- **Renamed on disk:** the same as deleted.
- **Unsaved edits are invisible to agents.** Agents read the disk, which doesn't hold unsaved
  edits. That's accepted, and the dirty dot is the signal.
- **Remote files** use the same buffer store and the existing remote banners.

### 2.6 Where it applies

- **Applies:** every markdown file opened in the rendered view, local or remote.
- **Plan files** (`.conduit/plans/*.md`) keep the plan view unchanged. Sharing an engine is a
  plan-stage choice.
- **Golden files** are out.
- **Read-only** (the file can't be written, invalid UTF-8, mixed EOL, or the size limit in §5): the
  page renders read-only, marked `aria-readonly`, with a note linked by `aria-describedby`:
  "Read-only: <reason>." The note has an Open source action where source can edit.

## 3. Data / interface contract

**Input:** the file's bytes, decoded as in source mode (UTF-8, optional BOM, dominant EOL).
**Output:** the bytes written on save.

**Fidelity invariants (D3):**

1. Open and save with no edit writes nothing.
2. Every top-level block the user didn't edit keeps its exact bytes. That includes the spacing
   around it, the frontmatter, BOM, EOL, trailing newline, reference definitions and comments.
3. **A moved top-level block keeps its bytes.** Only blank lines at its old and new boundaries may
   change.
   - Within a list, a move keeps each item's content bytes and the list's own marker character.
   - An ordered list is renumbered, so only the number prefixes change.
4. **An edited block is written in standard style:**
   - `-` and `1.` for lists, unless the block belongs to a list that keeps its marker (3);
   - `**`, `*` and `~~` for emphasis;
   - backtick fences that keep their language;
   - tables re-padded;
   - hard breaks as `\`.

   Inline constructs the editor has no control for keep their source text exactly: reference
   links, `<url>` autolinks, entities, and inline HTML such as `<kbd>` or `<br>`.
5. **Literal characters are escaped.** Text typed as plain prose never turns into markup when
   saved: a leading `#`, `-`, `>` or `1.`, and `*`, `_`, `` ` `` or `[` inside text, are escaped.
   - A divider directly after a paragraph is written with a blank line before it, so it can't be
     read as a setext heading.
   - A divider at the very start of the file is written as `***`, so it can't open frontmatter.
6. **Parsing what was written gives back the shown document**, or the save is refused (below).
7. **An image `src` edited on the page** resolves through the existing `conduit-preview:`
   confinement (ADR 0005), as viewing does today. Editing never widens it.

**Errors:**

- A block that won't serialize, or a write the host refuses, shows a banner: "Couldn't save this
  change: <reason>." The banner offers Undo last change and Copy block text.
- Nothing partial is written.
- Under `afterDelay`, a refused save is not retried until the next edit.
- EACCES discovered at save turns the page read-only and keeps the buffer, so it can be copied out.

| Data / state | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| File bytes | rendered editor (new), source editor, agents | both views, git, agents | yes (§3, §2.5) |
| Buffer and dirty state | both editors; reload on disk change | dirty dot, auto-save, close prompt, conflict banner, split panes | yes |
| Rendered page DOM | today the viewer's render pipeline; after this, the editor | find, TOC and scroll-spy, anchors, link handling, context menu, rich copy, global-search seeding, visual scenes, the e2e tests that query `.markdown` | **yes, flagged**: each consumer works on the new DOM or is named as dropped (§7) |
| Link click | link rules | navigation | yes (§2.3.9) |
| Plan files | plan view | comments, Send to agent | unchanged (§2.6) |

## 4. Edge cases & failure modes

| Condition | Expected behavior |
|---|---|
| Typing during an in-flight auto-save | The save writes its snapshot; later keystrokes keep the buffer dirty |
| Empty file, or frontmatter only | One empty block with "Type '/' for blocks" (on the focused empty block only). Saving with nothing typed writes nothing |
| Thousands of blocks | The same behavior; beyond the size limit the page is read-only |
| Long lines or wide tables | They scroll inside the block as today, and the toolbar stays in view |
| A mermaid or math syntax error | The error shows in the block as today, and the source saves as typed |
| Raw HTML with scripts | Rendered sanitized; the bytes are saved as typed |
| A large paste | Converting may take a moment: the page shows "Pasting…" with `aria-busy`. It is one undo step |
| Enter in an empty list item / quote | Leaves the list or quote |
| Deleting the last block | Leaves one empty text block |
| CRLF file | Edited blocks are written with CRLF |
| A link to a missing file | The existing not-found handling |

## 5. Defaults vs. settings

| Decision | Default | Configurable? | Rationale |
|---|---|---|---|
| Rendered page editable on open | yes | no | D1 |
| Default view (rendered or source) | unchanged | as today | out of scope |
| Saving | the existing `autoSave` | as today | one save model for both views |
| Size limit for editing | 2 MB or 5,000 blocks | no | keeps typing responsive; the number is unmeasured (§13) |
| Selection toolbar, slash menu, handle | on | no | they are the request |
| Spellcheck in prose | on | no | the platform default, as in other editors |

## 6. Scope slicing

- **MVP:**
  - the MVP rows of §2.2;
  - all of §2.3 except the items marked v1;
  - §2.4–2.6.
- **v1:**
  - the v1 rows of §2.2;
  - moving items between lists;
  - gutter drag-select;
  - dropping a file to link it;
  - spelling suggestions.
- **Vision:**
  - one engine shared with the plan view;
  - comments on any markdown file;
  - "Send selection to agent";
  - find-and-replace on the page.
- **Out:** the §2.2 Out rows and the §1 non-goals.

## 7. Acceptance criteria

**Declarative:**

- Typing in any MVP block changes only that block's lines after a save.
- Opening and closing the all-constructs fixture leaves it byte-identical, and the tab never turns
  dirty.
- Moving a top-level block (by drag and by keyboard) gives a diff that only reorders lines.
  Moving an item in a numbered list changes only number prefixes.
- Each slash-menu and turn-into item writes the markdown listed in §2.2.
- Typing `# not a heading` after a word, `*literal*` with the shortcut undone, and `---` at the top
  of the file all save and reopen as the same visible text.
- Composing CJK text with an IME produces the composed text, and nothing triggers mid-composition.
- These pass their existing e2e tests on the editable page, or each test is replaced by one
  covering the same behavior: find, TOC, scroll-spy, anchors, rich copy, global-search seeding.

**EARS:**

- When the user selects non-empty text, the page shall show the selection toolbar inside the doc
  panel without covering the selection.
- When the user presses Ctrl/Cmd+Shift+↑ in a block, the page shall move the block above its
  previous sibling, keep focus in it, and announce "Moved up".
- While the buffer is dirty, if the file changes on disk, the page shall show the changed-on-disk
  banner and keep the user's text.
- If a save would not parse back to the shown document, then the page shall write nothing and
  show the save-error banner.
- While a block is selected with Esc, when the user presses Tab, focus shall leave the page.

```gherkin
Feature: Markdown live editing
  Background:
    Given a markdown file with a heading, three paragraphs, a "* " list and a table
    And it is open in the rendered view

  Scenario: Typing changes only the touched block
    When I type " more" at the end of the second paragraph and save
    Then git diff shows one changed line
    And the list still uses "*"

  Scenario: Reorder by dragging
    When I drag the third paragraph's handle above the first and save
    Then the file holds the same lines in the new order, each byte-identical
```

## 8. State catalog (UI)

| Component | State | What the user sees | Action |
|---|---|---|---|
| Page | Loading | doc panel chrome and breadcrumb, with a page skeleton | — |
| Page | Populated | the rendered document, editable | type |
| Page | Empty file | one empty block with the placeholder | type, `/` |
| Page | Read-only | the document plus "Read-only: <reason>." | Open source |
| Page | Read error | "Couldn't open <name>: <reason>." | Retry |
| Page | Not found / renamed | the existing deleted handling | Close |
| Page | Saving / saved | the tab's existing save status | — |
| Page | Save failed | "Couldn't save this change: <reason>." | Undo last change, Copy block text |
| Page | Conflict | the changed/deleted-on-disk banner | Overwrite, Reload, Close |
| Page | Remote offline | the existing degraded banner; edits stay in the buffer | — |
| Page | Pasting | "Pasting…" | — |
| Slash menu | Open / filtered / no match | block list; "No matching blocks" | Enter, Esc |
| Toolbar | Shown, with active marks | pressed buttons (`aria-pressed` plus a style, not color alone) | click, keys |
| Block handle | Hidden / hover / focus / dragging | the dragged block dimmed, a drop line | drag, click |
| Link popover | View / edit | the target, Open, Edit, Remove; an edit field | Enter, Esc |
| Code block | Picker open / unknown language | the language list; unknown shows plain | choose |

## 9. Interaction inventory (UI)

| Component | Pointer | Keyboard | Touch | Context menu | ARIA |
|---|---|---|---|---|---|
| Page | click, drag-select | §2.3 | tap places caret | §2.3.14 | `textbox` `aria-multiline`, labelled with the file name |
| Slash menu | click | arrows, Enter, Esc | tap | — | `listbox` / `option`, `aria-activedescendant`; match count announced |
| Selection toolbar | click | shortcuts, Alt+F10, arrows, Esc | tap | — | `toolbar`, labelled buttons, `aria-pressed` |
| Block handle | click, drag | Esc, then §2.3.7 | long-press opens the menu | the block menu | `button` "Block actions" |
| `+` | click | Enter on the empty block | tap | — | `button` "Add block below" |
| Block menu | click | arrows, Enter, Esc | tap | — | `menu` / `menuitem` |
| Link popover | click | Ctrl/Cmd+K, Enter, Esc | tap | — | non-modal `dialog` "Link" |
| To-do box | click | Ctrl/Cmd+Enter, or Space when focused | tap | — | checkbox |
| Language picker | click | type to filter, Enter | tap | — | `combobox`; list sorted with the locale's collation |

## 10. Accessibility & i18n

- **Every action has a keyboard path.** Drag has the keyboard moves and Move up/down in the block
  menu (WCAG 2.5.7).
- **The keyboard never gets trapped:** Esc, then Tab, leaves the page (WCAG 2.1.2).
- **Esc backs out one level:** menu → toolbar → text → block selection.
- **Focus is always visible**, including under forced-colors. After a move, focus stays on the moved
  block; after a delete, it goes to the next block, or the previous one at the end.
- **Announcements** (polite live region): "Moved up/down", "Block deleted", "Turned into <kind>",
  "Saved" / "Couldn't save", "Updated on disk", the slash-menu match count, and keyboard pickup and
  drop.
- **Reduced motion:** no drag or menu animation.
- **Real document structure:** headings, lists and tables stay real elements, so a screen reader can
  move by heading.
- **i18n:**
  - New strings go in one copy module, like `webview/auto-save-copy.ts`; the app has no
    translation framework.
  - Counts use plural-aware wording.
  - Menus fit labels about 30% longer.
  - Blocks get `dir="auto"`. The gutter stays on the left (§12).

## 11. Design tokens

- Reuse the existing roles, with no new hex values:
  - the `.docpage` tiers;
  - accent for the drop line and the active handle;
  - the context-menu, find-bar and popover surfaces;
  - focus-ring tokens.
- It must read correctly in every theme the visual sweep covers, including Aero's light document
  tiers.
- New visual scenes cover:
  - slash menu;
  - toolbar;
  - handle hover;
  - drag in progress;
  - link popover;
  - read-only note;
  - save-failed banner.

  Each has a reference image in `design/reference/markdown-live-editing/` before the build (repo
  rule).

## 12. Assumptions

- The gutter controls stay on the left in RTL documents, because the app's layout is LTR.
- Touch is secondary (desktop app). Long-press opens the block menu, and there is no touch drag.
- Opening a `<details>` on the page never writes an `open` attribute.

## 13. Decisions Needed

- **[high] Rendering parity.**
  - The bet: the editable page renders every construct exactly as today's viewer does, with the
    same sanitizing, so becoming editable changes nothing visually.
  - Measured today: the existing Milkdown editor misses alerts, task boxes, tables, frontmatter and
    `graph TD;` mermaid (§2.1). Parity is the largest piece of the build.
  - Default taken: parity is required for MVP. The plan stage picks the engine and proves parity
    on the all-constructs fixture side by side with the current viewer before any interaction
    work.
- **[normal] Size limit for editing.**
  - Default taken: 2 MB / 5,000 blocks.
  - Measure typing latency on `CHANGELOG.md` and on a generated 5,000-block file before fixing it.
- **[normal] Reload batching while an agent keeps writing.** Default taken: about one reload a
  second while the caret is in the page.
- **[normal] Keyboard bindings in §2.3.7–8.** Default taken: Notion's. Check them against Conduit's
  keybinding registry; replace any clash with an unbound Alt variant.
- **[normal] Pasted and dropped images (v1).** Default taken: saved in the doc's folder as
  `<doc-name>-<n>.<ext>`. That's next to the doc, so the relative link is short and moves with it.
- **[normal] Claims read from source, not run** (§2.1 ASSUMED rows). The build's first task confirms
  them in the running app.
- **[normal] Remote files in MVP.** This assumes they share the local buffer's save and conflict
  path. If they don't, remote editing moves to v1.

## 14. Open questions

None that change the build. The three that did are D1–D3.
