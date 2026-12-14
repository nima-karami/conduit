# 4. Conduit MCP

[← Architecture overview](README.md) · Previous:
[3. Sessions and agents](03-sessions-and-agents.md) · Next: [5. Links](05-links.md)

Conduit exposes a Model Context Protocol server to the agents it runs. Through it an agent
can message other agents and the human, ask the human a question, open helper sessions, read
another session's screen, and open files and views in the app. This page covers how a call
travels, how the caller is identified, how messages and questions are delivered, and how
permissions are decided.

The tool list for users is in [README.md](../../README.md). The guide agents read is
[resources/conduit-mcp/conduit-guide.md](../../resources/conduit-mcp/conduit-guide.md).

## Requirements

| # | Requirement | Why |
|---|---|---|
| M1 | Any agent CLI that speaks MCP can join | Agent-agnostic (R1) |
| M2 | Identity is resolved by Conduit, never stated by the caller | No tool takes a "from". An agent cannot speak as another |
| M3 | The human decides what agents may do, in one place | Two approval prompts for one action, one from the CLI and one from Conduit, teach people to click through |
| M4 | It works with no window open | Agents run unattended (R2) |
| M5 | It survives a server restart without the agent noticing | The server restarts on every update |
| M6 | Delivering a message never corrupts what the agent or human is typing | Messages arrive in a terminal the human may be using |
| M7 | Every decision can be explained afterwards | "Why was that allowed?" must have an answer |

## Architecture

```mermaid
flowchart LR
  subgraph PTY["Agent's terminal"]
    CLI["Agent CLI"]
    SH["Shim<br/>conduit-mcp-shim.cjs"]
    HK["Hook client<br/>conduit-hook.cjs"]
  end
  subgraph Server["Conduit server"]
    EP["Shim endpoint<br/>server/mcp/endpoint.ts"]
    TK[("tokens.json<br/>hashes only")]
    HOST["MCP host<br/>src/conduit-mcp/host.ts"]
    POL["Policy<br/>policy-engine.ts"]
    MSG[("messages.log + blobs")]
    REQ[("requests.json")]
    ACT[("activity log")]
  end
  APP["Owner's window"]

  CLI -- "stdio (MCP)" --> SH
  SH -- "local socket: hello{token}, then JSON-RPC" --> EP
  HK -- "same socket: hook events" --> EP
  EP --> TK
  EP --> HOST
  HOST --> POL
  HOST --> MSG
  HOST --> REQ
  POL --> ACT
  HOST -- "UI steps, asks" --> APP
```

- **The host runs inside the server.** [server/mcp/index.ts](../../server/mcp/index.ts)
  wraps [src/conduit-mcp/host.ts](../../src/conduit-mcp/host.ts) with the token store, the
  endpoint and window routing. This is what makes M4 possible.
- **The shim holds no logic.**
  [resources/conduit-mcp/conduit-mcp-shim.cjs](../../resources/conduit-mcp/conduit-mcp-shim.cjs)
  is a dependency-free relay the CLI spawns as its MCP server. It reads two environment
  variables, the endpoint and the session token, connects, and pipes messages. When the
  server restarts it reconnects and the server replays the handshake, so the CLI sees one
  uninterrupted connection (M5). The protocol is frozen in
  [src/contracts/shim-protocol.ts](../../src/contracts/shim-protocol.ts).
- **One endpoint per user-data folder**
  ([src/conduit-mcp/endpoint-path.ts](../../src/conduit-mcp/endpoint-path.ts)), so
  development and installed builds do not cross.

### A tool call, hop by hop

```mermaid
sequenceDiagram
  autonumber
  participant CLI as Agent CLI
  participant Shim
  participant EP as Endpoint
  participant Host as MCP host
  participant Pol as Policy
  participant App as Owner's window

  Note over CLI,Host: At launch the server reserved a random token<br/>and put it in the terminal's environment
  CLI->>Shim: tools/call open_session {...}
  Shim->>EP: forward (connection opened with hello{token})
  EP->>Host: line + connection
  Host->>Host: sha256(token) → session, checked on every use
  Host->>Pol: decide(caller, tool, targets)
  alt allow
    Host->>Host: run the tool
  else ask
    Host->>App: Approval card / Needs you item
    App-->>Host: Allow once / Allow for… / Deny
    Host->>Pol: re-decide at commit time
    Host->>Host: run or refuse
  else deny
    Host->>Host: refuse with a stable code and a hint
  end
  Host-->>CLI: result (may end with "you have unread messages")
```

