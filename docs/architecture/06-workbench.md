# 6. Workbench

[← Architecture overview](README.md) · Previous: [5. Network](05-network.md) · Next:
[7. Renderer](07-renderer.md)

Around each terminal Conduit provides what you need to follow and check an agent's work: a
file tree, an editor with code navigation, Git views and a review mode, search, previews, and
a few shared artifacts agents can read and propose changes to. This page takes each in turn.

The Engine does this work, on the machine that holds the project. It reads and writes files,
runs Git, searches, and starts language servers, in
[apps/engine/workbench](../../apps/engine/workbench). The window draws the result. That is why
a window on this computer, a window on another computer and a browser get the same workbench:
each is a client of the Engine that owns the files.

Desktop forwards requests to the Engine on its own computer. Requests to another machine reach
that machine's Engine through the relay; see [5. Network](05-network.md). Desktop does only two
pieces of this work itself:

- It reads the bytes of a local HTML preview from disk, after the Engine has allowed the file.
- It reads terminal output directly from `hc`; see [2. Terminal data path](02-terminal.md).

Desktop also does what needs the operating system or an embedded page: file pickers, dragging
files out, the clipboard, and the guards around web tabs.

```mermaid
flowchart LR
  subgraph PC["This computer"]
    R["Window<br/>(renderer)"] -->|"asks"| M["Desktop main<br/>forwards"]
    M -->|"workbench connection"| E["Engine<br/>workbench"]
    E -->|"reads, writes, watches"| D[("Project folders")]
    E -->|"runs"| G["Git, language servers"]
    M -->|"reads a preview file,<br/>once allowed"| D
  end
  B["Browser, or Desktop<br/>on another computer"] -->|"asks, through the relay"| E
```

## Shared rules

Three rules apply to every subsystem here.

1. **The Engine does the work; the renderer asks.** Requests leave the window over the bridge
   described in [7. Renderer](07-renderer.md). Desktop passes them on through
   [apps/desktop/main/engine/workbench-client.ts](../../apps/desktop/main/engine/workbench-client.ts), and
   [apps/engine/workbench/host.ts](../../apps/engine/workbench/host.ts) answers them. This traffic
   has its own connection, so a key press never waits behind a large file.
2. **Access is checked in the Engine, on every request.** Every write is validated against
   the project folders by [packages/workspace/files/path-guard.ts](../../packages/workspace/files/path-guard.ts), with symbolic links
   resolved. A client on another device can also read only in the projects it has access to
   ([apps/engine/workbench/reach.ts](../../apps/engine/workbench/reach.ts)).
3. **Nothing blocks the Engine or Desktop main.** The Engine carries every keystroke and every
   agent's tool calls. Desktop main carries terminal output for every window. A slow synchronous
   file walk in either one would be felt in every terminal.

| In the window | Service in the Engine | Works on |
|---|---|---|
| Files tree, editor | File service and mutations | Project folders |
| Live refresh everywhere | Watchers, through `watchDir` | Project folders |
| Changes, Review, History | Repository tracker, which runs Git | Git repositories |
| Code navigation | Language server manager | `gopls`, `rust-analyzer` and others |
| Quick open, find in files | Project file index | Project folders |
| HTML preview | Preview permission; Desktop serves local bytes | Project folders |
| Web tabs | None: the guest guards are in Desktop | The web |
| Plans, review notes | `.conduit` artifact store | The project's `.conduit` folder |

## Files and watching

**Requirement.** Show the tree, open and save files, create, rename, move and delete, and
refresh the moment an agent writes to disk.

**Reading and writing.**

- Reads are served by [packages/workspace/files/file-service.ts](../../packages/workspace/files/file-service.ts), with size caps per
  kind of file.
- A save includes what the editor last saw. If the file on disk differs, the save is refused
  and the user chooses, so an agent's concurrent edit is not silently overwritten.
- **Read grants.** A file the Engine itself served to a window, for example a go-to-definition target
  outside the project, may be saved back to that exact path
  ([packages/workspace/files/read-grants.ts](../../packages/workspace/files/read-grants.ts)). Without this, confinement would make such
  files read-only for no security gain.
- Create, rename, move and delete are planned by a pure function and then executed
  ([packages/workspace/workbench/fs-mutations.ts](../../packages/workspace/workbench/fs-mutations.ts)). Delete goes to the OS trash
  ([apps/engine/workbench/files/trash.ts](../../apps/engine/workbench/files/trash.ts)). A trash
  failure is reported and never becomes a permanent delete.

