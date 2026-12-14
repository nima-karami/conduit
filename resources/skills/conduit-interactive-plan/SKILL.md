---
name: Conduit Interactive Plan
description: Write feature plans as plain Markdown to .conduit/plans/<slug>.md; Conduit renders them as an editable document with live ts and mermaid blocks. Read .conduit/plans/<slug>.comments.json each turn and address the human's comments.
version: 1.1.0
---

# Conduit Interactive Plan

This skill teaches you to write a feature plan the human can edit **in place**. The plan is one
plain Markdown file. Conduit opens it as a document: prose is a rich-text editor, a `ts` fence is a
type-checked Monaco editor, and a `mermaid` flowchart is a node-and-edge canvas the human can drag,
rename and rewire.

You need no Conduit-specific markup. Write good Markdown; the app supplies the editors.

The human edits the same file you wrote, comments on individual blocks, and uses **Send to agent** to
paste changes and comments into your terminal. They press Enter to submit. Your job each turn is to read those comments, revise
the file, and reply.

## Where the plan lives

One plan is one file at `<projectRoot>/.conduit/plans/<slug>.md`.

The slug is the filename without the extension and must match `/^[a-z0-9][a-z0-9_-]{0,63}$/i`:
start with a letter or digit, then letters, digits, `-` or `_`, up to 64 characters. The extension
must be lowercase `.md`. Keep the file within the 2 MiB plan limit.

Pick a slug that names the feature: `.conduit/plans/offline-sync.md`.

Conduit preserves optional YAML frontmatter. You can record the title and status there.

```md
---
title: Offline sync
status: draft
---
```

Use `draft` or `agreed` as a writing convention. The editor uses the Markdown body.

## The three block kinds

A block is one top-level Markdown node: a heading, a paragraph, a list, a table, a quote, or a
fence. Keep blocks small — a block is the unit the human comments on, the unit marked as changed,
and the unit pasted back to you.

### Prose

Headings, paragraphs, lists, tables and quotes render as an editable document. Write normal
Markdown.

```md
## Sync loop

The client replays its outbox on reconnect, oldest first. A conflict is resolved
server-side; the client never merges.
```

One idea per paragraph. The human comments per block, so a paragraph that carries three decisions
cannot be answered precisely.

### Signatures — a `ts` fence

A ```` ```ts ```` fence (also `tsx`) is a live Monaco editor, type-checked against the project's
TypeScript worker. Write **self-contained signatures and types — no bodies**.

````md
```ts
export interface OutboxEntry {
  id: string;
  op: 'put' | 'delete';
  key: string;
  queuedAt: string; // ISO-8601 UTC
}

export declare function replayOutbox(entries: readonly OutboxEntry[]): Promise<number>;
```
````

Don't write imports: declare every type a fence uses inside the fence. The worker checks each
fence at a virtual path under `.conduit/plans/.blocks/`, so an import only resolves when the
project index is loaded, and you can't see the error the human sees when it doesn't.

Other fences (`js`, `json`, `sh`, …) are editable in Monaco with syntax highlighting. TypeScript
diagnostics apply only to `ts` and `tsx`.

### Diagrams — a `mermaid` fence

A ```` ```mermaid ```` fence holding a flowchart becomes a structural editor. Write `flowchart <DIR>`,
where `<DIR>` is `TB`, `TD`, `BT`, `LR` or `RL`. The direction is required. (`graph <DIR>` parses
identically; prefer `flowchart`.)

````md
```mermaid
flowchart LR
  subgraph client [Client]
    outbox[Outbox]
    sync[Sync loop]
  end
  api([Sync API])
  outbox --> sync
  sync -->|batch| api
  api -.->|409| sync
```
````

The structural editor supports these forms.

- Header `flowchart <dir>` or `graph <dir>`, one of `TB`, `TD`, `BT`, `LR`, `RL`.
- Node IDs match `[A-Za-z0-9_][A-Za-z0-9_-]*`. Use a bare ID or a shape such as
  `id[label]`, `id(label)`, `id([label])`, `id[[label]]`, `id{label}`, `id((label))`,
  `id[(label)]` for a cylinder, or `id{{label}}` for a hexagon. Flag and slanted bracket
  forms keep their original spelling in the source.
- Quote labels with punctuation as in `id["a label, with punctuation"]`. Use `#quot;` for
  a quote within the label and `#35;` for a literal hash.
- Connect with `-->`, `---`, `-.->`, `==>`, or `<-->`. Chains and labels work, as in
  `a --> b --> c`, `a -->|batch| b`, or `a -- batch --> b`. Leave whitespace between each
  endpoint and its connector.
- Nest `subgraph id [title]`, `subgraph id`, or `subgraph "title"` blocks closed by `end`.
  A title-only header gets an ID derived from the title.

Structural edits patch the statements involved and preserve untouched source, including `%%`
comments, spacing, and styles. `linkStyle` indices follow their edges. Removing a node can also
update its `style`, `class`, and `click` references.

