# Markdown live editing — implementation plan

**Spec:** [docs/specs/archive/2026-12-16-markdown-live-editing.md](../specs/archive/2026-12-16-markdown-live-editing.md) (CON-130)  **Tier:** FULL

## Goal
Make a local markdown file's rendered page an editor (Milkdown) that looks like today's viewer,
shares the source view's buffer, and saves only the blocks the user touched.

## Architecture
- **The engine is Milkdown 7.22.3.** It is already a dependency and runs the plan editor. Its
  `commonmark` and `gfm` presets cover most blocks, and custom nodes cover the rest: frontmatter,
  `$$` math, alerts, and a raw island for anything the schema doesn't model.
- **Saves splice instead of re-serializing.** The plan editor proved the method, and I measured it
  on 2026-12-16 (one paragraph edited, one line changed). Top-level nodes are matched by identity
  against the blocks of the last saved text. Kept blocks copy their bytes; only new or changed
  blocks are serialized.
- **The buffer stays the Monaco model the save controller already wraps**
  (`webview/file-saves.ts:20-42`). The rendered editor writes into that model as one minimal edit,
  so dirty state, auto-save, Ctrl+S, conflicts and the source view all work unchanged.
- **The editor replaces `ReactMarkdown` for local `.md` files in `MarkdownViewer`.** A read-only
  file uses the same editor with editing off, so there is one renderer and parity holds by
  construction.
- Release notes and What's new keep their own renderers (out of scope).

## Data flow
```
disk ──readFile──▶ files map (FileContentDTO)
                       │ doc.content
                       ▼
          ensureFileModel(doc) ─▶ Monaco model ◀── CodeViewer (source view, same model)
                       │  ▲                │
   openMarkdownBuffer ─┘  │ apply(next)    └─ fileSaves controller: baseline, dirty,
          │ onExternal    │                   auto-save, save/conflict/reload (unchanged)
          ▼               │
   MarkdownEditor (Milkdown) ── emit: keepMap(nodes) → spliceMarkdown(base, blocks, items)
          │                                         → parse-back check → onText(next)
          ▼
   rendered DOM (.markdown): find, TOC, anchors, reveal, menu, copy, link Ctrl+click
```

## Settled decisions — do not re-litigate
- D1: the page is editable on open. D2: markdown-only storage, toggles as `<details>`.
  D3: untouched blocks keep their exact bytes; edited blocks may be normalized.
- Plan files keep `PlanView`, and golden files keep source. Neither changes.
- Spec §3 invariants 1–7 are the fidelity contract.
- Milkdown is the engine; there is no new editor dependency.
- Milestone 1 renders the page and edits it with the keyboard. Every new floating control waits
  for the owner's design round (Milestone 2).

## Spec staleness
- **Remote markdown files have no rendered view.** Spec §2.5 and §13 assume remote editing.
  `webview/components/remote-doc-view.tsx:8-14,29-38` renders every remote file as source.
  Remote rendered editing is therefore out of this plan; remote files keep the editable source.
- **The viewer has no single-`$` inline math.** Spec v1 lists inline `$…$`.
  `webview/md-math.ts:20-23` sets `singleDollarTextMath: false`, so `$x$` is literal text today.
  Inline equations are dropped from this plan (Decisions Needed).
- **Setext headings and indented code don't need raw islands.** Spec §2.2 lists them as raw
  islands. Milkdown parses them into ordinary heading and code nodes, and an untouched one keeps its
  bytes through the splice anyway. They edit as normal blocks and are written as ATX headings or
  fences once edited (D3).
- **EACCES is not a read-only reason today.** Spec §2.6 calls it one, but
  `webview/read-only-doc.ts:14` covers only truncated windows, invalid UTF-8 and mixed EOL. EACCES
  surfaces as a failed save. The plan keeps that path: the failed banner, and the buffer kept.

## Global constraints
- Gate: `npm run verify`. Lanes run `npm run verify:quick` plus their named tests.
- E2E: `npm run e2e -- <name>` locally after `npm run build`, headless.
- Repo rules (CLAUDE.md):
  - comments explain WHY, never what;
  - no `as any`, `@ts-ignore`, `!important`, magic offsets or swallowed errors;
  - Monaco shares our cascade, so no bare generic class names (guard
    `test/unit/monaco-class-collision.test.ts`);
  - React `onWheel` is passive.
- Naming: files are kebab-case, with `md-` for markdown helpers in `src/` and `webview/`;
  components are `PascalCase` in `webview/components/*.tsx`; CSS is BEM-ish `.markdown-editor__*`.
- New strings go in `webview/md-edit-copy.ts` (`MD_EDIT_COPY`, shaped like `AUTO_SAVE_COPY`).
- jsdom tests start with `// @vitest-environment jsdom`, like `test/unit/plan-editor-parity.test.ts`.
- Apps under test stay headless (`launchElectron` only).

