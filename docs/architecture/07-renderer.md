# 7. Renderer

[← Architecture overview](README.md) · Previous: [6. Workbench](06-workbench.md) · Next:
[8. Build, gates, testing and release](08-build-test-release.md)

The renderer is the React application in [packages/client/](../../packages/client). The same code
draws a Desktop window and a browser tab. It holds no project data of its own: it asks the Engine
of the machine that owns a session, and draws the answers. This page covers how requests reach an
Engine, where state lives, how several windows stay consistent, the layout, and theming.

| | Desktop | Browser |
|---|---|---|
| Entry | [packages/client/index.tsx](../../packages/client/index.tsx) | [apps/web/index.tsx](../../apps/web/index.tsx) |
| This computer | Its own Engine, through Electron main. No Cloud needed | Not special: every machine is reached the same way |
| Other machines | Through Electron main and the relay | Through the relay, from the page |
| Opens in | The Editor | The Dashboard |
| Only here | Several windows, native menus and drag and drop, web tabs in a guest page | Sign-in lock, previews in a frame on a separate origin |

What the screens are for and how they look are in [docs/UX.md](../UX.md) and
[docs/UI.md](../UI.md). This page is about structure.

## Requirements

| # | Requirement | Why |
|---|---|---|
| V1 | The renderer is never load-bearing for security | It renders web content and agent-written files, and it can be reloaded at any time (R5) |
| V2 | It runs with no Engine and no Electron | Visual tests and design work render the real UI in a plain browser with mock data |
| V3 | Many terminals mounted at once, with hidden ones still receiving output | 5 to 20 agents per window |
| V4 | Several windows, each showing a subset of sessions, always consistent | The owner works across two screens |
| V5 | The first frame is already in the theme's colours | A flash of the wrong colour on every launch is the first thing anyone sees |
| V6 | A theme is one entry and one stylesheet. No component names a theme | A theme can be added or removed without touching components ([ADR 0010](../adr/0010-theme-system.md)) |

## The bridge

Every request about a session, a terminal or a file leaves the renderer through
[packages/client/bridge.ts](../../packages/client/bridge.ts). It looks at which machine the request
is about ([packages/client/host/router.ts](../../packages/client/host/router.ts)) and sends it there:

```mermaid
flowchart TB
  C["Components and stores"] --> B["packages/client/bridge.ts<br/>which machine is this about?"]
  B -->|"this computer (Desktop)"| P["window.agentDeck<br/>from the preload script"]
  B -->|"another machine"| T["Machine transport<br/>packages/client/host/transport.ts"]
  B -.->|"no host at all"| MK["Fake shell<br/>packages/client/host/fake-shell.ts"]
  P --> M["Electron main"]
  M -->|"forwards files, Git, search,<br/>language servers, sessions"| E["Engine on this computer"]
  T -->|"Desktop"| M
  T -->|"browser"| RL["Cloud relay"]
  M --> RL
  RL --> E2["Engine on that machine"]
```

The list of machines and people that the Dashboard shows comes from the Cloud instead, through
[packages/client/host/network-store.ts](../../packages/client/host/network-store.ts).

Answers and events come back the same way. Terminal output on this computer is the exception: it
goes from `hc` to Electron main to the window, past the Engine.

In Desktop, the preload script [apps/desktop/preload/index.ts](../../apps/desktop/preload/index.ts)
exposes one object to the page, `window.agentDeck`. The name is historical; renaming it would touch
most of the renderer. The window runs with context isolation on and Node integration off. Electron
main answers only what belongs to the window or the operating system, such as window controls,
pickers, the clipboard and UI settings. It forwards the rest. Below, "the host" means the two
together: Electron main and the Engine behind it.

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

