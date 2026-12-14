# 7. Renderer

[← Architecture overview](README.md) · Previous: [6. Workbench](06-workbench.md) · Next:
[8. Build, gates, testing and release](08-build-test-release.md)

The renderer is the React application in [webview/](../../webview) that draws each window.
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

The preload script [electron/preload.ts](../../electron/preload.ts) exposes one object to the
page, `window.agentDeck`. The name is historical; renaming it would touch most of the
renderer. The window runs with context isolation on and Node integration off.

```mermaid
flowchart LR
  subgraph Renderer
    C[Components and stores]
    B["webview/bridge.ts<br/>+ message bus"]
    MK["webview/mock.ts<br/>(when not hosted)"]
  end
  subgraph Preload
    P["window.agentDeck"]
  end
  subgraph Main["Electron main"]
    H["Message dispatch<br/>electron/main.ts"]
    I["invoke handlers"]
  end
  C <--> B
  B -->|"post(msg)"| P
  P -->|"'to-host'"| H
  H -->|"'to-webview'"| P
  P -->|"subscribe(cb)"| B
  C -->|"typed calls: writeFile, gitAction, lsp, fsMutate…"| P
  P -->|invoke| I
  B -. "no host present" .-> MK
```

There are three kinds of traffic:

| Kind | Shape | Used for |
|---|---|---|
| **Messages** | `post(msg)` out, `subscribe(cb)` in. Both directions are discriminated unions in [src/protocol.ts](../../src/protocol.ts) | Almost everything: state, terminal data, file content, Git updates |
| **Typed calls** | A promise-returning function per operation | Operations that need a direct result or carry large payloads: saving a file, Git actions, language-server requests, file moves |
| **Synchronous boot values** | Read once before the first render | Initial settings and platform facts, so the first frame is correct (V5) |

- **Correlated replies.** A message that needs an answer carries a `requestId`, and the reply
  echoes it. [webview/host-request.ts](../../webview/host-request.ts) wraps that as a promise
  with a timeout.
- **The message bus** ([webview/message-bus.ts](../../webview/message-bus.ts)) holds incoming
  messages until a subscriber exists and then delivers the backlog to every subscriber.
  Before it existed, whichever component subscribed first consumed the initial state.
- **The type contract.** The renderer's TypeScript project
  ([tsconfig.webview.json](../../tsconfig.webview.json)) includes only the renderer, the
  protocol and the shared types. It cannot import host code by accident.

### Without the host (V2)

When `window.agentDeck` is absent, [webview/bridge.ts](../../webview/bridge.ts) routes every
post to a fake host backed by [webview/mock.ts](../../webview/mock.ts), which mirrors the real
message shapes. The same components run unchanged. Every use of a host-only call is guarded
for `undefined`.

### The host checks everything (V1)

The renderer's requests are treated as untrusted input. The main process:

- validates every write path against the session's folders
  ([src/path-guard.ts](../../src/path-guard.ts));
- coerces settings before storing them ([src/settings.ts](../../src/settings.ts));
- parses per-window UI state before accepting it;
- blocks navigation away from the app page and denies new windows;
- locks down embedded guest pages when they attach
  ([src/webview-guard.ts](../../src/webview-guard.ts)).

## A round trip: starting a session

```mermaid
sequenceDiagram
  autonumber
  participant UI as New session dialog
  participant Br as Bridge
  participant M as Electron main
  participant S as Conduit server
  participant W as Every window

  UI->>Br: requestHost(openRepo {path, agent, Space, requestId})
  Br->>M: 'to-host'
  M->>M: Identify the sending window. Validate the path
  M->>S: sessions.create (C2)
  S-->>M: session
  M->>M: Record that this window owns the session
  M->>W: state (each window gets only its own sessions)
  M-->>Br: openRepo:result {requestId}
  Br-->>UI: promise resolves
  UI->>M: term:start (once the terminal pane has a size)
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
  owns, Spaces, launchers and settings. [webview/app.tsx](../../webview/app.tsx) holds it as
  React state and derives the rest.
- **External stores** are small module-level stores read with `useSyncExternalStore`. They
  exist for state that changes often or is read far from where it is set, such as unsaved
  flags per file ([webview/dirty-store.ts](../../webview/dirty-store.ts)), toasts
  ([webview/toast-store.ts](../../webview/toast-store.ts)), the overlay stack
  ([webview/overlay-store.ts](../../webview/overlay-store.ts)), per-tab view state
  ([webview/view-state-store.ts](../../webview/view-state-store.ts)) and review marks
  ([webview/review-marks-store.ts](../../webview/review-marks-store.ts)).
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
could overwrite a newer local edit. [src/settings-sync.ts](../../src/settings-sync.ts) gates
that with an edit counter. The split between the two kinds is in
[src/settings-mirror.ts](../../src/settings-mirror.ts) and
[webview/settings-hydration.ts](../../webview/settings-hydration.ts).

Settings reach the page as attributes and CSS variables on the root element
([webview/settings.tsx](../../webview/settings.tsx)).

### Several windows (V4)

The main process is the single owner of "which window shows which session"
([src/window-registry.ts](../../src/window-registry.ts)). On every change it sends each window
its own filtered `state`. Moving a session to another window, or dragging its tab out, changes
the owner without restarting the terminal. When a window closes, its sessions move to another
window ([electron/window-session-close.ts](../../electron/window-session-close.ts)).

The main process also tracks which sessions each window currently has on screen
([src/window-presence.ts](../../src/window-presence.ts)). Two things use it: file watching and
Git run only for visible sessions, and the permission system can require that the calling
agent's session is on screen.

## Layout

```mermaid
flowchart TB
  App["App — webview/app.tsx"] --> Top["TopBar — window controls, Space, search"]
  App --> WB["Workbench — three regions in a user-chosen order"]
  WB --> SB["Sidebar<br/>Spaces, agent tree with state"]
  WB --> CP["Center pane"]
  WB --> RP["Right pane<br/>Needs you · Messages · Changes · Files"]
  CP --> EG["Editor groups (up to two, split)"]
  EG --> TP["Terminal pane, one per session"]
  EG --> DV["Document tabs: editor, Markdown, PDF, image, HTML"]
  EG --> RV["Review, Git history, web tab, request tab, remote views"]
  CP --> SBar["Status bar — Needs you count, Away, branch"]
  App --> OV["Overlays: New session, Settings, command palette,<br/>Board, Canvas, dialogs, toasts"]