## Out of scope
- Remote rendered editing.
- Inline `$` math.
- Changes to the plan view.
- Release-notes and What's-new rendering.
- Every spec v1 row.
- Milestone 2 is outlined only (below).

## Contracts
These are committed by the lead before any lane starts. Each comes with red tests where a lane
implements it.

```ts
// src/md-blocks.ts — the top-level blocks of a markdown text, as the editor's top-level nodes see them.
// Parser: unified + remark-parse + remark-gfm + remark-frontmatter(['yaml'])
//         + remark-math({ singleDollarTextMath: false }), the viewer's dialect.
export type MdBlockKind = 'frontmatter' | 'prose' | 'list' | 'code' | 'diagram' | 'math' | 'raw';
export interface MdItem { start: number; end: number; source: string }   // a top-level list item
export interface MdBlock {
  index: number; kind: MdBlockKind; lang: string | null;
  start: number; end: number; source: string;        // offsets into the WHOLE text
  items: MdItem[] | null;                            // kind 'list' only
  ordered: boolean;                                  // kind 'list' only; false otherwise
}
export function splitMarkdown(text: string): MdBlock[];
// kind: yaml → frontmatter; list → list; code with lang 'mermaid' → diagram, other code → code;
// math → math; definition | footnoteDefinition | html (incl. comments) → raw; everything else → prose.

// src/md-splice.ts — rebuilds the text from kept and new blocks. Its own implementation: it imports
// `rewrapFence` and `dominantEol` from src/plan-splice.ts (exported in Slice 0, unchanged) but NOT
// spliceBody, which drops the bytes before the first block and forces one trailing EOL
// (src/plan-splice.ts:95).

// src/plan-splice.ts — lead exports two existing helpers, no behavior change:
export type Eol = '\n' | '\r\n';
export function dominantEol(body: string): Eol;
export function rewrapFence(old: string, next: string, eol: Eol): string | null;
export type MdListItemSplice =
  | { kind: 'keep'; oldItem: number }
  | { kind: 'new'; content: string };   // item content WITHOUT its marker; splice adds the marker
export type MdSpliceItem =
  | { kind: 'keep'; oldIndex: number }
  | { kind: 'new'; source: string; replaces?: number }
  | { kind: 'list'; oldIndex: number; items: readonly MdListItemSplice[] };
export function spliceMarkdown(
  oldText: string, oldBlocks: readonly MdBlock[], items: readonly MdSpliceItem[],
): string;
// Invariants:
// - every 'keep' copies oldText[start,end) exactly; the gap between two consecutive old blocks is
//   copied when both are kept and adjacent in the new order;
// - the text before the first old block and after the last old block is copied unchanged, including
//   leading blank lines and the presence or absence of a trailing newline;
// - new joins use one blank line and the dominant EOL;
// - 'new' with `replaces` on a fence of the same language keeps the old opener and closer
//   (same rule as plan-splice rewrapFence);
// - 'list': kept items copy their bytes; a new item gets the list's own marker (bullet char, or
//   the number and delimiter) and its continuation lines are indented by the marker width; an
//   ordered list's number prefixes are rewritten from the old first number; a list whose items are
//   all kept in order returns the old block's bytes;
// - all keeps in order returns oldText byte-identical; zero old blocks and no items returns oldText.
// - no items with old blocks removes every block and keeps only the bytes before the first and
//   after the last: spliceMarkdown('hello\n', splitMarkdown('hello\n'), []) === '\n' (deleting the
//   last block; the editor's empty paragraph is not a top-level node).

// webview/md-editor-schema.ts (lane engine) also exports the node ↔ block mapping the emitter
// and the parse-back check share:
export function mdKindOf(node: ProseNode): MdBlockKind;
export function mdTopLevelNodes(doc: ProseNode): ProseNode[];   // excludes empty paragraphs

// webview/file-model.ts — extracted from code-viewer.tsx:270-305, local files only.
export function ensureFileModel(doc: FileContentDTO): monaco.editor.ITextModel;
// Reuses monaco.editor.getModel(fileUri(path)) or creates it with doc.language, fixes a wrong
// language, then fileSaves.attach(path, { diskContent: doc.content, readOnly: readOnlyState(doc) }).
// attach is idempotent and reseeds a CLEAN model from new disk content (file-save-controller.ts:314).

// webview/markdown-buffer.ts
export interface BufferModel {            // the slice of ITextModel the buffer needs (testable fake)
  getValue(): string;                     // text WITHOUT a BOM; the controller restores it on save
  pushEditOperations(before: null, ops: { range: MonacoRange; text: string }[], cb: () => null): unknown;
  pushStackElement(): void;
  getPositionAt(offset: number): { lineNumber: number; column: number };
  onDidChangeContent(cb: () => void): { dispose(): void };
}
export interface MarkdownBuffer {
  text(): string;
  // One minimal edit (common prefix/suffix trimmed, never splitting a \r\n pair or a surrogate
  // pair), one undo stop. Identical text is a no-op.
  apply(next: string): void;
  // Re-runs ensureFileModel(doc) on every new disk content, so a clean buffer follows the disk and
  // the conflict banner's Reload lands. Called from MarkdownViewer's [doc] effect.
  sync(doc: FileContentDTO): void;
  onExternal(cb: (text: string) => void): () => void;  // any change not made by apply()
  trigger(kind: 'editorBlur' | 'viewLeave'): void;     // → fileSaves.trigger(path, kind)
  dispose(): void;                                     // drops listeners only; the model is the store's
}
export function openMarkdownBuffer(doc: FileContentDTO, model?: BufferModel): MarkdownBuffer;

// webview/components/markdown-editor.tsx
export interface MarkdownEditorProps {
  path: string;                       // resolves images and links
  text: string;                       // the buffer text; a change not emitted by this editor reloads it
  readOnly: boolean;
  // Called SYNCHRONOUSLY from a ProseMirror plugin's view.update for every doc-changing
  // transaction — never through Milkdown's 200 ms-debounced `updated` listener — so a save, close
  // or quit can never read text older than the last keystroke.
  onText(next: string): void;
  // Nothing is emitted. blockText is the plain text of the first top-level block the refused edit
  // touched, for the banner's Copy block text (decided 2026-12-16 with the integrate lane).
  onRefused(reason: string, blockText: string): void;
  onLinkActivate(href: string, event: MouseEvent): void;   // Ctrl/Cmd+click or middle-click only
  onDocChanged(): void;               // after every render of new content (find / TOC re-index)
  ref?: Ref<MarkdownEditorHandle>;
}
export interface MarkdownEditorHandle {
  contentDom(): HTMLElement | null;
  focus(): void;
  // Source lines are computed on demand from the base blocks, not stored as DOM attributes
  // (decided 2026-12-16 after the Task 2.2 review: whole-document decorations cost ~10 ms a keystroke).
  elementForLine(line: number): HTMLElement | null; // the top-level block containing 1-based `line`
  lineForElement(el: Node): number | null;           // 1-based start line of the block holding `el`
  undo(): boolean;                                    // runs the editor's history undo; the refused banner's action
}
```

