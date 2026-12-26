# ADR 0009: Pages an agent on another machine serves on `localhost`

**Status:** accepted · **Date:** 2026-12-23
**Spec:** `docs/specs/archive/2026-12-22-network-core.md` §2.5 item 8 · **Plan:** `docs/plans/2026-12-23-one-network-finish.plan.md`
**Builds on:** ADR 0005 (address rule for another machine's content), ADR 0008.

## Context

An agent's dev server listens on its own machine's loopback. A person with Control opens that address from
somewhere else. The page is code the agent wrote or fetched, and the viewer's computer has its own
`localhost` and local network that the page must not reach.

## Decisions

1. **`localhost` means the agent's machine.** The viewer's loopback is never contacted. It needs Control.
   Losing it closes the page's channels and sockets. The Engine dials `127.0.0.1` only, never its own ports.
2. **Desktop keeps the real address.** The page runs in an in-memory partition per window, machine and
   session, whose only way out is a proxy in Desktop's main process. Nothing is injected into the page.
3. **The proxy needs a password,** random for each proxy and given only to Chromium's challenge from that
   proxy. Without it other programs on the computer get 407. After access ends the proxy keeps its port and
   refuses everything, so nothing else can take the port while a page still points at it.
4. **Address rule.** Loopback goes to the agent's machine. Any other host is refused if it, or an address
   its name resolves to, is loopback, private, link-local, carrier-grade NAT or `*.local`, and the proxy
   connects to the address it checked. TLS to loopback is refused. Pop-ups to such addresses are refused.
5. **The browser serves the page from its worker** on a separate preview origin, under the same policy as
   file previews: nothing but the page's own port. Public resources and other loopback ports are refused,
   because a content policy cannot exclude loopback and private hosts from `https:` or a loopback source
   from contexts the worker does not control (frames, a page's own service worker, redirects).
6. **Cookies.** Desktop's partition is the jar. In the browser the client holds one in memory per machine,
   session and port, the machine being the one it dialed, and empties them when the person is signed out.
   The page's `document.cookie` reads it without the HttpOnly ones. WebSocket upgrades carry cookies too:
   the browser client takes them from the destination port's jar, never from the page. The Engine carries
   `Cookie` and `Set-Cookie` and logs neither.
7. **A request the page gives up is cancelled** on the agent's machine, so an open event stream does not
   keep its place after a reload. A quiet event stream has no idle limit; the browser gives one up that
   holds 64 MiB unread.

## Consequences

- Desktop shares cookies between loopback ports, as browsers do. The browser does not.
- A browser page that needs a public script or a second port does not work; Desktop runs it.
- In the browser, WebRTC is not governed by the content policy, so a page can send STUN datagrams to the
  viewer's loopback or network. This holds for file previews too.
- Public addresses bypass a company proxy set on the viewer's computer.

## Rejected

| Option | Why not |
|---|---|
| A synthetic origin in Desktop with injected socket code | A second socket protocol and a second cookie jar |
| `https:` and `wss:` in the browser's page policy | Reaches the viewer's loopback over TLS from places the worker never sees |
