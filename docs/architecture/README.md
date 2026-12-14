# Conduit architecture

How Conduit is designed, read from the top down. This page gives the whole system in one
pass. Each numbered page then takes one part and covers three things: what it has to do, how
it does it, and what we decided against.

These pages describe the system as it stands at v0.79.0. They explain the design; the
decisions themselves are recorded in the [ADRs](../adr) and the feature specs listed in
[docs/specs/INDEX.md](../specs/INDEX.md). Where an older record disagrees with the code, the
page says so.

## Reading order

| # | Page | Question it answers |
|---|---|---|
| — | This page | What is Conduit, what must it do, and what are the big pieces? |
| 1 | [Process model](01-process-model.md) | Why are there three processes, and how do they start, talk and recover? |
| 2 | [Terminal data path](02-terminal.md) | How does a keystroke reach an agent, and how does its output reach the screen and survive a restart? |
| 3 | [Sessions and agents](03-sessions-and-agents.md) | What is a session, how is an agent launched, and how does Conduit know an agent needs you? |
| 4 | [Conduit MCP](04-conduit-mcp.md) | How do agents talk to each other and to you, and who decides what they may do? |
| 5 | [Links](05-links.md) | How does Conduit reach agents on another machine or share them with another person? |
| 6 | [Workbench](06-workbench.md) | How do files, the editor, code navigation, Git, search and previews work around the terminals? |
| 7 | [Renderer](07-renderer.md) | How is the window built, and what is its contract with the host? |
| 8 | [Build, gates, testing and release](08-build-test-release.md) | How does source become an installer, and what stops a bad change? |

Pages 1 to 3 are the core. Read them in order. Pages 4 to 8 each depend on 1 to 3 but not on
each other.

## What Conduit is

Conduit is a desktop app for running many coding-agent CLIs side by side: Claude Code, Codex,
Cursor, OpenCode, or any command-line program. Each agent runs in a real terminal under your
own login. Conduit adds what a single terminal lacks: a list that shows which agent needs you,
a way for agents to message each other and you, a review surface for what they changed, and
the ability to keep them running when the window is closed.

The product definition is in [docs/UX.md](../UX.md) and the feature list in
[README.md](../../README.md).

## Requirements that shape the design

These are the forces every later page refers back to.

| # | Requirement | Consequence |
|---|---|---|
| R1 | **Agent-agnostic.** Any CLI runs unmodified, with the user's own authentication | Conduit hosts real terminals. It does not wrap a model API or draw a chat UI. An agent is a command plus arguments |
| R2 | **Agents outlive the app.** Quitting, crashing or updating Conduit must not end a running agent | Terminals cannot live in the app process. See [1. Process model](01-process-model.md) |
| R3 | **Trustworthy attention.** "Needs you" must mean an agent is really blocked | Status comes from the program's own report where one exists, and from conservative heuristics otherwise. See [3. Sessions and agents](03-sessions-and-agents.md) |
| R4 | **Agents coordinate through Conduit, and the human stays in control** | An MCP server with host-resolved identity and a policy check on every call. See [4. Conduit MCP](04-conduit-mcp.md) |
| R5 | **The window is not a security boundary** | The renderer is treated as untrusted. Every path, URL and permission is checked in the host or the server |
| R6 | **Terminal fidelity.** No lost lines, no doubled output, correct size, on Windows ConPTY and on Unix PTYs | One writer per terminal, one size authority, and scrollback stored as raw bytes. See [2. Terminal data path](02-terminal.md) |
| R7 | **No hosted service.** No accounts, no relay, no billing middleman | Multi-machine works over SSH or direct TLS between the user's own machines. See [5. Links](05-links.md) |
| R8 | **Built mostly by agents** | Rules are enforced by tools and tests, not by convention. See [8. Build, gates, testing and release](08-build-test-release.md) |
| R9 | **Three desktop platforms**, Linux first, then Windows and macOS | Platform differences are isolated in named modules, and CI runs on Linux and Windows |

## System context

