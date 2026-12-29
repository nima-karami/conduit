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
  Sup["Supervisor<br/>runs as a terminal inside conduit-hc"]
  App["Electron app<br/>main process and windows"]
  Srv["Conduit server"]
  Tray["Tray helper<br/>Windows only"]
  HC["conduit-hc<br/>holds every terminal"]
  Sup -->|"counts and menu"| Tray
  Sup -->|"starts and restarts"| Srv
  App <-->|"C2: requests and events"| Srv
  Srv -->|"C3: write, resize, spawn"| HC
  App -.->|"C5: watch output"| HC
```

| Process | Entry | Owns | Must never |
|---|---|---|---|
| **Electron app** | [apps/desktop/main/main.ts](../../apps/desktop/main/main.ts) | Windows, the editor and language servers, Git and file views, UI settings, OS notifications, the updater | Write to a terminal, or stop the background service unless the user asked |
| **Supervisor** | [apps/engine/supervise.ts](../../apps/engine/supervise.ts) | One job: keep the server running, with backoff. On Windows it also hosts the tray helper | Hold any state |
| **Conduit server** | [apps/engine/main.ts](../../apps/engine/main.ts) | Sessions, launchers, Spaces, attention, the MCP host, policy, timers, the network connection, scrollback, server settings. The only writer to any terminal | Restart itself. The supervisor does that |
| **Terminal runtime (`hc`)** | Pinned binary, see [packages/runtime/runtime-pins.json](../../packages/runtime/runtime-pins.json) | Every PTY and a screen model for each | Know anything about agents or policy |
| **Tray helper** | [apps/desktop/tray](../../apps/desktop/tray) | The Windows tray icon and its menu | Run on other platforms |

Three details make this work:

- **The supervisor runs inside `hc`.** It is started as a terminal in Conduit's own `hc`
  session ([packages/runtime/lifecycle/hc-supervisor.ts](../../packages/runtime/lifecycle/hc-supervisor.ts)). On
  Windows, ending the app from Task Manager kills the app's process tree. A supervisor that
  was the app's child would die with it. A terminal held by `hc` does not.
- **The server runs on a bundled Node, from the user-data folder.** On first start of a new
  version, [packages/runtime/runtime-dir/prepare.ts](../../packages/runtime/runtime-dir/prepare.ts) copies Node,
  the server bundle, `hc` and the MCP shim into a versioned folder under user data. The
  installer can then replace the install folder while the old server is still running (P3).
  [packages/runtime/runtime-dir/gc.ts](../../packages/runtime/runtime-dir/gc.ts) keeps the two newest versions.
- **The server is assembled from ports.** [apps/engine/compose.ts](../../apps/engine/compose.ts) is the
  RPC gate and [apps/engine/services.ts](../../apps/engine/services.ts) wires the parts together
  through the interfaces in [apps/engine/contracts/server-ports.ts](../../apps/engine/contracts/server-ports.ts).
  The same server runs without a window as Conduit Lite (see [5. Network](05-network.md)).

## Channels

Each channel has a contract module. The names C2, C3 and C5 come from the ADR and are used in
code comments.

| Channel | Between | Transport | Framing | Contract |
|---|---|---|---|---|
| **C2** | App ↔ server | Named pipe on Windows, Unix socket elsewhere, named per user-data folder | JSON-RPC 2.0, one message per line | [packages/workspace/contracts/server-protocol.ts](../../packages/workspace/contracts/server-protocol.ts) |
| **C3** | App ↔ `hc`, server ↔ `hc` | `hc`'s own pipe or socket | JSON-RPC inside 9-byte binary frames | [packages/workspace/contracts/hc.ts](../../packages/workspace/contracts/hc.ts), [packages/workspace/contracts/frames.ts](../../packages/workspace/contracts/frames.ts) |
| **C5** | App → `hc` | Same connection as C3 | An attach in observe mode | [packages/workspace/contracts/terminal-link.ts](../../packages/workspace/contracts/terminal-link.ts) |
| Supervisor ↔ server | Parent and child | Node IPC, plus exit codes | — | [packages/workspace/contracts/session-identity.ts](../../packages/workspace/contracts/session-identity.ts) |
| Supervisor ↔ tray | Parent and child | stdio, JSON lines | — | [packages/workspace/contracts/tray-protocol.ts](../../packages/workspace/contracts/tray-protocol.ts) |
| Agent CLI ↔ server | MCP shim | Local socket | See [4. Conduit MCP](04-conduit-mcp.md) | [apps/engine/contracts/shim-protocol.ts](../../apps/engine/contracts/shim-protocol.ts) |

Pipe and socket names are derived from the user-data path in
[packages/workspace/runtime/instance-names.ts](../../packages/workspace/runtime/instance-names.ts), so a development build and an installed
build never share a server (P5).

### C2 in detail

- **Requests and events.** The app sends requests. The server pushes events, each with a
  sequence number. On connect, `events.subscribe` returns a full snapshot and the sequence it
  is valid for; the client drops anything older. If the server has to drop events for a slow
  client, it sends `missed` and the client resubscribes. The client is
  [apps/desktop/main/engine/server-client.ts](../../apps/desktop/main/engine/server-client.ts) and the server side is
  [apps/engine/transport/pipe.ts](../../apps/engine/transport/pipe.ts).
- **The pipe is the lock.** The server binds the pipe first. Losing the bind means another
  server is already running, and the newcomer exits cleanly. There is no lock file.
- **Authentication.** At every start the server writes a fresh random secret to a file in
  user data that only the user can read ([apps/engine/lifecycle/server-secret.ts](../../apps/engine/lifecycle/server-secret.ts)).
  The app reads it on each connect and presents it in `hello`. The server compares it in
  constant time ([packages/workspace/runtime/server-secret.ts](../../packages/workspace/runtime/server-secret.ts)) and refuses every other
  method until then. `hello` itself still answers with the version, so an app of a different
  version can learn which side is newer.
- **Version order.** `hello` exchanges a protocol generation and a version. The newer side
  wins: a newer app restarts an older server; an older app never restarts a newer server and
  instead offers to stop everything.
- **Failure replies.** While the server is unreachable,
  [apps/desktop/main/engine/server-calls.ts](../../apps/desktop/main/engine/server-calls.ts) answers calls with a typed
  failure instead of hanging, and the window shows a banner.

### Why the app talks to `hc` directly

Terminal output goes from `hc` straight to the app. It does not pass through the server. That
keeps the hot path short, and it means the terminal keeps painting while the server restarts.
The app attaches in observe mode, which cannot write. All input goes app → server → `hc`. The
reasons are in [2. Terminal data path](02-terminal.md).

## Lifecycles

The app's view of the service is a state machine in
[apps/desktop/main/engine/server-lifecycle.ts](../../apps/desktop/main/engine/server-lifecycle.ts).

### Cold start

```mermaid
sequenceDiagram
  autonumber
  participant A as App
  participant H as conduit-hc
  participant U as Supervisor
  participant S as Server
  Note over A: Take the single-instance lock.<br/>Copy the runtime if this version is new
  A->>H: Is a supervisor running?
  opt No supervisor
    A->>H: Run the supervisor as a terminal
    H->>U: spawn
    U->>S: spawn, on the bundled Node
    Note over S: Bind the pipe, which is the lock.<br/>Write the secret. Load state
    S->>H: Subscribe and reconcile
  end
  A->>S: hello (secret, version)
  S-->>A: version order
  A->>S: events.subscribe
  S-->>A: snapshot
  A->>H: Attach observers