**Reading ahead.** Once a session's terminal shows, the client fetches the names in its whole folder
tree, then the diffs of the five files that changed last. It sends one request at a time, after the
person's own. Kept trees share a budget of 24 MB, or 6 MB on a phone. A phone, or a browser that asks
to save data, reads no diffs ahead
([prewarm.ts](../../packages/client/prewarm/prewarm.ts),
[read-ahead.ts](../../packages/client/prewarm/read-ahead.ts),
[tree-walk.ts](../../apps/engine/workbench/files/tree-walk.ts),
[spec](../specs/2026-12-26-session-prewarm.md)).

**Watching.**

| Decision | Reason |
|---|---|
| Every directory watch goes through [packages/node-support/watch-dir.ts](../../packages/node-support/watch-dir.ts) | On Windows, a watched directory that is deleted emits events in a tight loop and locks the directory |
| On Linux, a hand-rolled walk with one watch per kept directory ([packages/node-support/linux-recursive-watch.ts](../../packages/node-support/linux-recursive-watch.ts)) | Node's recursive watch cannot skip `node_modules` and exhausts the system's watch limit |
| Noise is filtered by [packages/workspace/files/watch-filter.ts](../../packages/workspace/files/watch-filter.ts) | Build output and Git object churn would refresh the UI constantly. Git's `HEAD`, index and refs still pass, because they mean the branch or staging changed |
| The home folder or a drive root gets a top-level watch only ([packages/workspace/workbench/watch-scope.ts](../../packages/workspace/workbench/watch-scope.ts)) | A recursive watch there used a large share of a CPU core while idle |
| Open files are watched through their parent directory ([packages/node-support/open-file-watcher.ts](../../packages/node-support/open-file-watcher.ts)) | Editors and agents save by writing a temporary file and renaming it, which destroys a watch bound to the file itself |
| Sessions not on screen hold no folder watch, and Git runs for them only now and then in the background | See the [demand-driven resources spec](../specs/2026-11-03-demand-driven-resources.md) |

[packages/node-support/workbench/project-watcher.ts](../../packages/node-support/workbench/project-watcher.ts)
watches the folders of the session on screen and emits one throttled event naming the folders
touched.

## Editor and TypeScript navigation

**Requirement.** Editing on par with a desktop editor, and go-to-definition across files for
TypeScript and JavaScript with nothing to install.

**Solution.** Monaco runs in the renderer with Conduit's own TypeScript worker
([packages/client/ts.worker.ts](../../packages/client/ts.worker.ts)). The Engine supplies project sources
([apps/engine/workbench/search/source-index.ts](../../apps/engine/workbench/search/source-index.ts)).

```mermaid
sequenceDiagram
  participant R as Monaco (renderer)
  participant W as TS worker
  participant M as Engine
  R->>M: indexProject (the opened file)
  Note over M: List files from the Git index.<br/>Find the file's import closure
  M-->>R: Chunk 0: tsconfig and the import closure
  R->>W: addExtraLib (batched)
  Note over R,W: Navigation works for nearby files
  M-->>R: Later chunks: the rest of the project
  R->>W: addExtraLib (batched)
  R->>W: Go to definition
  W-->>R: A location in another file
  Note over R: Create a model for that file
```

- **Sources are libraries, not models.** Project files are given to the worker as extra
  libraries ([packages/client/language-tools/ts-project.ts](../../packages/client/language-tools/ts-project.ts)). Monaco creates an editor
  model only for a file you actually open.
- **Nearby files first.** [packages/workspace/workbench/import-graph.ts](../../packages/workspace/workbench/import-graph.ts) finds the opened
  file's imports with a scanner, not a parser. A missed import costs a little latency; a
  false match costs nothing.
- **Cross-file navigation depends on a registered opener**
  ([packages/client/monaco/monaco-opener.ts](../../packages/client/monaco/monaco-opener.ts)). Go-to commands are run
  through [packages/client/monaco/monaco-commands.ts](../../packages/client/monaco/monaco-commands.ts).
- **Monaco shares the page's CSS.** Its DOM is inside the app's cascade, so generic class
  names are banned by [packages/client/editor/monaco-class-collision.test.ts](../../packages/client/editor/monaco-class-collision.test.ts).

## Language servers

**Requirement.** Code navigation for Go, Python, Rust, C/C++ and C#, using servers the user
installs. Decision record: [ADR 0006](../adr/0006-host-side-language-servers.md).

