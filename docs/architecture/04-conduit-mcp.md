# 4. Conduit MCP

[← Architecture overview](README.md) · Previous:
[3. Sessions and agents](03-sessions-and-agents.md) · Next: [5. Network](05-network.md)

Conduit exposes a Model Context Protocol server to the agents it runs. Through it an agent
can message other agents and the human, ask the human a question, open helper sessions, read
another session's screen, and open files and views in the app. This page covers how a call
travels, how the caller is identified, how messages and questions are delivered, and how
permissions are decided.

The tool list for users is in [README.md](../../README.md). The guide agents read is
[apps/engine/resources/conduit-mcp/conduit-guide.md](../../apps/engine/resources/conduit-mcp/conduit-guide.md).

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
flowchart TB
  subgraph PTY["In the agent's terminal"]
    CLI["Agent CLI"]
    SH["Shim"]
    CLI -->|"MCP over stdio"| SH
  end
  subgraph Server["In the Conduit server"]
    EP["Shim endpoint"]
    HOST["MCP host"]
    POL["Policy"]
    ST[("Messages and requests")]
    ACT[("Activity log")]
    EP -->|"token hash to session"| HOST
    HOST -->|"every call"| POL
    HOST --> ST
    POL --> ACT
  end
  APP["Owner's window"]
  SH -->|"local socket, with the session token"| EP
  HOST -->|"asks and UI steps"| APP
```

- **The host runs inside the server.** [apps/engine/mcp/index.ts](../../apps/engine/mcp/index.ts)
  wraps [apps/engine/conduit-mcp/host.ts](../../apps/engine/conduit-mcp/host.ts) with the token store, the
  endpoint and window routing. This is what makes M4 possible.
- **The shim holds no logic.**
  [apps/engine/resources/conduit-mcp/conduit-mcp-shim.cjs](../../apps/engine/resources/conduit-mcp/conduit-mcp-shim.cjs)
  is a dependency-free relay the CLI spawns as its MCP server. It reads two environment
  variables, the endpoint and the session token, connects, and pipes messages. When the
  server restarts it reconnects and the server replays the handshake, so the CLI sees one
  uninterrupted connection (M5). The protocol is frozen in
  [apps/engine/contracts/shim-protocol.ts](../../apps/engine/contracts/shim-protocol.ts).
- **One endpoint per user-data folder**
  ([packages/workspace/conduit-mcp/endpoint-path.ts](../../packages/workspace/conduit-mcp/endpoint-path.ts)), so
  development and installed builds do not cross.

### A tool call, hop by hop

```mermaid
sequenceDiagram
  autonumber
  participant A as Agent CLI
  participant H as MCP host
  participant P as Policy
  actor O as Owner
  A->>H: tools/call open_session, through the shim
  Note over H: Token hash to session
  H->>P: decide (caller, tool, targets)
  alt allow
    P-->>H: allow
  else ask
    P-->>H: ask
    H->>O: Approval card
    O-->>H: Allow or Deny
    H->>P: Decide again at commit
    P-->>H: allow or deny
  else deny
    P-->>H: deny
  end
  H-->>A: Result, or a refusal with a stable code
