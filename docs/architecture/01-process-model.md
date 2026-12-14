# 1. Process model

[← Architecture overview](README.md) · Next: [2. Terminal data path](02-terminal.md)

Conduit is three programs with three lifetimes: the app you see, a background server, and a
terminal runtime. This page explains why, what each one owns, how they find and trust each
other, and what happens when any of them stops.

The decision record is
[ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md). Its detailed design is
the archived
[three-process architecture spec](../specs/archive/2026-11-01-three-process-architecture.md).

## Requirements

| # | Requirement | Why |
|---|---|---|
| P1 | Agents survive app quit, app crash, app update and a server restart | Before the split, every quit ended every agent. An update could cost hours of unattended work |
| P2 | The agents' message bus and identity survive with them | A surviving agent whose `conduit` tools fail, or which comes back as a stranger, is not much use |
| P3 | Updating must not lock or kill a running process | Installers replace the install folder. Nothing long-lived may run from it |
| P4 | Policy can change every release without touching terminals | The permission system changes often; the terminal layer should change rarely |
| P5 | One instance per user profile, with no port and no network listener | Development and installed builds must not cross, and nothing should be reachable off the machine |
| P6 | Recovery never guesses | A timeout or silence must not be read as "the agent died" |

What is explicitly not promised: nothing survives a reboot. Terminals are not kept across a
restart of the machine. Sessions come back as stale, with their scrollback, and can be
relaunched.

## The processes

```mermaid
flowchart TB
  subgraph App["Electron app"]
    Main["Main process<br/>electron/main.ts"]
    Rend["Renderer(s)"]
  end
  subgraph Holder["conduit-hc: holder + core"]
    PTYs["Agent PTYs"]
    SupT["Supervisor, run as a terminal"]
  end
  Sup["Supervisor<br/>server/supervise.ts"]
  Srv["Conduit server<br/>server/main.ts"]
  Tray["Tray helper (Windows)<br/>native/tray"]

  Main --- Rend
  SupT --- Sup
  Sup -->|"child process + IPC,<br/>exit code is the protocol"| Srv
  Sup -->|stdio, JSON lines| Tray
  Main <-->|C2| Srv
  Main -.->|"C3 control, C5 observe"| Holder
  Srv <-->|C3| Holder
```

| Process | Entry | Owns | Must never |
|---|---|---|---|
| **Electron app** | [electron/main.ts](../../electron/main.ts) | Windows, the editor and language servers, Git and file views, UI settings, OS notifications, the updater | Write to a terminal, or stop the background service unless the user asked |
| **Supervisor** | [server/supervise.ts](../../server/supervise.ts) | One job: keep the server running, with backoff. On Windows it also hosts the tray helper | Hold any state |
| **Conduit server** | [server/main.ts](../../server/main.ts) | Sessions, launchers, Spaces, attention, the MCP host, policy, timers, links, scrollback, server settings. The only writer to any terminal | Restart itself. The supervisor does that |
| **Terminal runtime (`hc`)** | Pinned binary, see [build/runtime-pins.json](../../build/runtime-pins.json) | Every PTY and a screen model for each | Know anything about agents or policy |
| **Tray helper** | [native/tray](../../native/tray) | The Windows tray icon and its menu | Run on other platforms |

Three details make this work:

- **The supervisor runs inside `hc`.** It is started as a terminal in Conduit's own `hc`
  session ([server/lifecycle/hc-supervisor.ts](../../server/lifecycle/hc-supervisor.ts)). On
  Windows, ending the app from Task Manager kills the app's process tree. A supervisor that
  was the app's child would die with it. A terminal held by `hc` does not.
- **The server runs on a bundled Node, from the user-data folder.** On first start of a new
  version, [server/runtime-dir/prepare.ts](../../server/runtime-dir/prepare.ts) copies Node,
  the server bundle, `hc` and the MCP shim into a versioned folder under user data. The
  installer can then replace the install folder while the old server is still running (P3).
  [server/runtime-dir/gc.ts](../../server/runtime-dir/gc.ts) keeps the two newest versions.
- **The server is assembled from ports.** [server/compose.ts](../../server/compose.ts) is the
  RPC gate and [server/services.ts](../../server/services.ts) wires the parts together
  through the interfaces in [src/contracts/server-ports.ts](../../src/contracts/server-ports.ts).
  The same server runs headless on a remote machine (see [5. Links](05-links.md)).

## Channels

Each channel has a contract module. The names C2, C3 and C5 come from the ADR and are used in
code comments.