- **Identity (M2).** The token is 32 random bytes generated per launch. Only its hash is
  stored ([server/mcp/token-file.ts](../../server/mcp/token-file.ts)). The host maps it to a
  session and rechecks on every use, so a connection that outlives its terminal speaks for
  nobody. A connection with no token sees no tools.
- **Handles.** Each session gets a short name such as `claude-3`, allocated from per-CLI
  counters that never reuse a number ([src/conduit-mcp/handles.ts](../../src/conduit-mcp/handles.ts)).
  The human is `you`.
- **Re-decide at commit.** If the owner changes policy while an approval is pending, the
  change applies to that call.

## Tool families

Defined in [src/conduit-mcp/tool-policy.ts](../../src/conduit-mcp/tool-policy.ts), with
schemas in [src/conduit-mcp/tool-schemas.ts](../../src/conduit-mcp/tool-schemas.ts).

| Family | Tools | Needs a window? | Implemented in |
|---|---|---|---|
| Messaging | `list_sessions`, `send_message`, `read_inbox`, `read_attachment`, `wait_sessions`, `read_guide` | No | [tools.ts](../../src/conduit-mcp/tools.ts), [session-waits.ts](../../src/conduit-mcp/session-waits.ts) |
| Requests to the human | `request_input`, `wait_request`, `withdraw_request`, `list_requests` | No | [request-service.ts](../../src/conduit-mcp/request-service.ts) |
| Sessions | `list_agents`, `open_session`, `open_terminal`, `close_session`, `attach_folder` | No | [control-tools.ts](../../src/conduit-mcp/control-tools.ts) |
| Screen | `read_screen`, `send_input`, `focus_session` | Yes | [screen-tools.ts](../../src/conduit-mcp/screen-tools.ts) |
| Views | `open_file`, `close_files`, `open_review`, `open_diff`, `open_git_history`, `open_url` | Yes | [app-control-tools.ts](../../src/conduit-mcp/app-control-tools.ts) |
| Machines | `list_machines`, `connect_machine`, `disconnect_machine` | No | [machine-tools.ts](../../src/conduit-mcp/machine-tools.ts) |
| Library | `browse_library`, `search_library`, `read_library` | No | [server/library/service.ts](../../server/library/service.ts) |

"Needs a window" matters for unattended work. The first three families and the machine tools
run with every window closed. Tools that show something run in the window that owns the
caller's session, and the host reaches it through
[src/conduit-mcp/call-flow.ts](../../src/conduit-mcp/call-flow.ts).

## Messaging

**Store.** Messages are an append-only log with attachments stored by content hash
([src/conduit-mcp/store.ts](../../src/conduit-mcp/store.ts),
[store-fs.ts](../../src/conduit-mcp/store-fs.ts)). Each recipient has its own delivery state.
Priorities are `fyi`, `normal` and `urgent`.

**Delivery is pull, with a push nudge.** An agent reads its inbox with `read_inbox`. To tell
it there is something to read, Conduit types a fixed one-line notice into its terminal:

```mermaid
flowchart TD
  M[New message for agent B] --> G{Notice gate}
  G -->|"B is mid-turn, or the human is typing,<br/>or the screen shows a prompt"| W[Wait and retry]
  G -->|safe| N["Type: '[conduit] New messages…<br/>Use the conduit read_inbox tool'"]
  N --> E{Recheck before Enter}
  E -->|still safe| S[Submit]
  E -->|changed| W
  S --> R[B calls read_inbox]
  M --> U["Also: any tool result B receives<br/>ends with an unread-message line"]
  W -->|"urgent, or unread after a re-notice"| H[Escalate to the human]
```

- **The notice carries no message content** ([notice-text.ts](../../src/conduit-mcp/notice-text.ts)).
  Peer-written text is never typed into a terminal, so one agent cannot inject keystrokes
  into another (M6).
- **The gate** ([notice-gate.ts](../../src/conduit-mcp/notice-gate.ts)) checks that the
  session is running and connected, quiet for a few seconds, not showing a prompt the notice
  would answer ([screen-verdict.ts](../../src/conduit-mcp/screen-verdict.ts)), not holding an
  unsent draft ([draft-input.ts](../../src/conduit-mcp/draft-input.ts)), and not notified in
  the last thirty seconds.
- **Typing goes through the single writer** described in
  [2. Terminal data path](02-terminal.md).
- **Waiting.** `wait_sessions` lets a lead block until a helper finishes a turn, exits, needs
  the human or sends a message. Timeouts are clamped to what the calling CLI will tolerate.

## Requests to the human