With no `window.agentDeck` and no browser shell installed, the bridge sends every post to a
[fake shell](../../packages/client/host/fake-shell.ts) backed by
[packages/client/mock.ts](../../packages/client/mock.ts), which mirrors the real message shapes. The
same components run unchanged. A browser tab has no `window.agentDeck` either, so every use of a
Desktop-only call is guarded for `undefined`.

### The host checks everything (V1)

The renderer's requests are treated as untrusted input. Two processes check them.

The Engine:

- validates every write path against the project folders
  ([packages/workspace/files/path-guard.ts](../../packages/workspace/files/path-guard.ts));
- checks what a client on another device may see and do, on every request
  ([apps/engine/workbench/reach.ts](../../apps/engine/workbench/reach.ts));
- decides which file an HTML preview may load
  ([apps/engine/workbench/preview/confine.ts](../../apps/engine/workbench/preview/confine.ts)).

Electron main:

- coerces settings before storing them ([packages/workspace/settings.ts](../../packages/workspace/settings.ts));
- parses per-window UI state before accepting it;
- blocks navigation away from the app page and denies new windows;
- locks down embedded guest pages when they attach
  ([apps/desktop/main/workbench/webview-guard.ts](../../apps/desktop/main/workbench/webview-guard.ts)).

## A round trip: starting a session

This is a session on the same computer as the window.

```mermaid
sequenceDiagram
  autonumber
  participant U as New session dialog
  participant M as Electron main
  participant S as Engine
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
  subgraph Server["Engine — authoritative"]
    SS["Sessions, Spaces, launchers,<br/>attention, requests, policy, timers,<br/>server settings"]
    WB["Files, repository state,<br/>search, language servers"]
  end
  subgraph Main["Electron main — authoritative for the windows"]
    MS["Which window owns which session<br/>UI settings (settings.json)"]
  end
  subgraph R["Renderer — a projection"]
    ST["state snapshot<br/>(React state in App)"]
    XS["External stores<br/>(useSyncExternalStore)"]
    LC["Local UI state<br/>(open tabs, scroll, selection)"]
  end
  SS -->|"events (C2)"| MS
  MS -->|"state, filtered per window"| ST
  WB -->|"repoDelta, fileContent, …<br/>passed on by Electron main"| ST
  WB -->|"review marks"| XS
  WB -->|"repositories of each session"| MS
  ST --> LC
```

The diagram shows Desktop and its own Engine. Another machine's Engine sends the same messages
through the relay, and the bridge marks them with that machine's id. In a browser there is no
Electron main: UI settings are in the browser's own storage.

- **One snapshot.** Electron main sends a `state` message containing the sessions this window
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
| UI settings: theme, fonts, layout, editor options | `settings.json`, or browser storage | The app | The whole object, debounced |
| Server settings: restore, auto-resume, notices | `server-settings.json` | The Engine | A patch per key, at once |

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
([apps/desktop/main/workbench/window-presence.ts](../../apps/desktop/main/workbench/window-presence.ts)). It reports them to the
Engine, where the permission system can require that the calling agent's session is on screen. Each
client also tells the workbench what it shows, so folders are watched only for visible sessions.

## Layout

The app has two views, the **Editor** and the **Dashboard**. The switch between them and the
Dashboard itself appear once you are signed in. Settings opens over either view.

```mermaid
flowchart TB
  App["App — packages/client/app.tsx"] --> Top["App bar<br/>back and forward, location, search, view switch,<br/>needs-you bell, account, window controls"]
  App --> WB["Editor — three regions in a user-chosen order"]
  App --> DB["Dashboard<br/>Agents · Machines · People · Library"]
  App --> OV["Overlays: Settings, New session, command palette,<br/>dialogs, toasts"]
  WB --> SB["Sidebar<br/>Spaces, agent tree with state"]
  WB --> CP["Center pane"]
  WB --> RP["Right pane<br/>Messages · Changes · Files"]
  CP --> EG["Editor groups (up to two, split)"]
  CP --> SBar["Bottom bar<br/>machine, branch, worktree"]
  EG --> TP["Terminal pane, one per session"]
  EG --> DV["Document tabs: editor, Markdown, PDF, image, HTML"]
  EG --> RV["Review, Git history, web tab, request tab"]
```