**Milkdown preset adjustments (lane engine, `md-editor-schema.ts`).** Measured from the preset
sources by the architecture review (`node_modules/@milkdown/preset-commonmark/src/composed/plugins.ts:29-35`):
- A remark plugin runs before the preset's and turns top-level `definition`, `footnoteDefinition`
  and `html` (comments included) into a `md_raw_block` atom holding the exact source slice. The
  preset's `remarkHtmlTransformer` therefore never wraps them in paragraphs, and `remarkInlineLink`
  never deletes definitions.
- `remarkInlineLinkPlugin` is replaced. `linkReference` and `imageReference` become a
  `md_raw_inline` atom holding the source slice, rendered as the link or image it resolves to.
- An `md_math_inline` node holds inline `$$x$$`. Milkdown throws on mdast types it has no node
  for (`transformer/src/parser/state.ts:76`).
- Inline `html` renders through the viewer's sanitize pipeline (`MARKDOWN_SAFETY_PLUGINS`), so
  `<kbd>` and `<br>` look as they do today. So do `md_raw_block` HTML blocks.
- Comments, definitions and footnote definitions render as nothing visible. A footnote definition
  renders where it sits in the source, not in the viewer's end-of-page footnote section. That is
  the one accepted parity difference (Decisions Needed).
- `remarkPreserveEmptyLinePlugin` and the heading-id sync plugin are dropped. Empty paragraphs are
  never serialized; heading `id` and `data-source-line` are decorations, never node attributes.
  Changing an attribute replaces the node and would re-serialize an untouched heading.
