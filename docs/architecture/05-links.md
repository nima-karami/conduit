# 5. Links

[← Architecture overview](README.md) · Previous: [4. Conduit MCP](04-conduit-mcp.md) · Next:
[6. Workbench](06-workbench.md)

A link joins two Conduit servers. It lets you run and watch agents on another of your own
machines, and lets another person exchange messages with agents you choose to share. This
page covers the topology, how a link is set up, what travels over it, and how trust is
limited.

The design records are the [network spec](../specs/2026-11-14-conduit-network.md), the
[remote SSH spec](../specs/archive/2026-11-16-remote-ssh.md) and the
[connections UX spec](../specs/archive/connections-ux.md).

## Requirements

| # | Requirement | Why |
|---|---|---|
| L1 | No accounts, no hosted service, no relay | R7. A relay would hold everyone's traffic metadata |
| L2 | Reaching your own machine needs only working SSH to it | People already have SSH set up. No admin rights, no firewall changes |
| L3 | Nothing listens on a public interface | A desktop app must not open the machine to the network |
| L4 | Two trust levels, fixed when the link is made: **own** and **guest** | Your own laptop and a colleague are different threats |
| L5 | A guest reaches only what you share, and you can revoke at once | The owner stays in control |
| L6 | Agents survive drops and sleep; messages arrive exactly once; actions are never replayed | Laptops sleep. A replayed "open a session" would open two |
| L7 | No credentials or subscription material cross a link | Linking machines must not share your model-provider login |

## Topology

The rule is federation: **servers talk to servers**. An app only ever talks to its own local
server.

```mermaid
flowchart LR
  subgraph A["Machine A — where you sit"]
    AppA["Electron app"]
    SrvA["Conduit server"]
    HcA["conduit-hc"]
    AppA <-->|C2| SrvA
    SrvA <--> HcA
    AppA -.->|observe| HcA
  end
  subgraph B["Machine B — your other machine"]
    SrvB["Conduit server<br/>(headless, same code)"]
    HcB["conduit-hc"]
    AgB["Agents on B"]
    SrvB <--> HcB
    HcB <--> AgB
  end
  subgraph G["A guest's machine"]
    SrvG["Their Conduit server"]
  end
  SrvA <==>|"link over SSH stdio"| SrvB
  SrvA <==>|"link over TLS 1.3,<br/>pinned certificates, messages only"| SrvG
```

- The remote side is the same server described in [1. Process model](01-process-model.md),
  running with no app. This is why the server is built from ports.
- A remote terminal does not use the direct `hc` → app path. Its output travels
  `hc` on B → server B → link → server A → app. The local shortcut is not available across
  machines.
- The composition root is [server/network/index.ts](../../server/network/index.ts). App
  requests arrive through [server/network/c2.ts](../../server/network/c2.ts).

## Two transports, one protocol

| | SSH stdio | TLS |
|---|---|---|
| Used for | Your own machines | Guests |
| Carries | A plain byte stream over the `ssh` process's stdin and stdout | TLS 1.3 with mutual certificates |
| Authenticates the machine | SSH host keys, then a signed proof | A certificate pinned at pairing |
| Listens on | Nothing | Loopback, private-range and tailnet addresses only ([bind-addresses.ts](../../src/network/bind-addresses.ts)) |

Both carry the same frames: a four-byte length followed by JSON
([frame-codec.ts](../../src/network/frame-codec.ts)).
[server/network/link-connection.ts](../../server/network/link-connection.ts) takes any byte
stream, so it does not know which transport it is on.

### Adding your own machine over SSH

```mermaid
sequenceDiagram
  autonumber
  actor You
  participant A as Server A
  participant SSH as ssh (your client)
  participant B as Machine B

  You->>A: Add machine: an SSH host name
  A->>SSH: One-shot probes: shell family, OS, what is installed
  SSH->>B: run fixed scripts
  A->>SSH: Install a pinned Node, conduit-hc and the server bundle<br/>into B's user folder. Verify SHA-256
  A->>SSH: Start the server on B (scheduled task or systemd scope)
  A->>SSH: ssh -T … node main.js --link-stdio
  SSH->>B: Bridge: read the server's per-start secret,<br/>connect to its local socket
  B-->>A: hello (machine id, server key, protocol version)
  A-->>B: hello
  A->>B: hello.proof — signature over both ids and the peer's nonce
  B->>A: hello.proof
  Note over A,B: Link is up. B's identity is pinned on A
```

- **Bootstrap** is [server/network/bootstrap.ts](../../server/network/bootstrap.ts). The
  scripts it runs on B are constants. Values are passed only as encoded arguments, and
  commands can be built only through the builders in
  [src/network/remote-scripts.ts](../../src/network/remote-scripts.ts), so nothing a user
  types is spliced into a remote command line.
