# 7. Renderer

[← Architecture overview](README.md) · Previous: [6. Workbench](06-workbench.md) · Next:
[8. Build, gates, testing and release](08-build-test-release.md)

The renderer is the React application in [packages/client/](../../packages/client) that draws each window.
This page covers its contract with the Electron main process, where state lives, how several
windows stay consistent, the layout, and theming.

What the screens are for and how they look are in [docs/UX.md](../UX.md) and
[docs/UI.md](../UI.md). This page is about structure.

## Requirements

| # | Requirement | Why |
|---|---|---|
| V1 | The renderer is never load-bearing for security | It renders web content and agent-written files, and it can be reloaded at any time (R5) |
| V2 | It runs without the host | Visual tests and design work render the real UI in a plain browser with mock data |
| V3 | Many terminals mounted at once, with hidden ones still receiving output | 5 to 20 agents per window |
| V4 | Several windows, each showing a subset of sessions, always consistent | The owner works across two screens |
| V5 | The first frame is already in the user's theme | A flash of the wrong theme on every launch is the first thing anyone sees |
| V6 | Three themes with different shapes and materials, not only colours | See [docs/UI.md](../UI.md) |

## The bridge

The preload script [apps/desktop/preload/index.ts](../../apps/desktop/preload/index.ts) exposes one object to the
page, `window.agentDeck`. The name is historical; renaming it would touch most of the
renderer. The window runs with context isolation on and Node integration off.

```mermaid
flowchart TB
  C["Components and stores"] --> B["packages/client/bridge.ts<br/>and the message bus"]
  B -->|"hosted"| P["window.agentDeck<br/>from the preload script"]
  B -.->|"not hosted"| MK["Fake host<br/>packages/client/mock.ts"]
  P <-->|"messages: post and subscribe"| H["Message dispatch<br/>in Electron main"]
  P -->|"typed calls: writeFile,<br/>gitAction, lsp, fsMutate"| I["Call handlers<br/>in Electron main"]
```

There are three kinds of traffic:

| Kind | Shape | Used for |
|---|---|---|
| **Messages** | `post(msg)` out, `subscribe(cb)` in. Both directions are discriminated unions in [packages/workspace/protocol.ts](../../packages/workspace/protocol.ts) | Almost everything: state, terminal data, file content, Git updates |
| **Typed calls** | A promise-returning function per operation | Operations that need a direct result or carry large payloads: saving a file, Git actions, language-server requests, file moves |
| **Synchronous boot values** | Read once before the first render | Initial settings and platform facts, so the first frame is correct (V5) |

- **Correlated replies.** A message that needs an answer carries a `requestId`, and the reply
  echoes it. [packages/client/host-request.ts](../../packages/client/host-request.ts) wraps that as a promise
  with a timeout.
- **The message bus** ([packages/client/messages/message-bus.ts](../../packages/client/messages/message-bus.ts)) holds incoming
  messages until a subscriber exists and then delivers the backlog to every subscriber.
  Before it existed, whichever component subscribed first consumed the initial state.
- **The type contract.** The renderer's TypeScript project
  ([tsconfig.webview.json](../../tsconfig.webview.json)) includes only the renderer, the
  protocol and the shared types. It cannot import host code by accident.

### Without the host (V2)

When `window.agentDeck` is absent, [packages/client/bridge.ts](../../packages/client/bridge.ts) routes every
post to a fake host backed by [packages/client/mock.ts](../../packages/client/mock.ts), which mirrors the real
message shapes. The same components run unchanged. Every use of a host-only call is guarded
for `undefined`.

### The host checks everything (V1)

The renderer's requests are treated as untrusted input. The main process:

- validates every write path against the session's folders
  ([packages/workspace/files/path-guard.ts](../../packages/workspace/files/path-guard.ts));
- coerces settings before storing them ([packages/workspace/settings.ts](../../packages/workspace/settings.ts));
- parses per-window UI state before accepting it;
- blocks navigation away from the app page and denies new windows;
- locks down embedded guest pages when they attach
  ([apps/desktop/main/workbench/webview-guard.ts](../../apps/desktop/main/workbench/webview-guard.ts)).

## A round trip: starting a session

```mermaid
sequenceDiagram
  autonumber
  participant U as New session dialog
  participant M as Electron main
  participant S as Conduit server
  participant W as Every window
  U->>M: openRepo (path, agent, Space, requestId)
  Note over M: Identify the sending window.<br/>Validate the path
  M->>S: sessions.create
  S-->>M: session
  Note over M: Record which window owns it
  M->>W: state, each window its own sessions
  M-->>U: openRepo:result (requestId)
  U->>M: term:start, once the pane has a size
```

The dialog does not add the session to its own state. It waits for the host's `state` message
like every other window does. That is the pattern throughout.