```

| Region | Component |
|---|---|
| Top bar | [webview/components/top-bar.tsx](../../webview/components/top-bar.tsx) |
| Sidebar | [webview/components/sidebar.tsx](../../webview/components/sidebar.tsx) |
| Center | [webview/components/center-pane.tsx](../../webview/components/center-pane.tsx), [editor-groups.tsx](../../webview/components/editor-groups.tsx) |
| Terminal | [webview/components/terminal-pane.tsx](../../webview/components/terminal-pane.tsx) |
| Right pane | [webview/components/right-pane.tsx](../../webview/components/right-pane.tsx) |
| Settings | [webview/components/settings-page.tsx](../../webview/components/settings-page.tsx) |
| Overlays | [webview/components/modal-layer.tsx](../../webview/components/modal-layer.tsx) |

- **Terminals stay mounted.** The center pane renders a terminal for every running session in
  the window and hides the ones not selected, so output is never missed and switching is
  instant (V3). GPU contexts are rationed; see [2. Terminal data path](02-terminal.md).
- **Region order is a setting** ([src/layout.ts](../../src/layout.ts)).
- **Overlays are one stack.** [src/overlay-stack.ts](../../src/overlay-stack.ts) orders them,
  and one capture-phase Escape handler closes the top one. Layers use named z-index tokens
  and never ad hoc numbers.
- **Each center view has an error boundary**
  ([webview/components/error-boundary.tsx](../../webview/components/error-boundary.tsx)), so
  a viewer crash does not take the terminals with it.

## Themes

- **Three themes:** Aero, Aero Dark and Neon, registered in
  [webview/themes.ts](../../webview/themes.ts). Conduit does not follow the operating
  system's light or dark setting.
- **Tokens.** All styling is CSS custom properties in
  [webview/styles.css](../../webview/styles.css). A theme sets colour, shape and material.
  Density sets spacing and size. The two never mix, and a test enforces it.
- **First frame (V5).** The window is created with the theme's background colour
  ([src/theme-ground.ts](../../src/theme-ground.ts)), and the preload reads settings
  synchronously before React renders.
- **Embedded surfaces follow.** The terminal, the editor and diagrams read their colours from
  the computed CSS variables ([webview/xterm-theme.ts](../../webview/xterm-theme.ts),
  [webview/monaco-theme.ts](../../webview/monaco-theme.ts),
  [webview/mermaid-theme.ts](../../webview/mermaid-theme.ts)).
- **Guards.** [test/unit/theme-tokens.test.ts](../../test/unit/theme-tokens.test.ts) checks a
  contrast matrix for each theme. [test/unit/drag-region.test.ts](../../test/unit/drag-region.test.ts)
  checks that anything laid over the title bar opts out of window dragging, which no
  end-to-end test can see.

## Alternatives we rejected

| Alternative | Why not | Recorded in |
|---|---|---|
| Let the renderer keep its own copy of session state and patch it | Windows drift apart. One snapshot from the host is always right | [Multi-window spec](../specs/archive/2026-06-19-multi-window.md) |
| Fetch initial settings asynchronously | The promise resolves one frame too late and the wrong theme flashes | [electron/preload.ts](../../electron/preload.ts) |
| Deliver buffered messages to the first subscriber only | The first subscriber swallowed the initial state and others never saw it | [webview/message-bus.ts](../../webview/message-bus.ts) |
| Trust every settings echo from the host | A late echo undid the user's newest edit | [src/settings-sync.ts](../../src/settings-sync.ts) |
| A state-management library | Not needed so far: one snapshot plus a handful of small stores. No decision record exists; this is how the code grew | — |
| Unmount hidden terminals | The stream is cut and switching back needs a replay | [webview/terminal-pane-mounts.ts](../../webview/terminal-pane-mounts.ts) |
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