```

- **Identity (M2).** The token is 32 random bytes generated per launch. Only its hash is
  stored ([apps/engine/mcp/token-file.ts](../../apps/engine/mcp/token-file.ts)). The host maps it to a
  session and rechecks on every use, so a connection that outlives its terminal speaks for
  nobody. A connection with no token sees no tools.
- **Handles.** Each session gets a short name such as `claude-3`, allocated from per-CLI
  counters that never reuse a number ([packages/workspace/conduit-mcp/handles.ts](../../packages/workspace/conduit-mcp/handles.ts)).
  The human is `you`.
- **Re-decide at commit.** If the owner changes policy while an approval is pending, the
  change applies to that call.

## Tool families

Defined in [packages/workspace/conduit-mcp/tool-policy.ts](../../packages/workspace/conduit-mcp/tool-policy.ts), with
schemas in [apps/engine/conduit-mcp/tool-schemas.ts](../../apps/engine/conduit-mcp/tool-schemas.ts).

| Family | Tools | Needs a window? | Implemented in |
|---|---|---|---|
| Messaging | `list_sessions`, `send_message`, `read_inbox`, `read_attachment`, `wait_sessions`, `read_guide` | No | [tools.ts](../../apps/engine/conduit-mcp/tools.ts), [session-waits.ts](../../apps/engine/conduit-mcp/session-waits.ts) |
| Requests to the human | `request_input`, `wait_request`, `withdraw_request`, `list_requests` | No | [request-service.ts](../../apps/engine/conduit-mcp/requests/request-service.ts) |
| Sessions | `list_agents`, `open_session`, `open_terminal`, `close_session`, `attach_folder` | No | [control-tools.ts](../../apps/engine/conduit-mcp/control-tools.ts) |
| Screen | `read_screen`, `send_input`, `focus_session` | Yes | [screen-tools.ts](../../apps/engine/conduit-mcp/screen-tools.ts) |
| Views | `open_file`, `close_files`, `open_review`, `open_diff`, `open_git_history`, `open_url` | Yes | [app-control-tools.ts](../../apps/engine/conduit-mcp/app-control-tools.ts) |
| Machines | `list_machines` | No | [machine-tools.ts](../../apps/engine/conduit-mcp/machine-tools.ts) |
| Library | `browse_library`, `search_library`, `read_library`, `submit_library_proposal`, `record_friction`, `read_friction` | No | Signed in: [engine-library.ts](../../apps/engine/network/session/engine-library.ts). Local folders: [library/service.ts](../../apps/engine/library/service.ts) |
| Tasks | `submit_worker_report`, `cancel_task` | No | [apps/engine/network/tasks/calls.ts](../../apps/engine/network/tasks/calls.ts) |

"Needs a window" matters for unattended work. Every family marked "No" runs with every window
closed. Tools that show something run in the window that owns the
caller's session, and the host reaches it through
[apps/engine/conduit-mcp/call-flow.ts](../../apps/engine/conduit-mcp/call-flow.ts).

## Messaging

**Store.** Messages are an append-only log with attachments stored by content hash
([apps/engine/conduit-mcp/permissions/store.ts](../../apps/engine/conduit-mcp/permissions/store.ts),
[store-fs.ts](../../apps/engine/conduit-mcp/permissions/store-fs.ts)). Each recipient has its own delivery state.
Priorities are `fyi`, `normal` and `urgent`.

**Delivery is pull, with a push nudge.** An agent reads its inbox with `read_inbox`. To tell
it there is something to read, Conduit types a fixed one-line notice into its terminal:

```mermaid
flowchart TB
  M["New message for agent B"] --> G{"Safe to type into<br/>B's terminal?"}
  G -->|yes| N["Type the fixed notice:<br/>new messages, use read_inbox"]
  G -->|no| W["Wait, then check again"]
  N --> E{"Still safe?"}
  E -->|yes| S["Press Enter"]
  E -->|no| W
  S --> R["B calls read_inbox"]
  W -->|"urgent, or still unread"| H["Tell the human"]
```

- **A second channel.** Every tool result an agent receives also ends with an unread-message
  line, so an agent that cannot take notices still finds out.
- **The notice carries no message content** ([notice-text.ts](../../apps/engine/conduit-mcp/notice-text.ts)).
  Peer-written text is never typed into a terminal, so one agent cannot inject keystrokes
  into another (M6).
- **The gate** ([notice-gate.ts](../../apps/engine/conduit-mcp/notice-gate.ts)) checks that the
  session is running and connected, quiet for a few seconds, not showing a prompt the notice
  would answer ([screen-verdict.ts](../../packages/workspace/conduit-mcp/screen-verdict.ts)), not holding an
  unsent draft ([draft-input.ts](../../packages/workspace/conduit-mcp/draft-input.ts)), and not notified in
  the last thirty seconds.
- **Typing goes through the single writer** described in
  [2. Terminal data path](02-terminal.md).
- **Waiting.** `wait_sessions` lets a lead block until a helper finishes a turn, exits, needs
  the human or sends a message. Timeouts are clamped to what the calling CLI will tolerate.

## Requests to the human

`request_input` is how an agent asks a structured question: confirm, choose, free text, or
review a draft. The same queue carries items Conduit raises itself, such as permission asks,
a session blocked on a prompt, or a failed auto-resume
([request-types.ts](../../packages/workspace/conduit-mcp/request-types.ts),
[request-sources.ts](../../apps/engine/conduit-mcp/requests/request-sources.ts)).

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
  ([request-waits.ts](../../apps/engine/conduit-mcp/requests/request-waits.ts)). Each CLI's budget is known
  ([call-flow.ts](../../apps/engine/conduit-mcp/call-flow.ts)). If the human has not answered by
  then, the call returns "still open" and the answer arrives later through the inbox.
- With no window open the request waits its full time, with a tray count and an OS
  notification.
- Caps per requester and per hour stop a looping agent from flooding the queue
  ([request-queue.ts](../../apps/engine/conduit-mcp/requests/request-queue.ts)).
- Requests are persisted in `requests.json`
  ([request-file.ts](../../apps/engine/conduit-mcp/requests/request-file.ts)).

## Policy

Every tool call is decided by one function,
[policy-engine.ts](../../packages/workspace/conduit-mcp/policy-engine.ts). The current design is the
[policy and permissions spec](../specs/2026-11-14-policy-and-permissions.md).

### The decision pipeline

```mermaid
flowchart TB
  C["Tool call: who, tool, targets"] --> F{"1. Floors"}
  F -->|"switch off, or a remote<br/>caller lacks the capability"| D1([Deny])
  F -->|"a local agent messaging<br/>or asking the human"| A1([Allow])
  F -->|"neither"| X{"2. Explicit denies"}
  X -->|"an exception or<br/>session denial matches"| D2([Deny])
  X -->|"none"| G{"3. Grants"}
  G -->|"a live grant matches"| A2([Allow])
  G -->|"none"| R{"4. Role of the most<br/>specific assignment"}
  R -->|on| A3([Allow])
  R -->|off| D3([Deny])
  R -->|ask| Q["Ask the human"]
  Q -->|"Allow once, or Allow for…"| A4([Allow])
  Q -->|Deny| D4([Deny])
