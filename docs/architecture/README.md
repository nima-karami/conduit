# Conduit architecture

Start with the [current workspace map](workspaces.md) for application names, source paths and dependency checks.

How Conduit is designed, read from the top down. This page gives the whole system in one
pass. Each numbered page then takes one part and covers three things: what it has to do, how
it does it, and what we decided against.

These pages explain the Desktop and Engine design. The decisions are recorded in the [ADRs](../adr) and the feature specs listed in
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
| 5 | [Network](05-network.md) | How does Conduit reach agents on another machine or share them with another person? |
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
| R7 | **Local work stays available without the Cloud.** | Conduit Cloud provides sign-in, sharing and the relay for work across machines. See [5. Network](05-network.md) |
| R8 | **Built mostly by agents** | Rules are enforced by tools and tests, not by convention. See [8. Build, gates, testing and release](08-build-test-release.md) |
| R9 | **Three desktop platforms**, Linux first, then Windows and macOS | Platform differences are isolated in named modules, and CI runs on Linux and Windows |

## System context

```mermaid
flowchart TB
  Owner([Owner])
  Person([Person you share with])
  Conduit[Conduit]
  CLIs["Agent CLIs<br/>claude, codex, cursor-agent, opencode, shells"]
  Remote["Your other machine<br/>Conduit Full or Lite"]
  Cloud["Conduit Cloud<br/>sign-in, directory, relay, Library"]
  Repo[("Project folders<br/>and Git repos")]
  Providers[(Model providers)]
  Owner -->|"watches, types, reviews, answers"| Conduit
  Person -->|"reaches what you shared"| Cloud
  Conduit -->|"runs each in a terminal"| CLIs
  CLIs -.->|"tool calls (MCP)"| Conduit
  Conduit <-->|"signed-in network"| Cloud
  Cloud <--> Remote
  CLIs -->|"read and write"| Repo
  CLIs -->|"their own login"| Providers
```

Conduit never talks to a model provider: the agent CLIs do, with the user's own credentials.

## The system in one diagram

```mermaid
flowchart TB
  subgraph App["Electron app: the window, safe to quit"]
    R["Renderer<br/>React, xterm.js, Monaco"]
    M["Main process<br/>windows, updates, forwards requests"]
    R <-->|"bridge: requests and state"| M
  end
  subgraph Svc["Background service: outlives the app"]
    S["Conduit server (the Engine)<br/>sessions, attention, MCP host, policy, network<br/>files, Git, search, language servers"]
  end
  subgraph RT["Terminal runtime: conduit-hc"]
    H["Every PTY and its screen"]
  end
  A["Agent CLI"]
  SH["MCP shim"]
  M <-->|"C2: requests and events"| S
  S -->|"input, resize, spawn"| H
  H -.->|"output, read-only"| M
  H <-->|"PTY"| A
  A -->|"spawns"| SH
  SH -->|"tool calls, with a session token"| S
```

Read it as three lifetimes:

1. **The app** is a view. It owns windows and draws what they show: the editor, file trees and
   Git views. It gets their content from the server. You can quit it at any time.
2. **The server**, also called the Engine, does the work. It owns the list of sessions, attention
   state, the message bus agents use, permissions, timers and the connection to other machines, and
   it keeps them going with no window open. It also reads and writes files, runs Git, searches and
   runs language servers for every client, whether that is a window here, a window on another
   machine or a browser. A small supervisor restarts it if it crashes.
3. **The terminal runtime** (`hc`) owns the PTYs. It has no policy and no knowledge of
   agents. Because it changes rarely, the server can be updated without touching a running
   terminal.

The app does two things past the server: it reads terminal output directly from `hc`, and it reads
the bytes of a local HTML preview after the server has allowed the file.

The installed app and the cloud services share one repository.

| Directory | Runs in | Holds |
|---|---|---|
| [apps/desktop/main/](../../apps/desktop/main) | App, main process | Windows, forwarding requests to the Engine, OS integration, web tab guards, updater |
| [packages/client/](../../packages/client) | Desktop window and browser | The React UI, terminals, editor, viewers |
| [apps/desktop/preload/](../../apps/desktop/preload) | Electron preload | Isolated bridge between main and renderer |
| [packages/workspace/workbench/](../../packages/workspace/workbench) | Desktop, Engine and client | Workbench logic and types they share: file changes, Git actions, search, repository tracking |
| [apps/cloud/](../../apps/cloud) | Cloud | Sign-in, directory, relay and signed Library |
| [apps/web/](../../apps/web) | Browser | The entry that runs the same client as Desktop in a browser, and its preview frames |
| [packages/](../../packages) | Shared | Protocol, runtime, UI, Node utilities and test fixtures |
| [apps/engine/](../../apps/engine) | Engine and supervisor | Composition of sessions, runtime, MCP, network, scrollback and workbench |
| [apps/engine/workbench](../../apps/engine/workbench) | Engine | Files, Git, search, language servers and preview permission |
| [packages/workspace](../../packages/workspace) | Shared | Pure logic and types used by more than one process, with no Electron or DOM imports |
| [packages/workspace/contracts](../../packages/workspace/contracts) | Shared | The wire contracts between processes. Changing one is a protocol change |
| [apps/engine/conduit-mcp](../../apps/engine/conduit-mcp) | Server | The MCP host: tools, messaging, requests, policy |
| [apps/engine/network](../../apps/engine/network) | Engine | The signed-in network: transport, access, remote sessions |
| [apps/desktop/tray](../../apps/desktop/tray) | Its own process, Windows only | The tray icon helper, in Rust |
| [apps/engine/resources/conduit-mcp/](../../apps/engine/resources/conduit-mcp) | Spawned by agent CLIs | The MCP shim, the hook client and the agent guide |
| [test/](../../test) | — | Unit and integration tests, end-to-end scenarios, visual scenes, fixtures |

The Desktop main process and Engine call into shared packages for contracts and domain
logic. Shared logic can be tested without launching Electron. Build and development commands
live under [tools/](../../tools). The approved design is in
[design/reference/liquid-night/](../../design/reference/liquid-night). Other design references,
which screenshots are compared with, are under [docs/design/](../design).

## One request, end to end

The most useful single trace is "an agent asks the human a question while the window is
closed". It touches every major part.

```mermaid
sequenceDiagram
  participant A as Agent CLI
  participant S as Conduit server
  actor O as Owner
  A->>S: request_input, through the MCP shim
  Note over S: Token to session. Store the request.<br/>Mark the session "Needs you"
  S-->>O: Tray count and OS notification
  Note over A,S: The call stays open
  O->>S: Opens Conduit and answers
  alt The call is still waiting
    S-->>A: Tool result with the answer
  else The call timed out
    S-->>A: Notice typed into the terminal
    A->>S: read_inbox
    S-->>A: The answer
  end
```

The tool call and its policy check are [4. Conduit MCP](04-conduit-mcp.md). The tray count
and notification are the attention routing in
[3. Sessions and agents](03-sessions-and-agents.md). Opening Conduit again is the reconnect in
[1. Process model](01-process-model.md). The typed notice uses the single-writer rule in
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
  [packages/workspace/contracts](../../packages/workspace/contracts) with its version, and fixtures in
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
