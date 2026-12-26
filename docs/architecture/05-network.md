# 5. Network

[← Architecture overview](README.md) · Previous [4. Conduit MCP](04-conduit-mcp.md) · Next
[6. Workbench](06-workbench.md)

Conduit Cloud manages sign-in, the machine and session directory, sharing, and
the relay. Each machine runs the Engine that owns its agents, terminals, files
and Git. Conduit Full includes the Desktop client. Conduit Lite runs the
Engine on its own.

## Topology

Desktop can reach its local Engine without the Cloud. Across machines, Desktop,
Web and Engines connect through the [Cloud relay](network-relay.md). Agents use
Conduit MCP on their own Engine. That Engine routes remote calls to the Engine
that owns the target.

Live terminal, file and Git traffic travels encrypted between its endpoints.
Cloud keeps the directory, including machine and session names, states and
connections. It can hold sealed messages or reports for an offline Engine until
delivery. A machine can keep running its agents while the connection is down.

## Trust and permissions

The machine owner decides what to share. A network role manages membership and
network settings. Grants give access to a machine, session or space. View
allows reading a session. Control allows typing and making changes. Control and
start also allows browsing the machine's folders and starting agents.

The serving Engine checks each remote action against its current access
snapshot. It checks the session and the file path before serving files or Git
through [Workbench](../../apps/engine/workbench/git/window-project.ts).
Agent calls carry the agent's identity, and sharing can include agents when the
grant permits it.

See [ADR 0008](../adr/0008-one-conduit-network.md) for the architecture decision
and the [network specification](../specs/archive/2026-12-22-network-core.md) for traffic
and offline behavior.

The first start after the old machine and user links were removed reads their files once and shows
what was there in a notice ([link migration](../../apps/engine/network/link-migration.ts)).
