# ADR 0008: One Conduit network: cloud control plane, engines as nodes

**Status:** accepted 2026-12-22 by the owner; built and shipped in v0.83.0 (see As built) · **Date:** 2026-12-22
**Specs:** `docs/specs/archive/2026-12-22-network-core.md`, `docs/specs/archive/2026-12-22-network-people-and-access.md`,
`docs/specs/archive/2026-12-22-network-library.md` · **Whiteboard:** https://claude.ai/artifact/FTxKLhqVNFV2ssKsRDLMB5
**Design canvas:** https://claude.ai/artifact/Uxi8ZiJTXqXt6GEcttbz6J
**Replaces:** the link topology in `docs/architecture/05-links.md` (rules L1 and L2), requirement R7 ("no hosted service, no accounts, no relay")
in `docs/architecture/README.md`, and the enrollment design in `docs/specs/archive/2026-12-20-conduit-network.md`. ADR 0007's process split stays.

## Context

Conduit joins machines in two ways today: SSH links to your own machines, and user links to other people.
Branch `network/build` adds a third, with device keys, passphrases and a signed device list the owner
carries by hand. Each has its own setup, screens and limits. The owner wants one network that a person
signs in to, where the machine and the client in use don't matter.

## Terms

| Term | Meaning |
|---|---|
| **Conduit Cloud** | The hosted control plane: identity, access control, directory and presence, relay, Library |
| **Engine** | The background program that runs agents and serves their terminals, files and Git |
| **Node** | A machine whose engine has joined a network. The interface says "machine" |
| **Client** | The interface, in a browser or in the Desktop window |
| **Conduit Full** / **Conduit Lite** | Desktop plus Engine / the Engine alone |
| **Relay** | The part of Conduit Cloud that carries live traffic between clients and engines |
| **Attach** | Open a session's live terminal, files and changes |

## Decisions

1. **One hosted control plane.** Everyone signs in to Conduit Cloud with OAuth (GitHub or Google), then
   optionally a passkey. Nobody runs a server. Device keys exist, but software makes, stores and
   rotates them; no person sees, copies or names one.
2. **All work happens in the engine.** Terminals, files, Git, search, language servers and previews are
   served by the engine. Work that lives in `apps/desktop/main` moves there. Desktop keeps only what needs
   the operating system: window, tray, global shortcuts, notifications, updates and system pickers.
3. **One client, two ways to get it.** The browser and Desktop run the same interface code. The separate
   `apps/web` interface is removed. It has two full-window views, Dashboard and Editor, that share only the app bar.
   The layout is in [UX §5](../UX.md#5-places).
4. **Engines and clients never connect directly.** Everything between machines goes through the relay.
   Traffic is encrypted between its two ends. A client attached to the engine on its own computer stays local
   and needs no cloud. Each live connection generates its own temporary P-256 encryption key.
   The device signs the public key, Cloud origin, device id, connection epoch and expiry.
   Peers verify the record before sending and refuse a missing, invalid or expired record.
   The private key stays in memory and is discarded on disconnect. Later loss of a device key
   alone cannot open recorded live traffic. Offline mail still uses the device's persistent
   encryption key because the recipient may be disconnected when mail is sent.
5. **An agent talks only to its own engine.** It uses the same Conduit tools for local and remote work.
   Its engine routes the request, and the target engine decides whether to allow it.
6. **The network is a graph with no hierarchy.** Machines are places where agents run. "Leads" is a
   relation belonging to one task, not to an agent or a machine. An agent can lead some agents while it
   works for another. The interface shows this as lists, not a drawn graph.
7. **Delegation can't loop.** A task carries the chain of agents it passed through. An engine refuses to
   give a task to an agent already in its chain. Messages in either direction stay allowed. This stops
   accidental loops. An agent that presents the same work as a new task isn't detected.
8. **The engine enforces access.** Conduit Cloud stores and distributes roles and grants; the engine that
   owns the resource checks every remote action. An engine that can't confirm current access refuses it.
9. **Only a machine's owner opens it to others.** No network role, the network owner's included, grants
   access to someone else's machine. Browsing a machine's folders needs the right to start agents on it.
10. **Control is full control.** Someone given Control of a session can do everything its owner can do in it, including using
    its Conduit tools to reach the owner's other machines and agents, and the machine's system account. Conduit says so before
    control is given and adds no limit afterwards (owner, 2026-12-22). Ending it stops the person's access through Conduit, not
    programs they left running.
11. **The cloud keeps no session content.** It can read the session directory (names, machines, states and
    connections, listed in Network core §3), and the Library with its proposals and friction log. A message
    or report for an offline machine is held sealed, so only its recipient can open it, until it is
    delivered.
12. **One Library.** The folder-based Library and the signed Library from `network/build` become one,
    kept in Conduit Cloud. Approving a change needs a passkey.
13. **SSH links and user links are deleted,** with no transition period. They ship out in the same release
    that ships the network in.

## Consequences

- Moving Desktop's file, Git, language-server and preview work into the engine is the largest part of the
  build. Without it the browser can't do everything.
- Working on another machine now needs Conduit Cloud. Local work must never need it.
- Conduit Cloud vouches for who is signed in and for their devices' keys. A compromised cloud could
  introduce a false device. `network/build` avoided this with an offline owner key, and the owner chose
  one-step sign-in over it. A sign-in notice, the Devices list and passkeys limit the damage.
- The cloud now has a cost, an uptime duty and other people's data. It needs backups, monitoring, a
  security log and account deletion before anyone else is invited.
- `docs/architecture/05-links.md` is rewritten when the links are removed.

## As built (2026-12-26)

Shipped in v0.83.0. The architecture page is now [05-network.md](../architecture/05-network.md); it replaces
`05-links.md`, which this ADR names. Still open against the decisions above:

- **Decision 1:** no rotation of device keys was found in the code. Certificates renew, with the same keys.
- **Decision 2:** for a local HTML preview the engine decides whether a file may be shown, but Desktop reads
  its bytes from disk (`apps/desktop/main/preview-protocol.ts`). Previews from other machines come from their engine.
- **Decision 12:** folder Libraries still work beside the network's Library, as
  [Network library §2.8](../specs/archive/2026-12-22-network-library.md) allows.

## Rejected

| Option | Why not |
|---|---|
| Keep SSH links beside the network | Two ways to do one thing, with different limits |
| Direct connections between machines | Needs firewall and address setup, which the owner ruled out. Could be added later as a speed-up without changing any flow |
| Self-hosted server | Setup work for every user |
| Owner-signed device list and passphrases | The setup that made `network/build` unusable |
| Reports for an offline machine wait on the sender | Finished work is stuck if the sender is switched off first |
| Limit an agent's reach while someone else has Control | It makes control something less than control, breaks connections the agent already has, and can't be complete under one system user |
| Fixed lead and worker machines | Any agent may lead any other |