```mermaid
flowchart LR
  Owner([Owner])
  Guest([Guest on another machine])
  subgraph Machine["The owner's machine"]
    Conduit[Conduit]
    CLIs["Agent CLIs<br/>claude, codex, cursor-agent, opencode, shells"]
    Repo[(Project folders<br/>and Git repos)]
  end
  Remote["Another machine<br/>headless Conduit server"]
  Providers[(Model providers)]
  GH[(GitHub Releases)]

  Owner -->|watches, types, reviews, answers| Conduit
  Conduit -->|runs in terminals| CLIs
  CLIs -->|MCP tool calls| Conduit
  CLIs -->|their own auth| Providers
  CLIs -->|read and write| Repo
  Conduit -->|reads, watches, diffs| Repo
  Conduit <-->|SSH link| Remote
  Guest <-->|paired TLS link, messages only| Conduit
  Conduit -->|update check| GH
```

Two things are deliberately absent from this picture. Conduit never talks to a model provider:
the agent CLIs do, with the user's own credentials. And there is no Conduit cloud service.

## The system in one diagram

```mermaid
flowchart TB
  subgraph App["Electron app — the window. Safe to quit."]
    R["Renderer (webview/)<br/>React, xterm.js, Monaco"]
    M["Main process (electron/)<br/>windows, files, Git, language servers, updater"]
    R <-->|"preload bridge<br/>src/protocol.ts"| M
  end

  subgraph Service["Background service — outlives the app"]
    SUP["Supervisor<br/>server/supervise.ts"]
    S["Conduit server (server/)<br/>sessions, attention, MCP host,<br/>policy, scheduler, links, scrollback"]
    SUP -->|restarts on crash| S
  end

  subgraph HC["Terminal runtime — conduit-hc (pinned, third-party)"]
    H["Holds every PTY and its screen"]
  end

  A["Agent CLI in a PTY"]
  SH["MCP shim<br/>one per agent CLI"]

  M <-->|"C2: JSON-RPC over a local pipe<br/>requests and events"| S
  M -.->|"observe only: terminal output"| H
  S <-->|"sole writer: input, resize, spawn"| H
  H <--> A
  A -->|spawns| SH
  SH <-->|"local socket, per-session token"| S
  S <-->|"link protocol over SSH or TLS"| X["Conduit server<br/>on another machine"]
```

Read it as three lifetimes:

1. **The app** is a view. It owns windows and everything that only matters while someone is
   looking: the editor, file trees, Git views, language servers. You can quit it at any time.
2. **The server** owns everything that must keep working with no window open: the list of
   sessions, attention state, the message bus agents use, permissions, timers and links to
   other machines. A small supervisor restarts it if it crashes.
3. **The terminal runtime** (`hc`) owns the PTYs. It has no policy and no knowledge of
   agents. Because it changes rarely, the server can be updated without touching a running
   terminal.

The source tree follows the same split:

| Directory | Runs in | Holds |
|---|---|---|
| [electron/](../../electron) | App, main process | Windows, IPC dispatch, file and Git services, watchers, language servers, updater |
| [webview/](../../webview) | App, renderer | The React UI, terminals, editor, viewers |
| [server/](../../server) | Server and supervisor | Composition of sessions, runtime, MCP, network, scrollback, tray |
| [src/](../../src) | Shared | Pure logic and types used by more than one process, with no Electron or DOM imports |
| [src/contracts/](../../src/contracts) | Shared | The wire contracts between processes. Changing one is a protocol change |
| [src/conduit-mcp/](../../src/conduit-mcp) | Server | The MCP host: tools, messaging, requests, policy |
| [src/network/](../../src/network) | Server | Pure parts of the link protocol |
| [native/tray](../../native/tray) | Its own process, Windows only | The tray icon helper, in Rust |
| [resources/conduit-mcp/](../../resources/conduit-mcp) | Spawned by agent CLIs | The MCP shim, the hook client and the agent guide |
| [test/](../../test) | — | Unit tests, end-to-end scenarios, visual scenes, fixtures |

Most of `src/` is small pure modules with a matching unit test. The files that touch the
outside world (`electron/`, `server/`) are kept thin and call into them. That is what makes
the logic testable without Electron, and it is why the same code can serve the app, the
server and a headless server on another machine.

## One request, end to end

The most useful single trace is "an agent asks the human a question while the window is
closed". It touches every major part.

