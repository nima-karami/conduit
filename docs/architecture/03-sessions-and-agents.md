# 3. Sessions and agents

[← Architecture overview](README.md) · Previous: [2. Terminal data path](02-terminal.md) ·
Next: [4. Conduit MCP](04-conduit-mcp.md)

A terminal is bytes in and bytes out. A session is what Conduit knows about one: which agent
it runs, where, for which project, what conversation it holds, and whether it needs you. This
page covers that model, the launch sequence, how status is worked out, and how sessions come
back after a restart.

## Requirements

| # | Requirement | Why |
|---|---|---|
| S1 | Any command is an agent. No cooperation from the CLI is required | New CLIs appear monthly. Conduit must run one it has never heard of |
| S2 | "Needs you" is trustworthy | A false alarm trains the owner to ignore the list. A missed one leaves an agent stalled for hours |
| S3 | Identity cannot be claimed | An agent must not be able to speak as another session |
| S4 | A launch is never decided from silence | A slow spawn must not become a duplicate agent or a lost one |
| S5 | A relaunch continues the same conversation where the CLI allows | Losing an agent's context is the real cost of a restart |
| S6 | Sessions survive the app, and are remembered across a reboot | See [1. Process model](01-process-model.md) |

## Data model

```mermaid
erDiagram
  SPACE ||--o{ SESSION : groups
  LAUNCHER ||--o{ SESSION : "launched from"
  SESSION ||--o{ SESSION : "opened (lead → helper)"
  SESSION ||--o| CONVERSATION : resumes
  SESSION ||--o{ LAUNCH : "one per start"
  LAUNCH ||--|| TOKEN : "identity for MCP"
  LAUNCH ||--o| TERMINAL : "runs in (hc)"

  SPACE {
    string id
    string name
    int order
  }
  LAUNCHER {
    string id
    string command
    string kind
  }
  SESSION {
    string id
    string name
    string agentId
    string home
    string status
  }
  LAUNCH {
    int generation
    string launchId
  }
  TOKEN {
    string sha256
    string state
  }
```

- **Session** is defined in [src/types.ts](../../src/types.ts). Its persisted part is small:
  identity, name, agent, home folder and extra folders, Space, status, the conversation
  reference, the role brief, and who opened it. Everything about what it is doing right now
  (busy, needs attention, last line, repository state) is runtime-only and is stripped before
  writing ([src/persistence.ts](../../src/persistence.ts)).
- **Status** has three values: `running`, `exited` and `stale`. Stale means "we remember this
  session, but no terminal is known to be running for it".
- **Space** is called a project in code ([src/project-store.ts](../../src/project-store.ts)).
- **Launcher** is the thing you pick in the New session dialog. Launchers come from four
  sources: the optional `agents.json` ([src/config.ts](../../src/config.ts)), saved custom
  commands, agent CLIs detected on `PATH`, and detected shells
  ([src/launchers.ts](../../src/launchers.ts)). An agent definition is just a command and
  arguments (S1).
- **Launch** is one start of a session. Each has a generation number and a launch id, and
  gets its own token. The generation is how every other part of the system tells "this
  session, now" from "this session, before the relaunch".

The model class, [src/session-manager.ts](../../src/session-manager.ts), is a pure store. It
spawns nothing. The server's domain layer,
[server/domain/index.ts](../../server/domain/index.ts), drives it.

### Who writes what

The server is the only writer of session state. Each file carries its own version number
([src/contracts/session-identity.ts](../../src/contracts/session-identity.ts)).

| File in user data | Holds | Writer |
|---|---|---|
| `sessions.json` | Sessions | Server |
| `projects.json` | Spaces | Server |
| `launchers.json` | Custom launchers and usage | Server |
| `scheduler.json` | Timed messages and auto-resume jobs | Server |
| `server-settings.json` | Settings the server acts on | Server |
| `conduit-mcp/` | Tokens, handles, messages, requests, policy | Server, see [4. Conduit MCP](04-conduit-mcp.md) |
| `scrollback-<id>.json` | Terminal history | Server, see [2. Terminal data path](02-terminal.md) |
| `settings.json` | UI settings | App |
| `agents.json` | Optional agent definitions | The user, by hand |

The app adds only what it computes itself, such as repository state, as an in-memory overlay
on the server's view ([electron/app-session-store.ts](../../electron/app-session-store.ts)).

## Launching a session

Creating and starting are two steps. Create records the session. Start runs the program, and
happens when a pane first has a size, or immediately when an agent opened the session with no
window.

```mermaid
sequenceDiagram
  autonumber
  participant UI as Renderer
  participant App as Electron main
  participant Dom as Server domain
  participant MCP as MCP host
  participant Id as Agent identity adapter
  participant RT as Runtime → conduit-hc

  UI->>App: openRepo (folder, launcher, Space, brief)
  App->>Dom: sessions.create
  Dom->>Dom: Validate agent, folder, brief. Record the session
  Dom-->>App: sessions.opened event
  UI->>App: term:start with the pane's size
  App->>Dom: sessions.start
  Dom->>Dom: Wait for reconcile and the folder check
  Dom->>Dom: Build the launch spec: command, args, env, cwd
  Dom->>Id: Plan: fresh, resume or attach?
  Dom->>Dom: Persist generation + launch id BEFORE spawning
  Dom->>MCP: Prepare launch: reserve a token, add MCP wiring and hooks
  Dom->>Id: Add identity args (session id or resume id)
  Dom->>RT: Spawn the terminal
  RT-->>Dom: Running
  Dom-->>App: sessions.changed
```