## State

```mermaid
flowchart TB
  subgraph Server["Conduit server — authoritative"]
    SS["Sessions, Spaces, launchers,<br/>attention, requests, policy, timers,<br/>server settings"]
  end
  subgraph Main["Electron main — authoritative"]
    MS["Which window owns which session<br/>UI settings (settings.json)<br/>Repository state, file content"]
  end
  subgraph R["Renderer — a projection"]
    ST["state snapshot<br/>(React state in App)"]
    XS["External stores<br/>(useSyncExternalStore)"]
    LC["Local UI state<br/>(open tabs, scroll, selection)"]
  end
  SS -->|"events (C2)"| MS
  MS -->|"state, repoDelta, fileContent, …"| ST
  MS --> XS
  ST --> LC
```

- **One snapshot.** The host sends a `state` message containing the sessions this window
  owns, Spaces, launchers and settings. [packages/client/app.tsx](../../packages/client/app.tsx) holds it as
  React state and derives the rest.
- **External stores** are small module-level stores read with `useSyncExternalStore`. They
  exist for state that changes often or is read far from where it is set, such as unsaved
  flags per file ([packages/client/editor/dirty-store.ts](../../packages/client/editor/dirty-store.ts)), toasts
  ([packages/client/overlays/toast-store.ts](../../packages/client/overlays/toast-store.ts)), the overlay stack
  ([packages/client/overlays/overlay-store.ts](../../packages/client/overlays/overlay-store.ts)), per-tab view state
  ([packages/client/view-state-store.ts](../../packages/client/view-state-store.ts)) and review marks
  ([packages/client/review/review-marks-store.ts](../../packages/client/review/review-marks-store.ts)).
- **Stores fed by the host wait for their first load** before allowing edits, so a slow
  start cannot overwrite saved data with an empty default.

### Settings

Settings are split by who acts on them.

| Kind | Stored in | Written by | Sent as |
|---|---|---|---|
| UI settings: theme, fonts, layout, editor options | `settings.json` | The app | The whole object, debounced |
| Server settings: restore, auto-resume, notices | `server-settings.json` | The server | A patch per key, at once |

An edit applies immediately in the window that made it, then goes to the host, which persists
it and sends `state` to every window. Because every `state` echoes settings, a late echo
could overwrite a newer local edit. [packages/client/settings/settings-sync.ts](../../packages/client/settings/settings-sync.ts) gates
that with an edit counter. The split between the two kinds is in
[packages/workspace/workbench/settings-mirror.ts](../../packages/workspace/workbench/settings-mirror.ts) and
[packages/client/settings/settings-hydration.ts](../../packages/client/settings/settings-hydration.ts).

Settings reach the page as attributes and CSS variables on the root element
([packages/client/settings/settings.tsx](../../packages/client/settings/settings.tsx)).

### Several windows (V4)

The main process is the single owner of "which window shows which session"
([packages/workspace/workbench/window-registry.ts](../../packages/workspace/workbench/window-registry.ts)). On every change it sends each window
its own filtered `state`. Moving a session to another window, or dragging its tab out, changes
the owner without restarting the terminal. When a window closes, its sessions move to another
window ([apps/desktop/main/shell/window-session-close.ts](../../apps/desktop/main/shell/window-session-close.ts)).

The main process also tracks which sessions each window currently has on screen
([apps/desktop/main/workbench/window-presence.ts](../../apps/desktop/main/workbench/window-presence.ts)). Two things use it: file watching and
Git run only for visible sessions, and the permission system can require that the calling
agent's session is on screen.

## Layout

```mermaid
flowchart TB
  App["App — packages/client/app.tsx"] --> Top["TopBar — window controls, Space, search"]
  App --> WB["Workbench — three regions in a user-chosen order"]
  WB --> SB["Sidebar<br/>Spaces, agent tree with state"]
  WB --> CP["Center pane"]
  WB --> RP["Right pane<br/>Needs you · Messages · Changes · Files"]
  CP --> EG["Editor groups (up to two, split)"]
  EG --> TP["Terminal pane, one per session"]
  EG --> DV["Document tabs: editor, Markdown, PDF, image, HTML"]
  EG --> RV["Review, Git history, web tab, request tab, remote views"]
  CP --> SBar["Status bar — Needs you count, Away, branch"]
  App --> OV["Overlays: New session, Settings, command palette,<br/>dialogs, toasts"]
```