**Solution.** The Engine owns every server process
([apps/engine/workbench/lsp/window-lsp.ts](../../apps/engine/workbench/lsp/window-lsp.ts)), using
[lsp-manager.ts](../../packages/node-support/workbench/lsp-manager.ts) and
[lsp-server.ts](../../packages/node-support/workbench/lsp-server.ts). The renderer is a thin client over
one call, validated by [packages/workspace/lsp/lsp-protocol.ts](../../packages/workspace/lsp/lsp-protocol.ts).
Desktop forwards that call and remembers which documents each window has open, so it can open them
again after the Engine restarts
([window-languages.ts](../../apps/desktop/main/engine/window-languages.ts)).

| Decision | Mechanism |
|---|---|
| Servers are defined in code, never read from the workspace | [packages/workspace/lsp/lsp-registry.ts](../../packages/workspace/lsp/lsp-registry.ts). A cloned repository cannot tell Conduit which binary to run |
| **Workspace Trust** before any server starts | A language server runs the project's build tooling. Each folder is asked once; declining means no server ([workspace-trust.ts](../../packages/node-support/workbench/workspace-trust.ts)) |
| One server per project root, kept while a tab of that language is open | Stops a minute after the last tab closes. At most four live, two of the heavy kind ([packages/node-support/workbench/lsp-residency.ts](../../packages/node-support/workbench/lsp-residency.ts)) |
| Restarts are budgeted | [packages/node-support/workbench/lsp-restart-budget.ts](../../packages/node-support/workbench/lsp-restart-budget.ts). A crashing server does not loop |
| The renderer never sees a server URI | The Engine converts every location to a path ([packages/node-support/workbench/lsp-convert.ts](../../packages/node-support/workbench/lsp-convert.ts)) |
| Hardened spawn | No shell, relative `PATH` entries removed, no automatic toolchain download ([packages/workspace/lsp/lsp-binary.ts](../../packages/workspace/lsp/lsp-binary.ts)) |
| Stop by process id only | Never by name: the user's own tools may share the name |

## Git and review

**Requirement.** A live list of changes, branches, history and blame, and a review mode for
reading an agent's diff, across several repositories and worktrees per session.

**Solution.** A repository tracker in the Engine
([packages/workspace/workbench/repo-tracker.ts](../../packages/workspace/workbench/repo-tracker.ts), hosted by
[apps/engine/workbench/git/changes.ts](../../apps/engine/workbench/git/changes.ts)). The windows on
this computer share one tracker and remote clients share another, so a change is read once for each
group however many are looking at it.

```mermaid
flowchart TB
  W["Watch event: a path changed"] --> MAP["Map the path to its repository"]
  MAP --> SCH["Scheduler: one run per repository,<br/>at most 4 at once, a cooldown between runs"]
  SCH --> GIT["git status and diff, through runGitBin"]
  GIT --> D["repoDelta event to each client<br/>that shows the repository"]
  D --> UI["Changes, branch chips, editor markers"]
```

- **One way to run Git.** Everything goes through `runGitBin` in
  [packages/git/git-exec.ts](../../packages/git/git-exec.ts), which disables Git's optional locks. Without
  that, Conduit's own `git status` rewrites the index, the watcher sees the write, and the
  two loop forever.
- **Bounded.** Every call has a timeout, an output cap and can be cancelled.
- **Refresh only what changed.** With many repositories, running Git on all of them on every
  save took seconds. Mapping the event to one repository made it a fraction of that
  ([multi-repo tracking spec](../specs/2026-10-16-multi-repo-tracking.md)).
- **Mutations are planned and checked.** Stage, unstage, discard and switch go through
  [packages/workspace/workbench/git-actions.ts](../../packages/workspace/workbench/git-actions.ts), which verifies every path is inside a known
  root.
- **Review uses its own diff.** [packages/workspace/review/review-hunks.ts](../../packages/workspace/review/review-hunks.ts) is a pure
  line diff, so review works without creating an editor per file and can be unit-tested.
- **Review data lives where its reader is.** "Reviewed" marks are personal and go in the machine's
  user data ([packages/workspace/review/review-marks.ts](../../packages/workspace/review/review-marks.ts)). Notes for the agent go in the
  project's `.conduit` folder so the agent can read them
  ([packages/workspace/review/review-notes.ts](../../packages/workspace/review/review-notes.ts)).