| Region | Component |
|---|---|
| App bar | [packages/client/shell/app-bar.tsx](../../packages/client/shell/app-bar.tsx) |
| Needs-you bell | [packages/client/attention/needs-you.tsx](../../packages/client/attention/needs-you.tsx) |
| Sidebar | [packages/client/sessions/sidebar.tsx](../../packages/client/sessions/sidebar.tsx) |
| Center | [packages/client/shell/center-pane.tsx](../../packages/client/shell/center-pane.tsx), [editor-groups.tsx](../../packages/client/editor/editor-groups.tsx) |
| Terminal | [packages/client/terminal/terminal-pane.tsx](../../packages/client/terminal/terminal-pane.tsx) |
| Bottom bar | [packages/client/shell/bottom-bar.tsx](../../packages/client/shell/bottom-bar.tsx) |
| Right pane | [packages/client/shell/right-pane.tsx](../../packages/client/shell/right-pane.tsx) |
| Dashboard | [packages/client/shell/dashboard-frame.tsx](../../packages/client/shell/dashboard-frame.tsx), [sections.tsx](../../packages/client/dashboard/sections.tsx) |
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

- **One theme, Liquid Night**, which is dark and has a choice of accent colour. Themes are
  registered in [packages/workspace/themes/registry.ts](../../packages/workspace/themes/registry.ts),
  as data that Electron main and the build scripts can read too. The rules, and how to add a theme,
  are in [ADR 0010](../adr/0010-theme-system.md).
- **Tokens.** All styling reads CSS custom properties. Shape and type are in
  [themes/liquid/shape.css](../../packages/client/themes/liquid/shape.css), shared by the themes of
  one family. Colour, shadow and wash are in
  [themes/liquid-night/theme.css](../../packages/client/themes/liquid-night/theme.css). Tokens every
  theme shares, density among them, are in [packages/client/styles.css](../../packages/client/styles.css).
  A theme never sets spacing or size, and a test enforces it.
- **First frame (V5).** The window is created with the theme's `ground` colour from the registry
  ([apps/desktop/main/main.ts](../../apps/desktop/main/main.ts)), and the preload reads settings
  synchronously before React renders.
- **Embedded surfaces follow.** The terminal, the editor and diagrams read their colours from
  the computed CSS variables ([packages/client/terminal/xterm-theme.ts](../../packages/client/terminal/xterm-theme.ts),
  [packages/client/monaco/monaco-theme.ts](../../packages/client/monaco/monaco-theme.ts),
  [packages/client/diagrams/mermaid-theme.ts](../../packages/client/diagrams/mermaid-theme.ts)).
- **Guards.** [packages/client/appearance/theme-tokens.test.ts](../../packages/client/appearance/theme-tokens.test.ts) checks a
  contrast matrix for each theme and colour option. [packages/client/workbench/drag-region.test.ts](../../packages/client/workbench/drag-region.test.ts)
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
| Follow the OS light or dark setting | There is one theme, and it is dark. A light counterpart is expected but not built | [ADR 0010](../adr/0010-theme-system.md) |
| A native UI toolkit | Would mean rebuilding the editor, web views and terminal rendering | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |

## Trade-offs and known limits

- **`app.tsx` is very large.** It holds most renderer state and the message handling. This is
  the main structural debt in the renderer.
- **One main stylesheet**, `styles.css`, of roughly fifteen thousand lines. Newer components have a
  small stylesheet beside them. Tokens and tests keep it consistent, but it is slow to navigate.
- **The bridge is still named `agentDeck`.**
- **Settings does not expose which section is selected to assistive technology.**

Next: [8. Build, gates, testing and release](08-build-test-release.md)