- **The SSH command** is fixed in [src/network/ssh-argv.ts](../../src/network/ssh-argv.ts):
  batch mode, no agent forwarding, no port forwarding, keep-alives every five seconds.
- **The bridge** on B ([server/lifecycle/link-stdio-bridge.ts](../../server/lifecycle/link-stdio-bridge.ts))
  proves to B's server that this stream arrived through a login as the same user, by
  presenting a secret only that user can read. B admits the stream only then
  ([server/network/stdio-link-endpoint.ts](../../server/network/stdio-link-endpoint.ts)).
- **Prompts.** If SSH needs a password or a host-key confirmation, Conduit opens a visible
  terminal running `ssh` so you answer it yourself, and reuses that connection
  ([server/network/needs-person.ts](../../server/network/needs-person.ts)). Conduit never
  stores an SSH secret, never weakens host-key checking and never edits `known_hosts`.

### Pairing with a guest

1. You start an invite. A pairing port opens for ten minutes and Conduit shows an address
   plus three words ([src/network/guest-invite.ts](../../src/network/guest-invite.ts)).
2. The guest pastes the invite. Both servers exchange keys with a commit-then-reveal step
   ([src/network/pairing-protocol.ts](../../src/network/pairing-protocol.ts)).
3. Both people see the same short word sequence and confirm it matches. This is what stops
   someone in the middle.
4. Each side stores the other's key. From then on the guest's server dials yours over TLS
   and yours only accepts ([src/network/link-policy.ts](../../src/network/link-policy.ts)).

## The link protocol

The contract is [src/contracts/link-protocol.ts](../../src/contracts/link-protocol.ts).

| Group | Frames | Purpose |
|---|---|---|
| Handshake | `hello`, `hello.proof`, `ping`, `pong`, `bye`, `revoked`, `caps` | Identity, version, liveness, capability changes |
| Messages | `msg`, `ack`, `receipt` | Agent and human messages across machines |
| Monitor | `snapshot` | What sessions the peer has, as far as it may show |
| Terminal view | `view.*` | Watch a remote terminal |
| Drive | `drive.*` | Type into and resize a remote terminal |
| Routed tools | `call`, `call.result` | Run an MCP tool on the other machine |
| Files and Git | `fs.*`, `git.*` | Remote file tree, editing, and read-only Git |
| Requests | `request.*` | Answer a remote agent's question from here |
| Policy | `policy.*` | Push the rules machine B enforces |

**Versioning.** The protocol has a major and a minor number. A different major ends the link.
Each feature is tied to a minimum minor; if the peer is older, the request is refused locally
and never sent. Frames a side does not recognise from a newer minor are skipped.

**Liveness and reconnect.** Pings every five seconds; the link is degraded after ten seconds
of silence and down after twenty ([src/network/link-state.ts](../../src/network/link-state.ts)).
Redials back off from one second to a minute, and a wake from sleep redials at once.

**What is replayed after a drop (L6):**

| Kind | After reconnect |
|---|---|
| Messages | Resent from an outbox. The receiver discards duplicates by id |
| Session snapshot | Sent fresh |
| File and Git watches | Re-subscribed |
| Tool calls, file saves, answers, policy pushes | Never replayed. The caller gets "peer unreachable" and decides |

## What works over a link

```mermaid
flowchart TB
  subgraph Own["Own machine over SSH"]
    O1["See its sessions in your sidebar"]
    O2["Watch and type into its terminals"]
    O3["Open sessions there from an agent or the UI"]
    O4["Browse and edit files, review Git changes"]
    O5["Answer its agents' questions"]
    O6["Set the rules it enforces"]
  end
  subgraph Guest["Guest over TLS"]
    G1["Exchange messages and files with the sessions you shared"]
  end
```

- **Remote sessions and routed tools.** An agent on A calls `open_session` with a machine
  name. The call crosses as a `call` frame carrying only the caller's handle. B rebuilds the
  caller's identity from the link itself, never from the frame, and runs the call through
  the same policy path as a local one ([server/network/calls.ts](../../server/network/calls.ts),
  [src/conduit-mcp/remote-routing.ts](../../src/conduit-mcp/remote-routing.ts)).
- **Terminal view and drive.** [server/network/view-relay.ts](../../server/network/view-relay.ts)
  observes the terminal on B and streams it. Typing is a separate capability, rechecked on
  every frame ([server/network/drive.ts](../../server/network/drive.ts)). In the app, remote
  panes are driven by [electron/remote-panes.ts](../../electron/remote-panes.ts).