- **Sending notes to an agent** is a bracketed paste with no trailing Enter
  ([packages/client/review/review-handoff.ts](../../packages/client/review/review-handoff.ts)). The human presses Enter.

## Search

**Requirement.** Quick open and find in files, respecting `.gitignore`, including a parent
folder that holds many repositories.

**Solution.** The Engine searches
([apps/engine/workbench/search/window-search.ts](../../apps/engine/workbench/search/window-search.ts)).
One shared file index feeds quick open, find in files, terminal path links and
the TypeScript index ([packages/workspace/workbench/project-file-index.ts](../../packages/workspace/workbench/project-file-index.ts)). For a
Git folder it is Git's own file listing; for a plain folder holding several repositories it
is the union of their listings plus loose files
([packages/workspace/workbench/repo-file-index.ts](../../packages/workspace/workbench/repo-file-index.ts)).

- File name matching is ranked in the renderer ([packages/workspace/files/file-search.ts](../../packages/workspace/files/file-search.ts)).
- Content search with a regular expression runs in worker threads with a deadline
  ([packages/workspace/workbench/content-search-runner.ts](../../packages/workspace/workbench/content-search-runner.ts)). Plain text search
  runs on the Engine's main thread in small yielding steps.
- The search core takes its file system as a parameter and has budgets against pathological
  patterns ([packages/workspace/files/content-search.ts](../../packages/workspace/files/content-search.ts)).
- A newer query for the same folder supersedes one in flight.

## Local HTML preview and web tabs

**Requirement.** Render an HTML file from the project with its own styles and scripts, and
browse web pages inside the app, without either becoming a way out of the project folder or
into the operating system. Decision record:
[ADR 0005](../adr/0005-local-html-preview-scheme.md).

**Solution.** In Desktop, previews and web pages run in an isolated guest page. The checks are
split between two processes, and the renderer has no part in them:

- **The Engine decides which file a preview may have**, on every request
  ([apps/engine/workbench/preview/confine.ts](../../apps/engine/workbench/preview/confine.ts)).
- **Desktop main serves the page and guards it.** It asks the Engine, reads the allowed file from
  disk, and blocks network loads
  ([apps/desktop/main/preview-protocol.ts](../../apps/desktop/main/preview-protocol.ts)). It also
  holds the guards on web tabs.

```mermaid
flowchart TB
  U["The page asks Desktop main for<br/>conduit-preview://TOKEN/path"] --> T
  subgraph EN["Engine decides"]
    T{"Does TOKEN name<br/>an open root?"}
    C{"Is the path inside that<br/>root, links resolved?"}
    T -->|yes| C
  end
  T -->|no| X1([Refuse])
  C -->|no| X2([Refuse])
  C -->|"yes: the real path"| S
  subgraph DT["Desktop main serves"]
    S["Read the file from disk<br/>and answer the page"]
    N{"The page asks for a<br/>network resource.<br/>Host allowed?"}
    S --> N
    N -->|no| B["Block, and offer Allow"]
    N -->|yes| OK["Load it"]
  end
```

A preview of a file on another machine works differently: that machine's Engine checks the request
and sends the bytes itself
([apps/engine/workbench/preview/channel.ts](../../apps/engine/workbench/preview/channel.ts)).
Desktop shows them in the same kind of guest page. A browser shows them in a frame on a separate
origin ([apps/web/preview.ts](../../apps/web/preview.ts)).

- **One opaque token per project root, used as the URL's host.** Each root is therefore its
  own web origin, and pages from two projects cannot read each other.
- **Checked on every request against that token's root**, with links resolved. An earlier
  version checked against any open root and was escaped through a directory junction.
- **The URL is parsed by hand** ([packages/workspace/preview-url.ts](../../packages/workspace/preview-url.ts)). The
  standard URL parser collapses `..` before the check can see it.
- **Scripts run; network loads are blocked until allowed**, per guest.
- **Guest pages are locked down when attached** ([apps/desktop/main/workbench/webview-guard.ts](../../apps/desktop/main/workbench/webview-guard.ts)):
  no preload script, no Node, sandboxed.
- **Web-tab pop-ups need a real click.** A page can open a new tab only within a moment of a
  genuine user gesture, once per gesture. Otherwise a page could push the user into the OS
  browser at will.

## Plans and review notes

**Requirement.** A few artifacts that both the human and agents read and change, stored in
the repository so they travel with it. Decision record:
[ADR 0002](../adr/0002-conduit-artifact-format.md).

**Solution.** A `.conduit/` folder in the project, read and written by the Engine.