| Channel | Between | Transport | Framing | Contract |
|---|---|---|---|---|
| **C2** | App ↔ server | Named pipe on Windows, Unix socket elsewhere, named per user-data folder | JSON-RPC 2.0, one message per line | [src/contracts/server-protocol.ts](../../src/contracts/server-protocol.ts) |
| **C3** | App ↔ `hc`, server ↔ `hc` | `hc`'s own pipe or socket | JSON-RPC inside 9-byte binary frames | [src/contracts/hc.ts](../../src/contracts/hc.ts), [src/contracts/frames.ts](../../src/contracts/frames.ts) |
| **C5** | App → `hc` | Same connection as C3 | An attach in observe mode | [src/contracts/terminal-link.ts](../../src/contracts/terminal-link.ts) |
| Supervisor ↔ server | Parent and child | Node IPC, plus exit codes | — | [src/contracts/session-identity.ts](../../src/contracts/session-identity.ts) |
| Supervisor ↔ tray | Parent and child | stdio, JSON lines | — | [src/contracts/tray-protocol.ts](../../src/contracts/tray-protocol.ts) |
| Agent CLI ↔ server | MCP shim | Local socket | See [4. Conduit MCP](04-conduit-mcp.md) | [src/contracts/shim-protocol.ts](../../src/contracts/shim-protocol.ts) |

Pipe and socket names are derived from the user-data path in
[src/instance-names.ts](../../src/instance-names.ts), so a development build and an installed
build never share a server (P5).

### C2 in detail

- **Requests and events.** The app sends requests. The server pushes events, each with a
  sequence number. On connect, `events.subscribe` returns a full snapshot and the sequence it
  is valid for; the client drops anything older. If the server has to drop events for a slow
  client, it sends `missed` and the client resubscribes. The client is
  [electron/server-client.ts](../../electron/server-client.ts) and the server side is
  [server/transport/pipe.ts](../../server/transport/pipe.ts).
- **The pipe is the lock.** The server binds the pipe first. Losing the bind means another
  server is already running, and the newcomer exits cleanly. There is no lock file.
- **Authentication.** At every start the server writes a fresh random secret to a file in
  user data that only the user can read ([server/lifecycle/server-secret.ts](../../server/lifecycle/server-secret.ts)).
  The app reads it on each connect and presents it in `hello`. The server compares it in
  constant time ([src/server-secret.ts](../../src/server-secret.ts)) and refuses every other
  method until then. `hello` itself still answers with the version, so an app of a different
  version can learn which side is newer.
- **Version order.** `hello` exchanges a protocol generation and a version. The newer side
  wins: a newer app restarts an older server; an older app never restarts a newer server and
  instead offers to stop everything.
- **Failure replies.** While the server is unreachable,
  [electron/server-calls.ts](../../electron/server-calls.ts) answers calls with a typed
  failure instead of hanging, and the window shows a banner.

### Why the app talks to `hc` directly

Terminal output goes from `hc` straight to the app. It does not pass through the server. That
keeps the hot path short, and it means the terminal keeps painting while the server restarts.
The app attaches in observe mode, which cannot write. All input goes app → server → `hc`. The
reasons are in [2. Terminal data path](02-terminal.md).

## Lifecycles

The app's view of the service is a state machine in
[electron/server-lifecycle.ts](../../electron/server-lifecycle.ts).

### Cold start

```mermaid
sequenceDiagram
  autonumber
  participant App as Electron main
  participant HC as conduit-hc
  participant Sup as Supervisor
  participant Srv as Server

  App->>App: Single-instance lock
  App->>App: Copy the runtime into user data if this version is new
  App->>HC: Is a supervisor terminal already running?
  alt none
    App->>HC: Start the core, then run the supervisor as a terminal
    HC->>Sup: spawn
    Sup->>Srv: spawn (bundled Node)
    Srv->>Srv: Bind the pipe (the lock), write the secret
    Srv->>Srv: Load state files, compose services
    Srv->>HC: Connect, subscribe, reconcile sessions with live terminals
  end
  App->>Srv: hello (secret, version)
  Srv-->>App: version order
  App->>Srv: events.subscribe
  Srv-->>App: snapshot
  App->>HC: Attach observers for the panes on screen
```

If `hc` cannot start the supervisor, the app falls back to starting it as a detached process.
That path loses the protection against a tree kill but keeps the app usable.

### What survives what

| Event | Agents | Message bus | What the user sees |
|---|---|---|---|
| App quit, crash or update | Keep running | Keeps running | On reopen, sessions are as they were. Output replays from `hc` history |
| Renderer crash | Keep running | Keeps running | The window reloads in place ([src/crash-recovery.ts](../../src/crash-recovery.ts)) |
| Server crash | Keep running | Down for a few seconds | "Reconnecting — input paused". Output keeps flowing |
| Server update | Keep running | Restarts once | The same, briefly |
| `hc` core restart | Keep running (held by the holder) | Up | A brief reattach |
| Reboot, or the holder dies | Lost | Lost | Sessions are stale, with scrollback; relaunch resumes the conversation where the CLI supports it |

### App quit with agents running

The app flushes its own state, closes its connections and exits. Nothing is told to stop. The
server notices it has no clients. It keeps running while any terminal is live, any timer is
pending or any agent holds a token. Only when all of those are gone, and ten minutes have
passed, does it exit with a code that tells the supervisor "done, and you may stop the core
too" ([server/lifecycle/shell.ts](../../server/lifecycle/shell.ts)).