```mermaid
sequenceDiagram
  autonumber
  participant CLI as Agent CLI
  participant Shim as MCP shim
  participant Srv as Conduit server
  participant Tray as Tray / OS notification
  participant App as Electron app
  actor Owner

  CLI->>Shim: tools/call request_input
  Shim->>Srv: forward over the local socket, with the session token
  Srv->>Srv: Resolve the token to a session.<br/>Policy: asking the human is always allowed
  Srv->>Srv: Store the request, mark the session "Needs you"
  Srv->>Tray: Count + notification (no window open)
  Note over CLI,Srv: The call stays open up to the client's time budget
  Owner->>App: Opens Conduit
  App->>Srv: hello, events.subscribe → snapshot
  App->>Owner: Needs you shows the question
  Owner->>App: Answers
  App->>Srv: Answer the request
  alt The call is still waiting
    Srv-->>Shim: Tool result with the answer
    Shim-->>CLI: Result
  else The call already timed out
    Srv->>Srv: Queue the answer in the agent's inbox
    Srv->>CLI: Type a short notice into the terminal:<br/>"New messages. Use read_inbox."
  end
```

Steps 1 to 4 are [4. Conduit MCP](04-conduit-mcp.md). Step 5 is the attention routing in
[3. Sessions and agents](03-sessions-and-agents.md). Steps 7 and 8 are the reconnect in
[1. Process model](01-process-model.md). The last step uses the single-writer rule in
[2. Terminal data path](02-terminal.md).

## Design principles

These recur on every page. Each one exists because the opposite was tried or considered and
cost something.

- **One owner per piece of state.** The server owns sessions and policy. The app owns windows
  and UI settings. `hc` owns PTYs. Everything else holds a copy and is told when it changes.
  Two writers to the same terminal or file were the source of the hardest bugs.
- **Never decide from absence.** A missing reply, a timeout or a closed connection never
  flips state. A launch whose outcome is unknown is shown as unconfirmed, not assumed dead,
  and a terminal's exit comes only from the runtime saying so.
- **The host enforces, the renderer asks.** Path confinement, URL gating, permissions and
  trust prompts are checked in the main process or the server on every request.
- **Contracts are files.** Each channel between processes has a contract module in
  [src/contracts/](../../src/contracts) with its version, and fixtures in
  [test/fixtures/](../../test/fixtures) pin the shapes.
- **Prefer a rule a test can check.** A constraint that matters gets a unit test that reads
  the source, so the next agent to edit the code cannot quietly break it.

## Top-level alternatives we rejected

Each page lists its own. These are the ones that define the product's shape.

| Alternative | Why not | Recorded in |
|---|---|---|
| A chat UI built on a model SDK | It needs a billed API key and replaces the CLIs people already use. Conduit runs the real CLI under the user's own login (R1) | [docs/specs/INDEX.md](../specs/INDEX.md) |
| Keep terminals and the message bus in the Electron main process | Every quit, crash or update killed every agent and its identity (R2). This was the design until November 2026 | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |
| Run the server as an Electron utility process | It dies with the app, which defeats R2 | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |
| Write our own terminal runtime | It means solving update hand-over and crash adoption on ConPTY ourselves. We pin an existing runtime and keep this as the fallback | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |
| A native UI | Years of rebuilding the editor, web views and terminal rendering | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |
| A `conduit` command-line tool as the surface for agents | Sandboxed CLIs cannot run it, and it has no identity. MCP is the surface instead | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |
| A hub or relay service for multi-machine | The costliest option, and it would hold everyone's metadata (R7) | [Network spec](../specs/2026-11-14-conduit-network.md) |

## Where decisions are recorded

| Record | Location | Use it for |
|---|---|---|
| Architecture decision records | [docs/adr](../adr) | Why a durable decision was made |
| Feature specs, active and archived | [docs/specs/INDEX.md](../specs/INDEX.md) | What a feature does and the options weighed |
| Run reports | [docs/runs](../runs) | Measurements and investigations behind a decision |
| Experience and visual design | [docs/UX.md](../UX.md), [docs/UI.md](../UI.md) | Who uses what, where it lives, how it looks |
| Operational gotchas | [CLAUDE.md](../../CLAUDE.md) | Rules that will bite if ignored |
| User-facing history | [CHANGELOG.md](../../CHANGELOG.md) | What shipped when |

Next: [1. Process model](01-process-model.md)