| Artifact | File | Notes |
|---|---|---|
| Plans | `.conduit/plans/<slug>.md` | Plain Markdown with live TypeScript and diagram blocks |
| Review notes | `.conduit/review-notes.json` | Written by the human, read by the agent |

- **A versioned envelope** wraps every JSON artifact ([packages/workspace/projects/conduit-store.ts](../../packages/workspace/projects/conduit-store.ts)).
  Writes are atomic and failures are shown.
- **Plans stay plain Markdown.** Comments are kept in a sidecar file and anchored to blocks
  by position, hash and a snippet, so the Markdown carries no ids
  ([packages/workspace/plans/plan-blocks.ts](../../packages/workspace/plans/plan-blocks.ts), [packages/workspace/plans/plan-comments.ts](../../packages/workspace/plans/plan-comments.ts)).
  A baseline of block hashes tells the agent's edits from the human's
  ([packages/client/plans/plan-baseline.ts](../../packages/client/plans/plan-baseline.ts)).

## Alternatives we rejected

| Area | Alternative | Why not | Recorded in |
|---|---|---|---|
| Watching | A watch on each open file | Save-by-rename destroys it | [packages/node-support/open-file-watcher.ts](../../packages/node-support/open-file-watcher.ts) |
| Watching | Node's recursive watch on Linux | No ignore list; exhausts the watch limit | [packages/node-support/linux-recursive-watch.ts](../../packages/node-support/linux-recursive-watch.ts) |
| Editor | One Monaco model per project file | Hundreds of models built on the paint thread | [packages/client/language-tools/ts-project.ts](../../packages/client/language-tools/ts-project.ts) |
| Editor | Monaco's stock worker loaded by path | We need a bundled, type-checked worker with extra navigation methods | [packages/client/ts.worker.ts](../../packages/client/ts.worker.ts) |
| Language servers | Start servers automatically on open | It would run a fresh clone's build tooling without asking | [ADR 0006](../adr/0006-host-side-language-servers.md) |
| Language servers | Run the client in the renderer | The renderer can reload at any time and is not trusted | [ADR 0006](../adr/0006-host-side-language-servers.md) |
| Language servers | Hand-written protocol framing, or the editor-extension client library | The first mishandled partial headers; the second is tied to another editor's extension API | [ADR 0006](../adr/0006-host-side-language-servers.md) |
| Git | Run Git on every repository on each change | Seconds per save with many repositories | [Multi-repo spec](../specs/2026-10-16-multi-repo-tracking.md) |
| Git | Git's file-system monitor and untracked cache | Measured: no gain here | [Multi-repo spec](../specs/2026-10-16-multi-repo-tracking.md) |
| Review | Monaco's diff engine | Needs an editor instance, cannot run headless or in a unit test | [packages/workspace/review/review-hunks.ts](../../packages/workspace/review/review-hunks.ts) |
| Search | A synchronous walk | It holds up everything else in the process: in Electron main it froze terminal output in every window | [packages/workspace/workbench/content-search-fs.ts](../../packages/workspace/workbench/content-search-fs.ts) |
| Preview | Sanitised HTML inline in the page | Strips scripts and cannot resolve relative assets | [ADR 0005](../adr/0005-local-html-preview-scheme.md) |
| Preview | `file://` in the guest | Confinement would rest on the renderer's promise | [ADR 0005](../adr/0005-local-html-preview-scheme.md) |
| Preview | The drive as the origin | A whole disk would be one origin | [ADR 0005](../adr/0005-local-html-preview-scheme.md) |
| Plans | Ids embedded in the Markdown | The file would no longer be plain Markdown an agent can rewrite freely | [Interactive plan spec](../specs/archive/2026-09-19-interactive-plan.md) |

## Trade-offs and known limits

- On this computer, file reads are not confined to the project; only writes and content-triggered
  reads (such as images a Markdown file pulls in) are. Reads from another device are confined.
- The workbench needs the Engine. While it restarts, file, Git and language requests fail or wait.
  Desktop then reconnects and asks again for what each window shows.
- The app window itself is not OS-sandboxed; guest pages are.
- Language servers are capped at four, so a session spanning many languages evicts the least
  recently used.
- Clients share Git reads, but not folder watches: each window or remote client
  has its own set. One shared watch service is named in the
  [demand-driven resources spec](../specs/2026-11-03-demand-driven-resources.md) and not built.

Next: [7. Renderer](07-renderer.md)