- `remarkStringifyOptionsCtx` is set to `{ bullet: '-', emphasis: '*', strong: '*', fence: '`',
  rule: '-' }`.

**Rendered DOM contract.** Consumers depend on the editor's content DOM doing all of the following:
- The root has class `markdown` and `contenteditable` set to `!readOnly`.
- Headings `h1`–`h6` carry slug `id`s from `webview/slugify.ts` `SlugFactory`, in document order.
- Source lines are NOT DOM attributes in the editor: consumers use `elementForLine` / `lineForElement` on the handle (Slice 4 re-wires reveal and scroll restore to them).
- A table is a real `table`.
- A task item holds an `input[type=checkbox]`.
- An alert is `div.markdown-alert.markdown-alert-<type>` with the same label markup that
  `webview/md-alerts.ts` produces.
- Math is KaTeX output.
- Mermaid is `MermaidDiagram`.
- The frontmatter card uses the `markdown-frontmatter__*` markup from `webview/md-frontmatter.ts`.

## Producer/consumer map
| Behavior changed | Produced by | Consumed by | Sides this plan touches |
|---|---|---|---|
| File bytes on save | `spliceMarkdown` via the editor → buffer → fileSaves | disk, git, agents, source view | both (Slices 1, 2, 4) |
| Buffer text / dirty | `MarkdownBuffer.apply`, CodeViewer typing, reload | fileSaves, dirty dot, the editor (`onExternal`), CodeViewer | both (Slices 3, 4) |
| Rendered DOM | `MarkdownEditor` (was `ReactMarkdown`) | `md-find.ts` index, TOC query, `md-reveal.ts`, `markdown-menu.ts`, rich copy, `registerSelection`, Ctrl+A, scroll restore, 11 e2e files, the `markdown` visual scene | both (Slice 4 re-wires and re-tests each one) |
| Link click | the editor's `onLinkActivate` | the existing link opener (`resolveMdLink`, `markdown-viewer.tsx:73+`) | both (Slice 4) |
| Model creation | `ensureFileModel` (was inline in CodeViewer) | CodeViewer, `openMarkdownBuffer` | both (Slice 3) |
| `rewrapFence` / `dominantEol` exported | `src/plan-splice.ts` | `spliceBody` (as today), `src/md-splice.ts` | both: export only, plan tests stay green (Slice 0) |
| Disk content reaching a clean buffer | `fileChanged` → `readFile` → files map (`app.tsx:971-1030`) | `ensureFileModel` → `fileSaves.attach` reseed | both: `MarkdownBuffer.sync(doc)` from MarkdownViewer's `[doc]` effect (Slices 3, 4) |

## File map
| Path | Action | Responsibility |
|---|---|---|
| `src/plan-splice.ts` | modify | export `Eol`, `dominantEol`, `rewrapFence` (no behavior change) |
| `src/md-blocks.ts` | create | `splitMarkdown` |
| `src/md-splice.ts` | create | `spliceMarkdown`, list-item splice |
| `webview/md-edit-copy.ts` | create | `MD_EDIT_COPY` strings |
| `webview/components/markdown-image.tsx` | create (move) | `MarkdownImage`, `makeMarkdownImage`, moved byte-identical from `markdown-viewer.tsx` |
| `webview/file-model.ts` | create (extract) | `ensureFileModel` |
| `webview/components/code-viewer.tsx` | modify | use `ensureFileModel` (local branch only) |
| `webview/markdown-buffer.ts` | create | `openMarkdownBuffer` |
| `webview/md-editor-schema.ts` | create | Milkdown nodes and remark glue: frontmatter, math block, alert attr, raw island, task checkbox attr |
| `webview/md-editor-views.tsx` | create | node views: code (hljs decorations + existing copy button), mermaid, math, frontmatter card, image, task checkbox |
| `webview/md-editor-plugins.ts` | create | heading-id and `data-source-line` decorations, the synchronous emit plugin, keymaps (block move/duplicate, strike, to-do toggle), link activation, Ctrl+A two-step |
| `webview/md-editor-emit.ts` | create | splice emitter: node identity → `MdSpliceItem[]` → `spliceMarkdown` → parse-back check |
| `webview/components/markdown-editor.tsx` | create | `MarkdownEditor` mount |
| `webview/components/markdown-viewer.tsx` | modify | mount `MarkdownEditor` + buffer; re-wire consumers; read-only note; conflict banner |
| `webview/markdown-menu.ts` | modify | Cut, Copy, Paste, Paste as plain text, Select All (editable) |
| `webview/styles.css` | modify | `.markdown-editor__*`, caret and checkbox styling inside `.markdown` |
| `tools/md-fixture-variants.mjs` | create | writes CRLF, BOM and frontmatter-only variants of a fixture |
| `design/reference/markdown-live-editing/md-edit-page{,-mid,-end}.png` | create | parity references: today's viewer on the fixture (aero) |
| `test/fixtures/markdown/all-constructs.md` | create | every §2.2 construct, plus ref defs, an HTML comment, setext, indented code |
| `test/unit/md-blocks.test.ts`, `test/unit/md-splice.test.ts` | create | Slice 1 |
| `test/unit/markdown-buffer.test.ts` | create | Slice 3 |
| `test/unit/md-editor-render.test.ts`, `test/unit/md-editor-fidelity.test.ts` | create | Slice 2 (jsdom) |
| `test/e2e/markdown-live-edit.e2e.mjs` | create | Slice 4 |
| `test/e2e/visual/shoot.mjs` | modify | scene `md-edit-page` (the fixture) |
| existing markdown e2e files (listed in Slice 4) | modify only if a selector changed | kept green |

## Scripts
1. `tools/md-fixture-variants.mjs <fixture> <outdir>` writes CRLF, BOM, and frontmatter-only
   variants of the fixture for the fidelity tests. It replaces hand-made copies.
2. The parity capture reuses `test/e2e/visual/shoot.mjs --scenes=md-edit-page --theme=all`, so it
   needs no new script.

## Slices

### Slice 0: Contracts (lead, serial, before any lane)
**Check:**
- `npm run verify:quick` passes.
- `npx vitest run test/unit/plan-splice.test.ts test/unit/plan-editor-parity.test.ts` passes.
- The new contract tests fail for "not built".
- **The parity baseline exists:** `md-edit-page` is captured from today's viewer in aero, aero-dark
  and neon. The aero capture is committed as `design/reference/markdown-live-editing/md-edit-page.png`.

Tasks (lead): export `dominantEol`/`rewrapFence`; write the fixture and `tools/md-fixture-variants.mjs`; write
the contract files with bodies that throw `new Error('not built')`, plus red tests (names in
Slices 1–3); move `MarkdownImage` byte-identical (the existing suite stays green); write
`md-edit-copy.ts`; add the `md-edit-page` scene; capture the baseline.

**Parallel groups:** G1: Slice 1 · G2: Task 2.1 · G3: Slice 3 · Serial: Task 2.2 (after G1 merges; it needs the real `splitMarkdown`/`spliceMarkdown`), then Slice 4
**Claims (serial lane, Slice 4):** `webview/components/markdown-viewer.tsx`, `webview/markdown-menu.ts`, `test/e2e/visual/shoot.mjs`
**Claim (G2, single owner):** `webview/styles.css`

### Slice 1: Blocks and splice (lane `core`)
**Check:** `npx vitest run test/unit/md-blocks.test.ts test/unit/md-splice.test.ts` passes.

#### Task 1.1: `splitMarkdown`
- **Files:** `src/md-blocks.ts`, `test/unit/md-blocks.test.ts`
- **Produces:** `splitMarkdown(text: string): MdBlock[]` (contract above).
- **Tests:**
  - 'fixture splits into its top-level blocks with kinds': assert the kind sequence of the fixture
    (written in the test).
  - 'offsets cover the frontmatter': `blocks[0]` is `{ kind: 'frontmatter', start: 0 }`.
  - 'ordered list exposes items and ordered=true'.
  - '$$ block is math; single $ stays prose'.
  - 'reference definition and html comment are raw'.
  - 'CRLF variant gives the same kinds'.

#### Task 1.2: `spliceMarkdown`
- **Files:** `src/md-splice.ts`, `test/unit/md-splice.test.ts`
- **Consumes:** `splitMarkdown(text: string): MdBlock[]`; `dominantEol(body: string): Eol`;
  `rewrapFence(old: string, next: string, eol: Eol): string | null` (src/plan-splice.ts).
- **Produces:** `spliceMarkdown(oldText: string, oldBlocks: readonly MdBlock[], items: readonly MdSpliceItem[]): string`.
- **Tests:**
  - 'all keeps in order returns oldText' (fixture and every variant, byte-equal).
  - 'moving block 3 above block 1 only reorders lines'.
  - 'list item move keeps each item and the * marker'.
  - 'ordered move renumbers prefixes only' (from 1, and from 5).
  - 'new block joins with the dominant EOL'.
  - 'frontmatter kept byte-exact when a later block changes'.
  - 'leading blank lines and a missing trailing newline survive an edit to the first and last block'.
  - 'new list item gets the list marker and indented continuation' (`*`, `+`, `1)`).

### Slice 2: Editor and parity (lane `engine`)
**Check:**
- `npx vitest run test/unit/md-editor-render.test.ts test/unit/md-editor-fidelity.test.ts` passes.
- `md-edit-page` captures in three themes, from a build where `MarkdownViewer` temporarily
  mounts the editor read-only through a local-only switch the lane reverts before handover, are
  delivered as CAPTURES beside the Slice 0 baseline. Any visible difference is listed. The lane
  gives no verdict on looks.

#### Task 2.1: Schema and render
- **Files:** `webview/md-editor-schema.ts`, `webview/md-editor-views.tsx`,
  `webview/components/markdown-editor.tsx` (mount, `readOnly`, `text` reload),
  `webview/styles.css`, `test/unit/md-editor-render.test.ts`.
- **Consumes:** `parseFrontmatter` (`webview/md-frontmatter.ts`), `matchAlertType`/`alertLabel`
  (`webview/md-alerts.ts`), `MermaidDiagram`, `MarkdownImage` (`webview/components/markdown-image.tsx`),
  `highlightLine` (`webview/syntax-highlight.ts`), `katex`.
- **Produces:** `MarkdownEditor`, `MarkdownEditorHandle`, `mdKindOf`, `mdTopLevelNodes`
  (contract), the preset adjustments above, and the rendered DOM contract, except
  `data-source-line`, which needs the real `splitMarkdown` (Task 2.2).
- **Order:** 2.1 runs in parallel with Slices 1 and 3. `onText` is not wired in 2.1; the editor
  only mounts, renders, and reloads `text`.
- **Tests (jsdom; stub `MermaidDiagram` and Monaco-free pieces the way
  `plan-editor-parity.test.ts` does):**
  - 'fixture renders every construct per the DOM contract': table, 2 checkboxes,
    `.markdown-alert-note`, `.katex`, `.markdown-frontmatter__*`, heading ids.
  - 'readOnly sets contenteditable=false'.
  - 'details block renders as sanitized HTML, comment and definitions render nothing visible'.
  - 'inline $$x$$ renders KaTeX and the document loads'.
  - 'mdTopLevelNodes of the fixture has the kinds the test lists' (the same list as
    md-blocks.test, written out in both tests).

#### Task 2.2: Emit and fidelity
- **Files:** `webview/md-editor-emit.ts`, `webview/md-editor-plugins.ts`,
  `webview/components/markdown-editor.tsx` (wire emit), `test/unit/md-editor-fidelity.test.ts`.
- **Consumes:** `splitMarkdown`, `spliceMarkdown`, `MdSpliceItem` (contract), and `keepMap(prev:
  readonly object[], next: readonly object[]): (number|null)[]` from `src/plan-splice.ts`.
- **Order:** serial after Slice 1 merges.
- **Emit rules:**
  - The emit runs synchronously in a ProseMirror plugin's `view.update` when `!view.state.doc.eq(prev.doc)`
    and the change is not a reload.
  - The base is `{ text, blocks: splitMarkdown(text), nodes: mdTopLevelNodes(doc) }`.
  - Node kinds come from `mdKindOf`, and the parse-back check compares them with block kinds.
  - A list's new item is serialized with `getMarkdown` over the item and its marker stripped
    (`MdListItemSplice` `content`).
  - Node count ≠ block count → `onRefused('block count mismatch at <n>')`.
  - A list node whose items only reordered or kept → `{ kind: 'list' }` item splice by item-node
    identity.
  - A new block is serialized with Milkdown `getMarkdown` over that node's range.
  - Heading `id` (SlugFactory) is a decoration set kept in plugin state and mapped through each
    transaction; it is rebuilt only when a step touches a heading node. No source-line decorations.
  - **Decisions from the Task 2.2 review (2026-12-16):**
    - Undo to the loaded document emits the loaded text exactly: the load-time base is pinned and wins on
      `doc.eq`; the base lookup runs for every transaction, not only history ones.
    - Mod-d inserts `node.copy(node.content)`, never the same node object; `identityMap` keeps the first index.
    - Enter at the end of a list item (an empty new item) is accepted: `content: ''`.
    - The parse-back compares a finer shape, not only `MdBlockKind`: `MdBlock` gains
      `shape: string` from the mdast node (`heading:<depth>`, `paragraph`, `table`, `blockquote`,
      `alert:<type>`, `thematicBreak`, `html`, `definition`, `footnoteDefinition`, `code`, `math`, `yaml`,
      `list:<ordered>`), and `mdShapeOf(node)` gives the editor's side.
    - Link references resolve against the CURRENT document's definitions on every render (the
      `md_raw_inline` view looks the label up in the editor state), so deleting a definition shows the
      literal text that will be written.
    - Leading or trailing spaces of a split paragraph and ordered-list display labels after a move are
      fixed if cheap, else listed as known.
  - After splicing, the parse-back must match the editor's node count and kinds, or the emit becomes
    `onRefused('parse-back mismatch')`. **Windowed, not whole-document** (decided 2026-12-16: a full
    `splitMarkdown` of CHANGELOG.md measured 276 ms median, 17x the budget): kept blocks are copied byte for
    byte, so only each changed run needs parsing. A window runs from the start of the kept block before the
    run to the end of the kept block after it, or to the text edge when there is none. `splitMarkdown(window)`
    must return both neighbours with their kind and exact length unchanged, and the run's nodes' kinds in
    between; anything else is a mismatch. A construct that swallows a neighbour (an unclosed fence, a list
    absorbing the next paragraph) changes that neighbour, so it is caught.
  - **Frontmatter is the one document-wide dependency** (found by the engine lane, 2026-12-16). Two rules:
    (1) a window that does not start at offset 0 is parsed as `'\n' + window` with offsets shifted back by one,
    so its first line can never be read as frontmatter; (2) when the text starts with a `---` line and the first
    block is not frontmatter (an unclosed opener), a run whose old or new source contains a line that is only
    `---` (trailing spaces allowed) is validated in a window that starts at offset 0. The property test's edit
    set includes inserting and deleting `---` lines.
  - The next emit's base blocks are assembled, not re-parsed: kept blocks shifted by the running offset
    delta, plus the window results shifted to their window start. Tests assert the assembled blocks equal
    `splitMarkdown(next)` after every edit in the fidelity suite, and a property test over 500 seeded random
    edits of the fixture asserts the windowed verdict equals the whole-document verdict.
  - Escaping comes from Milkdown's serializer, with hard break as `\`.
  - A divider written at offset 0 becomes `***`.
  - A divider directly after a paragraph gets a blank line before it.
- **Keymaps:**
  - Mod-Shift-ArrowUp/ArrowDown move the top-level block (or list item) and are one undo step.
  - Mod-d duplicates the block.
  - Mod-Shift-s toggles strikethrough.
  - Mod-Enter toggles the to-do under the caret.
  - Mod-a selects the block's text, then the whole document.
  - Escape moves focus from the editable content to the `.markdown` container (`tabIndex=-1`), so
    the next Tab leaves the page. Milestone 2 turns Escape into block selection and keeps that exit.
  - Each is checked against `webview/shortcuts.ts` defaults; none clash today (mapped 2026-12-16).
- **IME:** no input rule or keymap acts while `view.composing`.
- **Tests (jsdom, real Milkdown):**
  - 'open fixture and variants emits nothing'.
  - 'typing in paragraph 2 changes only its lines'.
  - 'Mod-Shift-ArrowUp diff only reorders'.
  - 'list item move keeps markers'.
  - 'typing "# x" mid-paragraph saves escaped and reopens as text'.
  - '--- at top writes ***'.
  - 'hard break writes backslash'.
  - 'undo to original emits the original text'.
  - 'refusal emits nothing and calls onRefused'.
  - 'Enter twice writes no <br />'.
  - 'reference link in an edited paragraph keeps its [text][ref] source'.
- **Latency check:** emit plus parse-back on `CHANGELOG.md` (the repo's, as a fixture read at test
  time). The test asserts the median of 50 single-character edits is under 16 ms and reports the
  p95. Over budget is a stop-and-report under the deviation rule, never a debounce.

### Slice 3: Buffer bridge (lane `buffer`)
**Check:**
- `npx vitest run test/unit/markdown-buffer.test.ts` passes.
- The existing `npm run e2e -- language-files` passes, which proves the CodeViewer extraction.

#### Task 3.1: `ensureFileModel` extraction
- **Files:** `webview/file-model.ts`, `webview/components/code-viewer.tsx` (local branch of the
  `:270-305` block only).
- **Call sites:** `code-viewer.tsx` model setup. The remote branch stays inline.
- **Proof:** port task: the existing suite stays green.

#### Task 3.2: `openMarkdownBuffer`
- **Files:** `webview/markdown-buffer.ts`, `test/unit/markdown-buffer.test.ts`.
- **Consumes:** `ensureFileModel(doc: FileContentDTO): monaco.editor.ITextModel`,
  `fileSaves.trigger(path, 'editorBlur'|'viewLeave')`.
- **Produces:** `MarkdownBuffer` (contract).
- **Tests (fake `BufferModel`):**
  - 'apply sends one edit covering only the changed span'.
  - 'apply then external change fires onExternal once, not for apply'.
  - 'apply with identical text is a no-op'.
  - 'trigger forwards to fileSaves'.
  - 'apply never splits a CRLF pair or a surrogate pair'.
  - 'sync with new disk content on a clean model fires onExternal with it'.

### Slice 4: Integration (serial lane `integrate`, after Slices 1–3 merge)
**Check:**
- `npm run e2e -- markdown-live-edit` passes.
- So do `markdown-viewer`, `markdown-search`, `markdown-toc-collapse`, `md-toc-scrollspy`,
  `markdown-raw-html`, `md-file-links`, `md-images`, `middle-click-surfaces-links`,
  `language-files` and `rich-content`.
- `md-edit-page` is captured in three themes, at the lane SHA.

#### Task 4.1: Mount and consumers
- **Files:** `webview/components/markdown-viewer.tsx`, `webview/markdown-menu.ts`, `webview/styles.css`.
- **Mount:** a local `.md` file in rendered mode mounts `MarkdownEditor` with
  `openMarkdownBuffer(doc)`, and a `[doc]` effect calls `buffer.sync(doc)`. Undo history in the
  rendered page is lost on a source toggle because the editor unmounts; the spec accepts that
  (§2.3 item 15). `readOnly` is true when `readOnlyState(doc) !== null`; the note is a
  `viewer__banner` with `role="note"`, plus `aria-describedby` from the editor root and
  `aria-readonly`. The source toggle keeps the same model.
- **Re-wire:**
  - The find index and TOC rebuild on `onDocChanged`.
  - Reveal uses `handle.elementForLine(line)` in edit mode, and `[data-source-line]` in the viewer.
  - The menu becomes Cut/Copy/Paste/Paste as plain text/Select All. Copy keeps `copyRichSelection`.
  - `registerSelection`, scroll restore and Ctrl+F stay.
  - Ctrl/Cmd+click and middle-click route through the existing `MarkdownLink` resolution, moved to
    a callable `openMarkdownHref(href, docPath, opener, event)` inside the same file.
  - Blur and unmount call `buffer.trigger`.
  - A save `conflict` shows the same banner and actions as `code-viewer.tsx:984-1009`, and a
    `failed` save shows the same banner as `:1010-1013` with `MD_EDIT_COPY` wording.
  - `onRefused` shows `MD_EDIT_COPY.refused(reason)` with Undo last change and Copy block text.
- **Batching:** a clean-buffer external reload while the editor has focus is batched to at most
  one a second.

#### Task 4.2: E2E
- **Files:** `test/e2e/markdown-live-edit.e2e.mjs`, `test/e2e/visual/shoot.mjs`, and existing
  markdown e2e files only where a selector changed.
- **Tests:**
  - 'open and close leaves bytes and no dirty dot'.
  - 'type, Ctrl+S, git diff one line'.
  - 'Ctrl+Shift+Up reorders'.
  - 'checkbox click toggles and saves under autoSave afterDelay'.
  - 'source view shows the unsaved text'.
  - 'external write while clean reloads, while dirty shows banner'.
  - 'Ctrl+click opens linked .md, plain click places caret'.
  - 'IME composition via CDP Input.imeSetComposition commits text'.
  - 'Esc then Tab leaves the page'.

### Milestone 2 (outline; planned after the design round and Milestone 1 merge)
- Slash menu.
- Selection toolbar with Turn into.
- Block handle, `+` and the block menu.
- Drag with a drop line.
- Block selection mode (Esc, ↑/↓, Delete).
- Link hover popover.
- Code language picker.
- Placeholder in the focused empty block.
- HTML and markdown paste conversion, Ctrl+Shift+V.
- Live-region announcements ("Moved up/down" and the rest of spec §10).
- Spellcheck flags.
- Each new surface gets a scene and a reference image under
  `design/reference/markdown-live-editing/`.

## Surfaces
| Surface / state | Reference |
|---|---|
| `md-edit-page`, `md-edit-page-mid`, `md-edit-page-end`: the editable page, top, middle and end of the fixture (M1) | `design/reference/markdown-live-editing/md-edit-page.png`, `md-edit-page-mid.png`, `md-edit-page-end.png`: today's viewer, aero, captured in Slice 0 (aero-dark and neon kept in the run folder) |
| Read-only note on the page (M1) | no reference: the existing `viewer__banner` reused unchanged (owner to accept) |
| Conflict, save-failed and refused banners on the page (M1) | no reference: the existing source-view banners reused unchanged (owner to accept) |
| Slash menu, selection toolbar, block handle hover, drag in progress, block menu, link popover, language picker, empty placeholder (M2) | from the design round, under `design/reference/markdown-live-editing/` |

## Verification
- **Slice 4, buffer identity (review of the buffer lane, L1):** `MarkdownBuffer.sync` reseeds the model
  `ensureFileModel` returns but keeps the one it opened with. If the model at that URI was disposed and
  recreated (`moveFileBuffer`, `disposeWhenDetached`), the integration must dispose the buffer and call
  `openMarkdownBuffer` again; it compares `ensureFileModel(doc)` with the model it holds on every `[doc]` change.
- **Integration branch `con-130` before Slice 4:** the contract stubs (`webview/file-model.ts`,
  `webview/markdown-buffer.ts`, `webview/md-edit-copy.ts`) and the new `plan-splice` exports have no
  production caller yet, so `npm run fallow:check` reports them as dead code. That is expected
  until Slice 4 wires them; `npm run verify` is only claimed green after Slice 4.
- **Per lane:** `npm run verify:quick` plus the slice's named tests, run at the lane SHA by the
  lead (exit codes captured directly).
- **After Slice 4 merges:** `npm run verify` and the Slice 4 e2e list locally, then
  `npm run e2e:remote -- --full` on the merge SHA. It must be clean, with no retry-passes.
- **Appearance:** `md-edit-page` in three themes beside the baseline. The owner signs off.

## Deviation rule
If a task's assumption turns out wrong (a locked signature doesn't fit, Milkdown's node count
disagrees with `splitMarkdown`, the model can't be shared the way the contract says), that task
stops, and fixing the misaligned piece becomes the work. Never a shim, a second copy, a special
case, a widened type, a fallback, or an override patched in place of its semantic source. The
report leads with the fix that keeps the locked decision.

## Decisions Needed
- [normal] Inline `$` equations. Default taken: dropped. Making `$x$` math would change how today's
  viewer renders existing files.
- [normal] The M1 banners reuse the existing source-view banners with no new reference. Default
  taken: reuse. The owner accepts at signoff.
- [normal] `src/plan-splice.ts` keeps its name although the new editor uses it. Default taken:
  keep it; a rename is mechanical and can follow.
- [normal] Footnote definitions render where they sit in the source, not in the viewer's
  end-of-page footnote section. Default taken: accept, as the one parity difference; v1 footnote
  editing can revisit it.
- [normal] Remote rendered editing. Default taken: out. A remote rendered view doesn't exist yet.