- **Files and Git.** B serves files only to the machine that connected to it over SSH, only
  inside the session's folders, never from a deny list of credential locations
  ([src/network/fs-deny.ts](../../src/network/fs-deny.ts)), and with symbolic links
  rechecked ([server/network/fs-serve.ts](../../server/network/fs-serve.ts)). A save carries
  the hash of the content it was based on, so a concurrent change is a conflict and not an
  overwrite. Git over a link is read-only
  ([server/network/git-serve.ts](../../server/network/git-serve.ts)).
- **Messages.** [server/network/messaging.ts](../../server/network/messaging.ts) keeps an
  outbox with acknowledgements and receipts.

## Trust and permissions

**Identity.** Each server has its own signing key, and its machine id is derived from that
key ([server/network/identity.ts](../../server/network/identity.ts)). If a known machine
presents a different key, the link goes to an identity-changed state and nothing crosses
until you resolve it.

**A remote caller is a distinct kind of principal**
([src/contracts/remote-principal.ts](../../src/contracts/remote-principal.ts)): a handle, a
machine id, a trust level and whether it is the controller. The policy engine in
[4. Conduit MCP](04-conduit-mcp.md) treats it differently from a local agent:

| Caller | What it may do by default |
|---|---|
| The machine that connected to B over SSH (the controller) | Lead role on B. It already has a shell there, so pretending otherwise would be theatre |
| Another of your own machines | Worker role, with opening and closing sessions set to ask |
| A guest | Send messages to shared sessions. Nothing else, enforced by a capability floor and a frame allow-list |

**Policy is decided twice.** A's policy decides whether the call may leave. B's rules decide
whether it may run. B's rules live on B and are pushed from A with a revision check
([server/network/policy.ts](../../server/network/policy.ts),
[src/contracts/remote-policy.ts](../../src/contracts/remote-policy.ts)).

**Guests** are limited in depth, not only by policy:

- The set of frames a guest link accepts is a short allow-list
  ([src/network/link-policy.ts](../../src/network/link-policy.ts)).
- You share individual sessions or a whole Space, at a level of none, message or tasks
  ([src/network/guest-access.ts](../../src/network/guest-access.ts)).
- Guests see a session's handle and label, not its screen.
- Traffic and daily volume are rate-limited
  ([server/network/guest-pacing.ts](../../server/network/guest-pacing.ts),
  [server/network/guest-quota.ts](../../server/network/guest-quota.ts)).
- Every crossing is written to an audit log
  ([server/network/audit-log.ts](../../server/network/audit-log.ts)).

## Alternatives we rejected

| Alternative | Why not | Recorded in |
|---|---|---|
| A hub or relay service | The costliest to run, and it would see who talks to whom (L1). Kept only as a possible later transport | [Network spec](../specs/2026-11-14-conduit-network.md), §3 |
| Let a remote app connect to a server's C2 channel | Handing someone C2 hands them the whole machine, and it has no place for agent-to-agent messaging | Network spec, §3 |
| TLS pairing for your own machines too | Pairing per machine and a firewall prompt on each, when SSH is already set up (L2). Built, then parked behind a flag | [Remote SSH spec](../specs/archive/2026-11-16-remote-ssh.md), RS-D1 and RS-D3 |
| Forward a local port over SSH, as editors do | Windows SSH has no stream-local forwarding, and a forwarded port is one more listener (L3) | Remote SSH spec, RS-D1 |
| Use the terminal runtime's own remote feature | A second control path with no policy, no audit and no files | Remote SSH spec, RS-D1 |
| A zero-install mode that drives a raw SSH shell | No identity, no policy, no reconnect. Even "light" mode runs the headless server | Remote SSH spec |
| A password-authenticated key exchange for pairing | It means owning subtle cryptographic code. Comparing words out loud is simpler; the residual risk is someone who confirms without comparing | Network spec, §6.5 |
| Replay tool calls after a drop | A replayed action can happen twice (L6) | [src/contracts/link-protocol.ts](../../src/contracts/link-protocol.ts) |

## Trade-offs and known limits

- **Own trust is high.** A machine you link over SSH can do on the other what you could do
  there with a shell.
- **Guest isolation is policy, not a sandbox.** The "tasks" sharing level only changes the
  instruction line the agent receives. It is advisory.
- **No offline delivery.** A message for a machine that is down waits in the sender's outbox
  for up to a day.
- **Remote terminals take the long path** through two servers, so they are slower than local
  ones.
- **Agent hints still say "Machines"** where the UI now says Links, in
  [src/conduit-mcp/machine-errors.ts](../../src/conduit-mcp/machine-errors.ts).

Next: [6. Workbench](06-workbench.md)