```

If `hc` cannot start the supervisor, the app falls back to starting it as a detached process.
That path loses the protection against a tree kill but keeps the app usable.

### What survives what

| Event | Agents | Message bus | What the user sees |
|---|---|---|---|
| App quit, crash or update | Keep running | Keeps running | On reopen, sessions are as they were. Output replays from `hc` history |
| Renderer crash | Keep running | Keeps running | The window reloads in place ([apps/desktop/main/workbench/crash-recovery.ts](../../apps/desktop/main/workbench/crash-recovery.ts)) |
| Server crash | Keep running | Down for a few seconds | "Reconnecting — input paused". Output keeps flowing |
| Server update | Keep running | Restarts once | The same, briefly |
| `hc` core restart | Keep running (held by the holder) | Up | A brief reattach |
| Reboot, or the holder dies | Lost | Lost | Sessions are stale, with scrollback; relaunch resumes the conversation where the CLI supports it |

When the holder dies, every terminal goes at once, the server's and its supervisor's included. The logs then hold:

- `supervisor.log`: the signal that ended the supervisor, usually `SIGHUP`.
- `server.log`, at the next start: one `Terminal holder ended` with the number of sessions. `holder_lost` comes with the time of the
  end. `stopped_by_restart` means that the core ended too, so only the time of the next core is known.
- `server.log`, from before: `Terminal core`, with the process ids of the core and the holder.

None of them says who ended it. On a Mac the system may know, for example when an app is force quit and macOS ends everything it
counts as part of that app. Look for the holder's process id around that time:

```sh
/usr/bin/log show --info --debug --start "2026-01-31 16:55:00" --end "2026-01-31 17:00:00" \
  --predicate 'process != "tccd" AND (eventMessage CONTAINS "_LSForceQuitApplication" OR eventMessage CONTAINS "<holder pid>")'
```

A force quit shows as a line of the Dock with the app's name, then `killing coalition pid …` for each program it ended. The full
path is needed because zsh has a `log` of its own, and without `tccd` left out its many lines hide the answer.

### App quit with agents running

The app flushes its own state, closes its connections and exits. Nothing is told to stop. The
server notices it has no clients. It keeps running while any terminal is live, any timer is
pending or any agent holds a token. Only when all of those are gone, and ten minutes have
passed, does it exit with a code that tells the supervisor "done, and you may stop the core
too" ([apps/engine/lifecycle/shell.ts](../../apps/engine/lifecycle/shell.ts)).

"Quit and stop all agents" is the explicit path that ends terminals
([packages/runtime/lifecycle/stop-all.ts](../../packages/runtime/lifecycle/stop-all.ts)).

### Server crash and restart

```mermaid
sequenceDiagram
  participant A as App
  participant U as Supervisor
  participant S as New server
  participant H as conduit-hc
  Note over A: The old server is gone.<br/>Show "Reconnecting", drop keystrokes
  Note over U: Wait 1, 2, 5, 10 or 30 seconds
  U->>S: spawn
  Note over S: Load tokens and sessions
  S->>H: List live terminals
  H-->>S: terminals
  Note over S: Adopt live launches. Mark lost ones.<br/>Unknown ones stay unconfirmed
  A->>S: hello, events.subscribe
  S-->>A: snapshot
  Note over A: Resume input
```

- **Reconcile** ([apps/engine/runtime/runtime.ts](../../apps/engine/runtime/runtime.ts)) matches the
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
  [packages/workspace/contracts/hc/hc.openrpc.json](../../packages/workspace/contracts/hc/hc.openrpc.json) and checked at
  connect time.
- **About 80 MB of disk per kept runtime version.**

Where the ADR and the code differ today: the ADR says `hello` only reserves a field for
authentication, and the code enforces it. The ADR's status banner notes this.

Next: [2. Terminal data path](02-terminal.md)