"Quit and stop all agents" is the explicit path that ends terminals
([server/lifecycle/stop-all.ts](../../server/lifecycle/stop-all.ts)).

### Server crash and restart

```mermaid
sequenceDiagram
  participant App
  participant Sup as Supervisor
  participant Srv as Server (new)
  participant HC as conduit-hc

  Note over Srv: The old server exits unexpectedly
  App->>App: C2 closed → show "Reconnecting", drop keystrokes
  Sup->>Sup: Backoff 1 s, 2 s, 5 s, 10 s, 30 s
  Sup->>Srv: spawn
  Srv->>Srv: Load the token store and session files
  Srv->>HC: List live terminals
  Srv->>Srv: Reconcile: adopt live launches, mark lost ones,<br/>keep unknown ones as "unconfirmed"
  App->>Srv: hello, events.subscribe
  Srv-->>App: snapshot
  App->>App: Resume input
```

- **Reconcile** ([server/runtime/runtime.ts](../../server/runtime/runtime.ts)) matches the
  launches the server persisted before each spawn against the terminals `hc` still holds.
  Because the launch id is written to disk before the terminal is started, a crash between
  the two is detectable. A launch that can be neither confirmed nor ruled out stays
  unconfirmed until a person or the calling agent resolves it (P6).
- **Crash loops stop.** After five crashes in ten minutes the supervisor writes a marker file
  and cools down for thirty minutes. The app shows the reason and a Retry button, which
  removes the marker.
- **Keystrokes are dropped, not buffered,** while the server is away. Replaying buffered
  input into an agent seconds later is worse than losing it.

### Update

1. The updater installs the new app on quit. Agents are untouched.
2. The new app copies its runtime into a new versioned folder.
3. On `hello`, the app sees that it is newer than the running server and asks the server to
   restart for an update.
4. The server finishes in-flight launches, persists, and exits. The app starts the supervisor
   again from the new folder.
5. The new server reconciles with the terminals that kept running throughout.

## Alternatives we rejected

All are recorded in [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md),
"Alternatives rejected", unless another source is named.

| Alternative | Why not |
|---|---|
| Keep everything in the Electron main process (the design until v0.52) | Agents and the message bus die with the app (P1, P2) |
| Persistent terminals only, with the MCP host still in the app | Surviving agents lose their tools and identity whenever no window is open (P2) |
| Put the MCP host inside the terminal runtime | A permanent fork of a third-party runtime, and policy releases would be tied to terminal releases (P4) |
| Run the server as an Electron `utilityProcess` | It dies with the app |
| Run the server with Electron-as-Node from the install folder | The installer locks or kills it during an update (P3) |
| A separate process for MCP | One more internal protocol and lifecycle, for no isolation we need |
| Fork the runtime's own desktop app | It has no web view, editor or language-server support |
| Write our own terminal runtime now | It would mean solving exact-screen hand-over and crash adoption on ConPTY. Kept as the fallback if the dependency fails us |
| Offer both topologies behind a setting | Two code paths through the most sensitive file in the app |
| Write the server in Go, Rust, Bun or Deno | A rewrite of working TypeScript for no gain. Bun and Deno also lack the Windows pipe behaviour the single-instance lock relies on |
| Route terminal output through the server | A second hop on the hottest path, and a server restart would freeze every terminal ([architecture spec](../specs/archive/2026-11-01-three-process-architecture.md), decision D3) |
| A lock file for single instance | A stale file after a crash needs its own recovery logic. A bound pipe disappears with its process |

## Trade-offs and known limits

- **A shell is a way around policy.** Any agent with a shell inherits access to the `hc`
  pipe, so it could drive a sibling terminal without going through Conduit's permission
  checks. `hc` has no authentication of its own. The permission system in
  [4. Conduit MCP](04-conduit-mcp.md) guards against confusion and overreach, not against a
  hostile program running as the same user.
- **The C2 secret is as strong as the user's file permissions.** Any process running as the
  same user that can read user data can authenticate.
- **Nothing restarts the service with no app open.** If the supervisor itself disappears
  while every window is closed, the bus stays down until Conduit is next opened.
- **A hung server is never killed automatically.** The app offers "Restart Conduit's
  background service".
- **One extra local hop for input**, measured at about a millisecond.
- **`hc` is a 0.x dependency with one maintainer.** It is pinned exactly, with a hash, and
  bumped only with a full end-to-end run. The contract we rely on is vendored at
  [src/contracts/hc/hc.openrpc.json](../../src/contracts/hc/hc.openrpc.json) and checked at
  connect time.
- **About 80 MB of disk per kept runtime version.**

Where the ADR and the code differ today: the ADR says `hello` only reserves a field for
authentication, and the code enforces it. The ADR's status banner notes this.

Next: [2. Terminal data path](02-terminal.md)