The steps that carry the design:

- **Launch spec.** [src/launch-spec.ts](../../src/launch-spec.ts) turns a launcher and a
  folder into a concrete command line, and refuses with a reason if the folder is missing or
  the command cannot be found.
- **Persist before spawn (S4).** The generation and launch id are written to disk before the
  terminal is started. If the server dies in between, the next server can tell whether the
  launch happened by asking `hc`, and marks anything it cannot settle as unconfirmed.
- **MCP wiring.** [src/mcp-launch.ts](../../src/mcp-launch.ts) adds the per-CLI flags that
  point the agent at Conduit's MCP endpoint, and the token goes into the terminal's
  environment. See [4. Conduit MCP](04-conduit-mcp.md).
- **Role brief.** An optional instruction file for the agent, stored per agent and passed in
  the way each CLI accepts ([src/role-brief.ts](../../src/role-brief.ts),
  [src/role-brief-host.ts](../../src/role-brief-host.ts)).
- **Native permissions.** A role can opt in to launching Claude Code or Codex with a matching
  permission mode ([src/native-launch.ts](../../src/native-launch.ts)).

### Agent adapters

Conduit runs every CLI the same way. Two get deeper integration through an adapter, because
they expose enough to do it reliably:

| Capability | Claude Code | Codex | Any other CLI |
|---|---|---|---|
| Runs in a terminal | Yes | Yes | Yes |
| MCP tools | Per-launch flag | Per-launch flags | Through a one-time install into the CLI's config |
| Exact conversation resume | `--session-id` / `--resume` ([src/agent-identity/claude.ts](../../src/agent-identity/claude.ts)) | App-server wrapper and rollout files ([src/agent-identity/codex.ts](../../src/agent-identity/codex.ts)) | No |
| Structured signals | Hooks ([src/claude-hook-settings.ts](../../src/claude-hook-settings.ts), [src/claude-signals.ts](../../src/claude-signals.ts)) | Rollout log ([src/codex-rollout.ts](../../src/codex-rollout.ts)) | No |
| Auto-resume after a usage limit | Yes | Yes | No |

The adapter contract is
[src/contracts/agent-identity.ts](../../src/contracts/agent-identity.ts). Claude Code's hooks
are supplied as a settings file Conduit owns and passes at launch, so the user's own settings
are not edited. Hook events travel to the server over the same local socket the MCP shim
uses ([src/contracts/hook-protocol.ts](../../src/contracts/hook-protocol.ts)). Fixtures that
pin both formats are in [test/fixtures/claude-hooks](../../test/fixtures/claude-hooks) and
[test/fixtures/codex-rollout](../../test/fixtures/codex-rollout).

An agent typed by hand into a shell is recognised afterwards from what was typed
([src/conduit-mcp/typed-command.ts](../../src/conduit-mcp/typed-command.ts)) and bound to
that session.

## Status and attention

The question the product exists to answer is "which one needs me?". The answer is assembled
from several sources, in a fixed order of trust.

```mermaid
flowchart TD
  subgraph Sources
    O["Program's own status report<br/>(OSC 7501, decoded by hc)"]
    H["Output heuristics<br/>src/session-activity.ts"]
    K["Stuck-screen rules<br/>src/cli-stuck-screens.ts"]
    L["Limit signals from hooks and rollout<br/>server/domain/limit-monitor.ts"]
    Q["Open requests and permission asks<br/>(MCP)"]
    B["Terminal bell"]
  end
  A["Attention service<br/>server/attention/index.ts"]
  O -->|preferred when present| A
  H -->|"fallback only when the program does not report"| A
  K --> A
  L --> A
  B --> A
  A --> F["Per-session facts:<br/>busy, needsAttention, reason, completions"]
  F --> SB["Sidebar state<br/>src/sidebar-state.ts"]
  Q --> SB
  F --> E["attention.edge event"]
  E --> OS["OS notification + taskbar flash<br/>(only if no window is focused)"]
  F --> TR["Tray counts<br/>src/tray-counts.ts"]
  SB --> NY["Needs you list<br/>src/attention.ts"]
```

### Sources, in order of trust

1. **The program's own report.** Some CLIs emit a status escape sequence: idle, working,
   done, error, or blocked on a permission, a question or sign-in. `hc` decodes it and the
   server uses it unchanged. Measured so far: Claude Code reports blocked for permission and
   question prompts, and OpenCode for permission prompts
   ([measurement](../runs/2026-11-14-CON-21/osc7501.md)). When a program reports, the
   heuristics below are ignored for it.