`request_input` is how an agent asks a structured question: confirm, choose, free text, or
review a draft. The same queue carries items Conduit raises itself, such as permission asks,
a session blocked on a prompt, or a failed auto-resume
([request-types.ts](../../src/conduit-mcp/request-types.ts),
[request-sources.ts](../../src/conduit-mcp/request-sources.ts)).

```mermaid
stateDiagram-v2
  [*] --> open: request_input
  open --> answered: the human answers
  open --> withdrawn: the agent withdraws
  open --> expired: deadline passes
  open --> superseded: a newer request replaces it
  open --> orphaned: the session ends
  answered --> [*]
  withdrawn --> [*]
  expired --> [*]
  superseded --> [*]
  orphaned --> [*]
```

- The call blocks for as long as the client's tool timeout allows
  ([request-waits.ts](../../src/conduit-mcp/request-waits.ts)). Each CLI's budget is known
  ([call-flow.ts](../../src/conduit-mcp/call-flow.ts)). If the human has not answered by
  then, the call returns "still open" and the answer arrives later through the inbox.
- With no window open the request waits its full time, with a tray count and an OS
  notification.
- Caps per requester and per hour stop a looping agent from flooding the queue
  ([request-queue.ts](../../src/conduit-mcp/request-queue.ts)).
- Requests are persisted in `requests.json`
  ([request-file.ts](../../src/conduit-mcp/request-file.ts)).

## Policy

Every tool call is decided by one function,
[policy-engine.ts](../../src/conduit-mcp/policy-engine.ts). The current design is the
[policy and permissions spec](../specs/2026-11-14-policy-and-permissions.md).

### The decision pipeline

```mermaid
flowchart TD
  C[Tool call: who, tool, targets] --> F{Floors}
  F -->|"master switch off,<br/>or a remote caller lacks the capability"| D[Deny]
  F -->|"a local agent messaging or asking the human"| A[Allow]
  F --> X{Explicit denies}
  X -->|"a matching exception or session denial"| D
  X --> G{Grants}
  G -->|"a live grant matches who, tool and scope"| A
  G --> R{Role of the most specific assignment}
  R -->|on| A
  R -->|off| D
  R -->|ask| Q[Ask the human]
  Q -->|"Allow once"| A
  Q -->|"Allow for… (creates a grant)"| A
  Q -->|Deny| D
```

- **Roles.** A role (called a profile in code) maps each tool to off, ask or on, with two
  qualifiers: whether the caller's session must be on screen, and how far the tool may reach
  (itself, sessions it opened, its window, any). Three are built in: Observer, Worker and
  Lead ([policy-profiles.ts](../../src/conduit-mcp/policy-profiles.ts)).
- **Assignments.** A role is assigned at three levels, most specific first: one session, one
  CLI, the default.
- **Grants.** "Allow for…" creates a grant with a subject, a scope and a lifetime
  ([grant-store.ts](../../src/conduit-mcp/grant-store.ts)). Session-scoped grants fade if
  unused.
- **Several targets.** When a call touches several sessions, the strictest decision wins.
- **Fail closed.** If the policy file cannot be read, every agent is treated as an Observer
  ([policy-service.ts](../../src/conduit-mcp/policy-service.ts)).
- **Storage.** `conduit-mcp/policy.json` in user data
  ([policy-file.ts](../../src/conduit-mcp/policy-file.ts)).

### One gate, not two (M3)

Agent CLIs have their own permission prompts for MCP tools. If both prompted, the human would
approve the same action twice. Conduit removes the CLI's prompt for Conduit's tools only, by
allow-listing them in each CLI's configuration or launch flags
([cli-permissions.ts](../../src/conduit-mcp/cli-permissions.ts)), and makes its own policy
the single decision
([single-gate spec](../specs/archive/2026-10-31-conduit-mcp-single-gate.md)).

A role can also set the CLI's own native posture at launch, for Claude Code and Codex: an
Observer launches in a read-only or plan mode, a Lead with edits accepted
([policy-native.ts](../../src/conduit-mcp/policy-native.ts),
[src/native-launch.ts](../../src/native-launch.ts)). This is opt-in per assignment.

### Activity log (M7)

Every decision is recorded with its trace: which floor, deny, grant or rule decided it
([activity-log.ts](../../src/conduit-mcp/activity-log.ts)). A second lane records what agents
did natively, observed through Claude hooks and the Codex rollout log. No message bodies or
file contents are kept. The log is capped by age and size.

## Library

The Library lets an agent read skills, instructions and notes that live on the owner's main
machine, including when the agent runs on a linked machine that has none of that setup. The
design is the [Library spec](../specs/archive/2026-12-11-library.md).