```

- **Roles.** A role (called a profile in code) maps each tool to off, ask or on, with two
  qualifiers: whether the caller's session must be on screen, and how far the tool may reach
  (itself, sessions it opened, its window, any). Three are built in: Observer, Worker and
  Lead ([policy-profiles.ts](../../packages/workspace/conduit-mcp/policy-profiles.ts)).
- **Assignments.** A role is assigned at three levels, most specific first: one session, one
  CLI, the default.
- **Grants.** "Allow for…" creates a grant with a subject, a scope and a lifetime
  ([grant-store.ts](../../packages/workspace/conduit-mcp/grant-store.ts)). Session-scoped grants fade if
  unused.
- **Several targets.** When a call touches several sessions, the strictest decision wins.
- **Fail closed.** If the policy file cannot be read, every agent is treated as an Observer
  ([policy-service.ts](../../apps/engine/conduit-mcp/permissions/policy-service.ts)).
- **Storage.** `conduit-mcp/policy.json` in user data
  ([policy-file.ts](../../packages/workspace/conduit-mcp/policy-file.ts)).

### One gate, not two (M3)

Agent CLIs have their own permission prompts for MCP tools. If both prompted, the human would
approve the same action twice. Conduit removes the CLI's prompt for Conduit's tools only, by
allow-listing them in each CLI's configuration or launch flags
([cli-permissions.ts](../../apps/engine/conduit-mcp/permissions/cli-permissions.ts)), and makes its own policy
the single decision
([single-gate spec](../specs/archive/2026-10-31-conduit-mcp-single-gate.md)).

A role can also set the CLI's own native posture at launch, for Claude Code and Codex: an
Observer launches in a read-only or plan mode, a Lead with edits accepted
([policy-native.ts](../../packages/workspace/conduit-mcp/policy-native.ts),
[apps/engine/agents/native-launch.ts](../../apps/engine/agents/native-launch.ts)). This is opt-in per assignment.

### Activity log (M7)

Every decision is recorded with its trace: which floor, deny, grant or rule decided it
([activity-log.ts](../../packages/workspace/conduit-mcp/activity-log.ts)). A second lane records what agents
did natively, observed through Claude hooks and the Codex rollout log. No message bodies or
file contents are kept. The log is capped by age and size.

## Library

The Library lets an agent read skills, instructions and notes that the owner approved, on any
machine in the network. An agent can also propose a change, which a person reviews before it
applies, and record what went wrong in the friction log. Conduit Cloud holds it and each Engine keeps a sealed copy of what its
owner may read, so reading works offline for a limited time
([apps/engine/library/mirror.ts](../../apps/engine/library/mirror.ts)). The design is the
[network Library spec](../specs/archive/2026-12-22-network-library.md).

## Installing into each CLI

There are two ways an agent CLI learns about the endpoint:

- **Per launch.** For CLIs that accept it, Conduit passes the MCP server on the command line
  each time it starts the agent ([apps/engine/agents/mcp-launch.ts](../../apps/engine/agents/mcp-launch.ts)). Nothing on
  disk is changed.
- **A static entry.** For CLIs that only read a config file, and for agents started by hand
  in a shell, Settings › MCP writes a `conduit` entry into the CLI's own config
  ([install-targets.ts](../../apps/engine/conduit-mcp/install/install-targets.ts),
  [install-entries.ts](../../packages/workspace/conduit-mcp/install-entries.ts)). The entry contains no
  endpoint and no token. Both come from the terminal's environment, so the same entry is
  inert outside Conduit.

The installer classifies what is already there, backs it up, writes atomically, and repairs
entries left by older versions ([install.ts](../../apps/engine/conduit-mcp/install/install.ts)).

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

Next: [5. Network](05-network.md)