Syntax such as `&` fan-out, `:::class`, invisible links (`~~~` inside the diagram), and a
`direction` line inside a subgraph falls back to a rendered preview with **Edit as text**.
Use the source editor for those diagrams. Node drags on the canvas are temporary. Write the
relationships and let Conduit lay them out.

## Every turn: read the comments

The human's comments live beside the plan in `.conduit/plans/<slug>.comments.json`. **Read it at
the start of every turn** and address every comment whose `status` is `"open"`.

```jsonc
{
  "conduit": 1,
  "kind": "plan-comments",
  "updatedAt": 1750000000000,        // Date.now() at write time
  "data": {
    "version": 1,
    "baseline": { "at": "…", "blockHashes": ["…"] },   // NOT YOURS — see below
    "comments": [
      {
        "id": "cmf3k2q9x1",
        "author": "human",
        "text": "Split this — the loader and the conflict rule are two decisions.",
        "anchor": { "index": 2, "hash": "1a2b3c4d", "snippet": "## Sync loop" },
        "status": "open",
        "createdAt": "2026-09-19T14:01:02Z",
        "sentAt": "2026-09-19T14:03:40Z"
      }
    ]
  }
}
```

`anchor.index` is the block's position in the file (0-based, frontmatter excluded) and
`anchor.snippet` its first line — that is which block the human is talking about.

For each open comment:

1. **Edit the plan file** to address it.
2. **Append a reply** — a new comment with `"author": "agent"`, `"replyTo"` set to the comment's
   id, and the same `anchor`, copied unchanged even if you rewrote that block. Conduit re-anchors
   comments when it loads the file.
3. **Set the original's `status` to `"resolved"`**, changing nothing else on it.

```jsonc
{
  "id": "agent-1",                    // any id unique within the file
  "author": "agent",
  "replyTo": "cmf3k2q9x1",
  "text": "Split into §2 (loader) and §3 (conflict rule).",
  "anchor": { "index": 2, "hash": "1a2b3c4d", "snippet": "## Sync loop" },
  "status": "resolved",
  "createdAt": "2026-09-19T14:20:00Z"
}
```

Give your reply `"status": "resolved"` too. Send includes open comments that have yet to be sent
(`sentAt` is absent). Preserve that field on existing comments.

Rules the app applies silently — get these wrong and content disappears without an error:

- **Never write, move or invent `baseline`.** It is the human's send marker: the block hashes their
  changes are measured against. Rewriting it makes their next Send either empty or a paste of the
  whole document. Copy it through untouched, or leave it absent if it is absent.
- **Append and flip status; never delete or rewrite a comment.** The human's own edits merge by
  `id`, so a comment you drop is gone from their view.
- Write the whole envelope. `version` must be `1` and `comments` must be an array; otherwise the
  file reads as **no comments at all** and every thread vanishes.
- Every comment needs all of `id`, `author` (`human` | `agent`), `text`, `anchor`
  (`{ index, hash, snippet }`), `status` (`open` | `resolved`) and `createdAt` (ISO-8601 UTC). An
  entry missing one is dropped on load. Keep Markdown comment text within the editor's
  4,096-character limit.
- If the file does not exist there are no comments yet. Create it only when you have a reply to
  write.

## What the human sends you

**Send** pastes a message into your terminal. It looks like this:

```
Plan: .conduit/plans/offline-sync.md — I edited it and left comments.
Changed blocks (2):
- §3 code (ts):
export declare function replayOutbox(entries: readonly OutboxEntry[]): Promise<number>;
- §1 prose "The client replays its outbox on reconnect":
The client replays its outbox on reconnect, newest first.
Removed blocks: 1
Open comments (1):
- §2 ## Sync loop: "Split this — the loader and the conflict rule are two decisions."
Please revise the plan file, reply to each comment in .conduit/plans/offline-sync.comments.json, and tell me what you changed.
```

**Changed blocks** are the blocks *the human* rewrote, quoted verbatim as they now stand on disk.
The pasted text is already in the file. Read it to understand the human's decisions and make the
rest of the plan consistent with them.

`§n` is the block's position in the file, counting from 1 — so `§3` is `anchor.index` 2.
`Removed blocks: n` appears when the human deleted blocks; it is a count, not a list.

Re-read the file before editing. It is the source of truth, and the human may have kept editing
since they pressed Send.

## Do not rewrite blocks you were not asked to change

Conduit first matches a comment's block hash, then looks nearby for a similar block. If it finds
neither, it keeps the comment as detached.

Change the blocks the feedback is about and preserve the rest byte-for-byte. A broad rewrite can
detach comments and make the human's next review harder to follow.

## When to use

Use this whenever you would otherwise dump a multi-step plan into the terminal, and for any design
the human is going to push back on. Write the file, tell them the path, and wait for their Send.