```mermaid
flowchart LR
  subgraph B["Linked machine"]
    AG["Agent"] --> SB["Server B"]
  end
  subgraph A["Library machine"]
    SA["Server A<br/>server/library/service.ts"]
    CFG[("Collections, sources,<br/>role → collections")]
    IDX["Source index<br/>src/library/source-index.ts"]
    CONF["Confinement + never-served list<br/>src/library/confine.ts"]
    DISK[(Folders and files)]
    SA --> CFG
    SA --> IDX
    SA --> CONF --> DISK
  end
  SB -- "forwarded over the SSH link" --> SA
  SA -- "entries, hits or file content" --> SB
```

- **Model.** The owner adds **sources** (a folder or one file) and groups them into named
  **collections** ([src/contracts/library.ts](../../src/contracts/library.ts)). A role is
  given collections in Settings › MCP › Roles
  ([src/library/access.ts](../../src/library/access.ts)). A role with none reads nothing.
- **Read on demand.** Nothing is copied to the other machine. A call from a linked machine
  is forwarded to the library machine, which decides and answers
  ([server/network/library-link.ts](../../server/network/library-link.ts)). An edit is in
  the next read everywhere.
- **Read-only, and confined.** Every path is resolved and checked against its source, with
  links followed. Files that look like credentials are never served, whatever the collection
  says ([src/library/never-served.ts](../../src/library/never-served.ts)). A refusal does
  not reveal whether a hidden path exists.
- **Discovery.** A session's MCP instructions end with an index of its collections and the
  name and description of each skill found in them
  ([src/library/skill-meta.ts](../../src/library/skill-meta.ts)).
- **Rejected:** copying skills onto each machine (they go stale), access for guests,
  per-file rules on the built-in roles (named collections are easier to reason about), and
  agent writes. These are decisions D1 to D4 in the spec.

## Installing into each CLI

There are two ways an agent CLI learns about the endpoint:

- **Per launch.** For CLIs that accept it, Conduit passes the MCP server on the command line
  each time it starts the agent ([src/mcp-launch.ts](../../src/mcp-launch.ts)). Nothing on
  disk is changed.
- **A static entry.** For CLIs that only read a config file, and for agents started by hand
  in a shell, Settings › MCP writes a `conduit` entry into the CLI's own config
  ([install-targets.ts](../../src/conduit-mcp/install-targets.ts),
  [install-entries.ts](../../src/conduit-mcp/install-entries.ts)). The entry contains no
  endpoint and no token. Both come from the terminal's environment, so the same entry is
  inert outside Conduit.

The installer classifies what is already there, backs it up, writes atomically, and repairs
entries left by older versions ([install.ts](../../src/conduit-mcp/install.ts)).

## Alternatives we rejected

| Alternative | Why not | Recorded in |
|---|---|---|
| A `conduit` command-line tool for agents | Sandboxed CLIs cannot run arbitrary binaries, and a command has no identity | [Architecture spec](../specs/archive/2026-11-01-three-process-architecture.md), D36 |
| The MCP host in its own process | Another internal protocol and lifecycle. The cost: a host crash takes the server down, and the supervisor restarts both | Architecture spec, D35 |
| A `from` argument on `send_message` | Identity would be self-asserted (M2) | MCP server spec, §3.1 |
| Type the message itself into the recipient's terminal | It lets one agent inject input into another, and breaks on long or multi-line text (M6) | MCP server spec |
| Keep both the CLI's prompt and Conduit's | Double prompting, and Codex's short tool timeout expired during the second prompt | [Single-gate spec](../specs/archive/2026-10-31-conduit-mcp-single-gate.md) |
| Policy as free-form rules only, or as fixed roles only | Rules alone are hard to read at a glance; roles alone cannot express one exception. The design is roles on the surface with a rule engine underneath | [Policy spec](../specs/2026-11-14-policy-and-permissions.md) |
| Auto-deny an ask after five seconds when no window is open | It turned every unattended ask into a refusal. Asks now wait their full time | [User-input requests spec](../specs/archive/2026-11-14-user-input-requests.md) |

## Trade-offs and known limits

- **The token guards against confusion, not hostility.** A program the agent starts inherits
  the token and speaks as that session. This is the stated threat model.
- **Notice safety depends on recognising each CLI's prompts.** A CLI that cannot take notices
  safely is pull-only and relies on the unread line appended to tool results.
- **The allow-list entries Conduit adds to a CLI's config are never removed.**
- **Layered assignments can surprise.** The Activity view's "why" exists for that reason.

Next: [5. Links](05-links.md)