2. **Output heuristics**, for everything else.
   [src/session-activity.ts](../../src/session-activity.ts) treats a session as having
   finished a run only if the run lasted at least two seconds or produced at least a
   kilobyte, and was then quiet for four seconds. Output in the first five seconds after
   launch is ignored. "Output stopped" alone is never enough (S2).
3. **Stuck screens.** For known CLIs the server reads the headless screen after new output
   and matches a small rule set: usage limit reached, a rate-limit prompt, a provider error,
   an update prompt ([src/cli-stuck-screens.ts](../../src/cli-stuck-screens.ts),
   [src/limit-rules.ts](../../src/limit-rules.ts)).
4. **Structured limit signals** from Claude hooks and the Codex rollout log, which drive
   auto-resume.

Hooks and transcripts deliberately do not drive working and idle. They feed conversation
identity, limit detection and the activity log.

### From facts to one state

[src/sidebar-state.ts](../../src/sidebar-state.ts) reduces the facts to the state shown in
the sidebar, first match wins:

| State | When |
|---|---|
| Stopped | The session is not running |
| Needs you | There is an attention reason, or an open request or permission ask |
| Working | Busy |
| Done | It has completed runs the owner has not seen yet |
| Idle | Otherwise |

Only seeing a session acknowledges it. Typing into it does not, because typing happens in the
session you are already looking at.

### Routing

- **In the window:** the sidebar, the status bar count, and the Needs you pane, ordered by
  [src/attention.ts](../../src/attention.ts). Snooze hides a session for ten minutes and
  changes presentation only.
- **Outside the window:** an OS notification and taskbar flash, raised only when the setting
  is on and no Conduit window has focus
  ([src/os-attention.ts](../../src/os-attention.ts)). Agent-written text never appears in the
  notification body.
- **With no window at all:** the Windows tray shows counts, sent from the server through the
  supervisor.

## Auto-resume and timed messages

Both are server-side timers ([src/scheduler.ts](../../src/scheduler.ts),
[src/scheduler-store.ts](../../src/scheduler-store.ts)), so they work with the app closed.

- **Timed message:** the owner schedules text to be typed into a session later.
- **Auto-resume:** when Claude Code or Codex reports a usage limit with a reset time, the
  server schedules a continue message for just after the reset
  ([server/domain/limit-monitor.ts](../../server/domain/limit-monitor.ts)). If it cannot be
  sure the agent resumed, it raises a Needs you item instead of guessing.

A job that comes due while its terminal is not running waits and fires when the terminal
starts. The contract is [src/contracts/scheduler.ts](../../src/contracts/scheduler.ts).

## Restore

| After | What happens |
|---|---|
| App restart | Nothing to restore: the server kept everything. The renderer marks current completions as seen so it does not show false Done states |
| Server restart | Reconcile against `hc`. Live terminals are adopted as running and their agent identity reattached. Unsettled launches are unconfirmed, with Retry and Discard. Everything else is stale |
| Reboot | No terminals exist, so every session loads stale. Relaunch is manual or automatic by setting ([src/stale-sessions.ts](../../src/stale-sessions.ts)). A relaunch replays scrollback and, for Claude Code and Codex, resumes the exact conversation or refuses with a reason |

## Alternatives we rejected

| Alternative | Why not | Recorded in |
|---|---|---|
| A chat UI on a model SDK, with no terminal | Needs a billed API key and abandons the CLIs (S1) | [docs/specs/INDEX.md](../specs/INDEX.md) |
| Heuristics for every program, ignoring self-reports | A program that says it is blocked knows better than a timer | [Architecture spec](../specs/archive/2026-11-01-three-process-architecture.md), D34 |
| Self-reports only | Most CLIs report nothing, and shells never will | Architecture spec, D34 |
| Treat "output stopped" as "finished" | It fired on every pause. Replaced by the run-length and quiet thresholds | [Attention signal quality spec](../specs/archive/2026-08-21-attention-signal-quality.md) |
| Detect prompts by matching screen text for every CLI | Unmeasured and brittle. Only the small stuck-screen rule set exists | [CON-21 measurement](../runs/2026-11-14-CON-21/osc7501.md) |
| Inspect the process tree to label a session | Slow and platform-specific for a cosmetic gain | [src/types.ts](../../src/types.ts) |
| Trust a terminal's labels for identity | Labels can be set by anything that can reach the runtime. Only the token counts (S3) | [src/contracts/session-identity.ts](../../src/contracts/session-identity.ts) |
| Keep tokens in memory only | Every surviving agent became a stranger after a server restart. Token hashes are persisted instead | Architecture spec, D15 |
| Typing into a session acknowledges it | You type into the session you are looking at; it carries no information | [server/attention/index.ts](../../server/attention/index.ts) |

## Trade-offs and known limits

- Two status paths exist side by side, the report and the heuristics. A CLI that starts
  reporting changes path without any change in Conduit.
- Only a few CLIs have been measured for status reports. Claude Code's startup trust dialog
  is not reported.
- Stuck-screen rules depend on each CLI's wording and need updating when a CLI changes it.
- The Codex rollout format is not a public contract and can change.

Next: [4. Conduit MCP](04-conduit-mcp.md)