| Region | Component |
|---|---|
| Top bar | [packages/client/shell/top-bar.tsx](../../packages/client/shell/top-bar.tsx) |
| Sidebar | [packages/client/sessions/sidebar.tsx](../../packages/client/sessions/sidebar.tsx) |
| Center | [packages/client/shell/center-pane.tsx](../../packages/client/shell/center-pane.tsx), [editor-groups.tsx](../../packages/client/editor/editor-groups.tsx) |
| Terminal | [packages/client/terminal/terminal-pane.tsx](../../packages/client/terminal/terminal-pane.tsx) |
| Right pane | [packages/client/shell/right-pane.tsx](../../packages/client/shell/right-pane.tsx) |
| Settings | [packages/client/settings/settings-page.tsx](../../packages/client/settings/settings-page.tsx) |
| Overlays | [packages/client/components/modal-layer.tsx](../../packages/client/components/modal-layer.tsx) |

- **Terminals stay mounted.** The center pane renders a terminal for every running session in
  the window and hides the ones not selected, so output is never missed and switching is
  instant (V3). GPU contexts are rationed; see [2. Terminal data path](02-terminal.md).
- **Region order is a setting** ([packages/workspace/layout.ts](../../packages/workspace/layout.ts)).
- **Overlays are one stack.** [packages/client/workbench/overlay-stack.ts](../../packages/client/workbench/overlay-stack.ts) orders them,
  and one capture-phase Escape handler closes the top one. Layers use named z-index tokens
  and never ad hoc numbers.
- **Each center view has an error boundary**
  ([packages/client/components/error-boundary.tsx](../../packages/client/components/error-boundary.tsx)), so
  a viewer crash does not take the terminals with it.

## Themes

- **Three themes:** Aero, Aero Dark and Neon, registered in
  [packages/client/appearance/themes.ts](../../packages/client/appearance/themes.ts). Conduit does not follow the operating
  system's light or dark setting.
- **Tokens.** All styling is CSS custom properties in
  [packages/client/styles.css](../../packages/client/styles.css). A theme sets colour, shape and material.
  Density sets spacing and size. The two never mix, and a test enforces it.
- **First frame (V5).** The window is created with the theme's background colour
  ([apps/desktop/main/workbench/theme-ground.ts](../../apps/desktop/main/workbench/theme-ground.ts)), and the preload reads settings
  synchronously before React renders.
- **Embedded surfaces follow.** The terminal, the editor and diagrams read their colours from
  the computed CSS variables ([packages/client/terminal/xterm-theme.ts](../../packages/client/terminal/xterm-theme.ts),
  [packages/client/monaco/monaco-theme.ts](../../packages/client/monaco/monaco-theme.ts),
  [packages/client/diagrams/mermaid-theme.ts](../../packages/client/diagrams/mermaid-theme.ts)).
- **Guards.** [packages/client/appearance/theme-tokens.test.ts](../../packages/client/appearance/theme-tokens.test.ts) checks a
  contrast matrix for each theme. [packages/client/workbench/drag-region.test.ts](../../packages/client/workbench/drag-region.test.ts)
  checks that anything laid over the title bar opts out of window dragging, which no
  end-to-end test can see.

## Alternatives we rejected

| Alternative | Why not | Recorded in |
|---|---|---|
| Let the renderer keep its own copy of session state and patch it | Windows drift apart. One snapshot from the host is always right | [Multi-window spec](../specs/archive/2026-06-19-multi-window.md) |
| Fetch initial settings asynchronously | The promise resolves one frame too late and the wrong theme flashes | [apps/desktop/preload/index.ts](../../apps/desktop/preload/index.ts) |
| Deliver buffered messages to the first subscriber only | The first subscriber swallowed the initial state and others never saw it | [packages/client/messages/message-bus.ts](../../packages/client/messages/message-bus.ts) |
| Trust every settings echo from the host | A late echo undid the user's newest edit | [packages/client/settings/settings-sync.ts](../../packages/client/settings/settings-sync.ts) |
| A state-management library | Not needed so far: one snapshot plus a handful of small stores. No decision record exists; this is how the code grew | — |
| Unmount hidden terminals | The stream is cut and switching back needs a replay | [packages/client/terminal/terminal-pane-mounts.ts](../../packages/client/terminal/terminal-pane-mounts.ts) |
| Follow the OS light or dark setting | The themes are distinct designs, not a light and dark pair | [docs/UI.md](../UI.md) |
| A native UI toolkit | Would mean rebuilding the editor, web views and terminal rendering | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |

## Trade-offs and known limits

- **`app.tsx` is very large.** It holds most renderer state and the message handling. This is
  the main structural debt in the renderer.
- **One stylesheet** of roughly nineteen thousand lines. Tokens and tests keep it consistent,
  but it is slow to navigate.
- **The bridge is still named `agentDeck`.**
- **Settings does not expose which section is selected to assistive technology.** This is
  listed under known gaps in [docs/UI.md](../UI.md).

Next: [8. Build, gates, testing and release](08-build-test-release.md)
