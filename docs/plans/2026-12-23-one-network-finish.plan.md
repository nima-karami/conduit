# One network: finishing plan

What is left of `2026-12-22-one-network.plan.md`, cut into tasks for implementers who have the repository
but not the conversations. Specs: `docs/specs/archive/2026-12-22-network-{core,library,people-and-access}.md`.
Paths are from the repository root.

## Rules for every task

- **Stop when an assumption here is wrong.** Report it. Don't build a shim, second copy, special case, wider
  type or fallback around it.
- Write the failing test first, see it fail for the stated reason, then fix. Comments say why, never what.
  No `as any`, `@ts-ignore`, `!important`, `--no-verify`, skipped tests or raised time limits.
- Touch only the task's **Files**. Another file is a stop-and-report. Don't commit, push, stash or merge;
  the lead reviews and commits. Don't launch agents.
- Interface text: short and quiet. No helper lines, subtitles or state words. An icon with a tooltip and an
  accessible name instead of a word where the icon is clear. People never see an id or a machine prefix.
- Apps stay hidden: Electron only through the scenario harness. Never `systemctl --user`, never the real
  home, never a process stopped by name.
- Node: `export PATH=$HOME/.local/share/mise/installs/node/22.23.2/bin:$PATH NODE_OPTIONS=--max-old-space-size=4096`
- `CAP=/tmp/claude-1000/s/177085346486/scratchpad/run-capped.sh`, `LOCK=/tmp/claude-1000/conduit-gate.lock`
  - Unit tests by file: `$CAP npx vitest run --maxWorkers=1 <files>` (no lock).
  - Types, build, end-to-end: `flock $LOCK $CAP <command>`. One exact scenario at a time:
    `npm run -s e2e -- <name>` after `npm run -s build`, with
    `CONDUIT_HC_BINARY=$HOME/projects/.wt/conduit/on-engine/apps/desktop/packaging/vendor/hc/conduit-hc`.
- **Report:** what changed per file, the red and green output of the named check, anything not proven.

## Wave 0: pieces already nearly done (existing sessions, lead commits and merges)

| Piece | Where | Done when |
|---|---|---|
| W0.1 HTML pages from another machine in Desktop | `on-cut` | **Merged**, aaf8d0691; the scenario runs once more on the merged code |
| W0.2 Custom command for another own machine | `on-engine` | **Done**, 7a19e8fbf |
| W0.3 Plain paths in the clipboard | `on-shell` | **Done**, 9f55acace |
| W0.4 First screen after the v0.82.2 upgrade | `on-workbench` | **Done**, three cases from the real old app |
| W0.5 Editor on small windows | `on-folder-browser` | **Merged**, 0f1ef359f; three recorded runs on the merged code: no dialog |
| W0.6 Bell with no machines | `on-peer` | **Done**, 08f8eeb3b |
| W0.7 Server without a screen | `on-transport` | **Done** locally, 4a7f873c9; the rest needs a real server (S6.4) |
| W0.8 Terminal size of an agent on another machine | `network` | **Done, no defect.** Desktop, Engine and terminal agree by the first output |

The merged result of wave 0 is **BASE**. Every later task starts from BASE.

## Decisions

1. **`localhost` of an agent on another machine means that machine.** The viewer's own loopback is never
   contacted. It needs Control; with View the page is not opened and the reason is shown. Losing Control
   closes the page's channels and sockets within 5 s. (core spec §2.5 item 8)
2. Public addresses load directly from the viewer. Inside such a page, literal private and link-local
   addresses and `*.local` are blocked. An address typed by the person outside such a page is unrestricted.
3. In Desktop the page keeps its real address, `http://localhost:<port>/…`. It runs in an in-memory partition per window,
   machine and session, whose only way out is a private proxy in Desktop's main process. The proxy sends loopback
   addresses to the agent's machine and checks every other address. Nothing is injected into the page. (Changed 2026-12-23:
   the synthetic origin needed a second socket protocol and a cookie jar of its own.) The browser keeps its worker.
4. The address bar shows `localhost:<port>` with the path, plus the machine's name. The synthetic origin is
   never shown, copied, saved or reported to an agent.
5. Cookies are a separate task. In the browser: a jar in memory, per session and port, on the viewing side. In Desktop the
   partition keeps them, as any browser does for `localhost`. Never written to disk; Conduit's own cookies never enter.
6. Old links are deleted outright. Only the read-only migration that feeds the one-time notice, and closing
   old tabs, remain. An old Engine or Desktop that still speaks the link protocol gets a clean refusal.
7. Signed-in Settings opens on this computer in Desktop and on the person's first online own machine in a
   browser. The section list is the same for both.

## File map

| | File | Responsibility |
|---|---|---|
| new | `packages/client/web/web-target.ts` | decides direct page, agent's `localhost`, or refused |
| new | `packages/client/web/remote-localhost-view.tsx` | browser frame for an agent's page |
| new | `apps/desktop/main/workbench/remote-localhost.ts` | Desktop partition and its proxy |
| new | `packages/protocol/network/localhost-page.ts` | redirect, header and address rules shared by browser and Desktop |
| new | `packages/protocol/network/cookie-jar.ts` | cookie rules for both shells |
| new | `test/e2e/scenarios/network/remote-localhost.e2e.mjs` | both shells against a second Engine |
| new | `test/e2e/scenarios/network/dashboard-structure.e2e.mjs` | acceptance point C14 |
| kept from drafts | `test/e2e/scenarios/network/{editor-controls,remote-editor-file-actions,remote-editor-terminal-links,web-tab-limit}.e2e.mjs`, `test/e2e/helpers/second-engine-editor.mjs` | open proofs |

`packages/client/app.tsx`, `packages/client/styles.css` and `packages/client/bridge.ts` have one writer at a
time, in this order: S1 → S3 (T3.3) → S5.

## S1 Small Editor gaps (serial inside the slice)

**T1.1 Commands that belong to one shell.** Files: `packages/client/app.tsx`,
`packages/client/sessions/session-menu.ts`, `session-menu.test.ts`, the command palette tests in `packages/client/`.
Start from `on-engine/.autoloop/c15/palette.patch`. In a browser: no "Restart Conduit's background service",
no "Quit and stop all agents", no window moves. For an agent on another machine: no window moves; "Terminal:
Open Detected Link…" works, using the pane key (`remoteKeyId(activeRemote)` or the local id).
Check: a unit test per shell and per kind of agent; `guest-session-menu.e2e.mjs` asserts "Move to new window"
is absent for a remote agent.

**T1.2 Settings for this computer.** Files: `packages/client/settings/{settings-page,settings-target,config-file-editor}.tsx`
and their tests. Today `LocalTarget.config` answers "Choose another machine." and `TAB_LABELS` lacks *Agents
and launchers* and *Usage limits*. `LocalTarget.config` becomes `callsOn(null).config(op)`; `ConfigFileEditor`
treats `machine: null` as this computer (usable, cache key `local/<file>`, no machine name in its texts); both
sections appear in the list for this computer. In a browser the first own online machine is picked at the first
open; a later pick stays. Producer: Engine `config` calls. Consumer: Settings; only the consumer changes.
If the local Engine refuses `file.get`/`file.set` over local IPC, stop and report.
Check: tests "edits agents.json on this computer", "a stale save on this computer shows the conflict",
"browser opens on the first online own machine", "a machine that comes online later doesn't move the pick".

**T1.3 Library back.** Files: `packages/client/dashboard/library/{section,local-folders,browse}.tsx`, tests.
Prove first: collection A → Roles or Settings → Back returns to collection A. Fix only if red.

**T1.4 One stylesheet order.** Files: `packages/client/index.tsx`, `packages/client/dashboard/stylesheet-order.test.ts`
and the component stylesheets the test names. Desktop imports `./styles.css` before `./app`, as the browser and
Storybook do. Shared state rules weigh one class, so any component rule that sets `background`, `color` or
`border` on a class named in them moves its base rule into `:where(.name)`. The dashboard's add button
keeps the board's 13 px corners. Read `on-folder-browser/.autoloop/report-import-order.md`.
Check: the guard covers every component stylesheet; computed hover and focus styles are equal in both orders.

**T1.5 The links notice belongs to one person.** Files: `apps/engine/workbench/config/{links-replaced,config-part}.ts` + tests,
`apps/engine/network/link-migration.ts` + test, `apps/engine/network/session/lifecycle.ts` + test,
`apps/engine/workbench/{module,host}.ts` and `host-deps.fake.ts` (dependency only), `apps/engine/services.ts` (wiring only).
Today every local caller gets the notice, so a second person who signs in on this computer reads the first one's undelivered
messages under Machines.
- `links-replaced.ts` exports the stored schema, `linksReplaced.extend({ person: z.string().optional() })`. The contract the
  client sees stays as it is: answers never carry `person`. A file without the field stays readable.
- `get`, `dismiss` and `connected` take the person signed in here, or null. A file without a person is bound, once, to the first
  one that comes with a call; bound, it answers as if there were no notice to anybody else, signed out included. Unbound and
  signed out it answers as today. The "network folder can't be read" notice has no file to bind and stays as it is.
- `link-migration.ts` reads and combines with the stored schema, also in its journal (`pending`), and keeps `person`.
- `config-part.ts` gets `person(): Promise<string | null>` through `module.ts`/`host.ts`. `services.ts` answers it with the
  identity's `network.state` call (which waits for the saved identity, T1.6), `connected` only; not from the live network,
  which is empty while the Cloud can't be reached.
Check: "a second person on this computer gets no notice and can't dismiss it", "the first person still gets it after someone
else was signed in", "signed out before anyone signed in, it is shown", "a later migration keeps the person and works",
"the answer never carries the person", "offline, its owner still gets it".

**T1.6 No "Signed out" while the Engine is starting.** **Done.**

**T1.7 A new version shows while Machines is open.** Files: `packages/client/dashboard/machines/use-machine-settings.ts`
+ its tests in `section.test.tsx`. Settings are read once per machine and version (`wanted`), so an update found later, or a
few seconds after the machine restarted, stays unseen until the page is opened again. While Machines is on screen, read
each online machine again when the window becomes visible after being hidden, and every 5 minutes while it is visible. A
failed repeat keeps the last known answer (today `read` replaces it with `'failed'`; the first read and `follow` still
need that). No read while the window is hidden, no second read of a machine while one is running, nothing left after
unmount. Check: "an update found later appears without reopening", "a failed repeat keeps the button", "a hidden
window asks nothing", "leaving the page stops it".

## S2 Proofs of what exists (parallel with S1 and S3, tests only)

A failure here is a product bug: report the cause with file and line; the lead decides who fixes it.

**T2.1** `editor-controls.e2e.mjs`: drive every row of `on-engine/.autoloop/c15-controls.md` that isn't marked
removed or platform-only, in Desktop, local and remote agent. Removed by the owner's decision: Name field, Go
button, links, the Skills settings and installer, Flow and animated backgrounds, shader editor, Neon's sweep.

**T2.5 Keyboard matrix.** `on-folder-browser` holds the untracked draft `network-keyboard-matrix.e2e.mjs`. Its 390 px failure is
the fixture: `test/e2e/helpers/web-account.mjs:36` serves the web document only at `/` and `/sign-in`, while the Engine's
address is `/join/<code>`. Serve it there as the deployed server does (compare the nginx configuration), then finish the matrix.

**T2.2** `remote-editor-{file-actions,terminal-links}.e2e.mjs` + helper (drafts in `on-cut`): PDF, image,
direct Explorer drag, native upload, About, terminal path, commit and OSC 8 links on a second signed-in Engine.
**T2.3** `dashboard-structure.e2e.mjs`: in Desktop and browser, the Dashboard has exactly one Dashboard/Editor
switch, a side navigation, no agent bar, no bottom bar, no right panel, and every section is reached by keyboard.
Draft: `network/.autoloop/editor-acceptance/c14-dashboard-{draft,run}.mjs`.
**T2.4** `library-conflict`, `web-tab-limit`, `remote-start-guest`, `remote-workbench` (drafts in `on-peer`).

## S3 Pages an agent serves on `localhost`

**T3.1 Shared rules (no behavior change).** Files: `packages/protocol/network/localhost-page.ts` + test,
`apps/web/{preview,localhost}.ts`. Move `redirect`, `requestHeaders`, `safePath` and the socket `target`
rule out of `apps/web` without changing them. Produces:

```ts
export function isLoopbackHost(host: string): boolean;          // localhost, *.localhost, 127/8, [::1]
export function isPrivateHost(host: string): boolean;           // literal private, link-local, *.local
export function localhostRedirect(path: string, location: string, port: number): string | undefined;
export function localhostRequestHeaders(raw: Record<string, string>): Record<string, string>;
export function safePath(path: string): boolean;
```
Check: existing `apps/web/{preview,localhost,preview-worker}.test.ts` stay green unchanged; own table test.

**T3.2 Desktop proxy.** **Done**, 03a09bca7. Files: `apps/desktop/main/workbench/remote-localhost.ts` + test, `apps/desktop/main/main.ts`
(attach, login and open-gate wiring only), `apps/desktop/main/network/{window-network,electron-network}.ts` + test,
`apps/desktop/preload/{index,network}.ts`, `packages/workspace/contracts/desktop-network.ts` + its test, `package.json` and the
lockfile only if `ws` has to be declared for Desktop (the version already installed; esbuild bundles it).

*Probe first*, a throwaway headless Electron script under `.autoloop/scratch/`: a guest with a partition whose proxy is
`127.0.0.1:<random>` with `proxyBypassRules: '<-loopback>'` and a proxy password loads `http://localhost:P/`. It must show that
these all arrive at the proxy, with nothing listening on the real port: the page, a subresource, `fetch`, a 302 to another loopback
port, `ws://localhost:P`, a socket from a dedicated worker, a service worker's fetch, `http://[::1]:P`; and that a request
without the password gets 407. If any of these goes around the proxy, stop and report: no code.

Produces:

```ts
export function createDesktopLocalhost(): {
  offer(window: number, machine: string, session: string,
        open: (port: number) => Promise<Channel>): Promise<{ partition: string } | { refused: 'no_access' | 'offline' }>;
  prepareGuest(owner: WebContents, src: string, partition: string, preferences: WebPreferences): boolean;
  /** Answers only for its own proxies. */
  login(info: AuthInfo): { username: string; password: string } | null;
  close(window: number): void;
};
```
- One proxy per offer, on 127.0.0.1 and a random port, with a random password per proxy; anything without it gets 407, so other
  programs on this computer can't use it. `prepareGuest` accepts only an offered partition, from the window it was offered to.
- Loopback host (`isLoopbackHost`), any port: the agent's machine, one channel per port, `http`, `http-body` and `ws-*` messages
  as they are. A CONNECT to a loopback host is ended in the proxy (an HTTP server that takes the upgrade with `ws`). TLS to a
  loopback host is refused: the Engine speaks plain HTTP there.
- Any other host: refused when `isPrivateHost` or when any looked-up address is loopback or private; then the proxy connects to the
  address it checked, not to the name again. Public HTTPS is a plain tunnel. No fallback to a direct connection.
- Losing access or the window closing ends the channels, the sockets and the proxy.
- The guest has no preload and no bridge. Permissions: only `fullscreen` and `clipboard-sanitized-write`. WebRTC
  `disable_non_proxied_udp`. Downloads follow the web-tab rules. Pop-ups go through `createGuestOpenGate`; one to a loopback
  address is denied until T3.3 and never reaches the operating system's browser.
Check: the viewer's own server on the same port is never contacted (a real one listens in the test); a unit test per branch above;
another window's partition is refused; a public name that resolves to loopback is refused; losing access closes sockets.
Known limit, to report: public addresses don't go through a company proxy set on the viewer's computer.

**Done**: the HTML preview got the same address rule: `apps/desktop/main/workbench/remote-preview-access.ts` drops its own
`localAddresses` list and uses `isLoopbackHost`/`isPrivateHost` from T3.1, for the URL's host and for every address the
lookup returns (an IPv6 address needs brackets for these functions). A page from another machine never reaches this
computer's local network, also after Allow. Update the amendment in ADR 0005. Checks: "192.168.x, 10.x, 100.64.x, fd00:: and
*.local are blocked after Allow", "a public name that resolves to a private address is blocked", "a public address loads
after Allow".

**T3.3 Opening them.** Files: `packages/client/web/{web-target.ts,web-view.tsx,web-prompt-modal.tsx,remote-localhost-view.tsx}`
+ tests, `packages/client/{app.tsx,bridge.ts,styles.css}`, `packages/client/shell/center-pane.tsx`,
`packages/client/host/desktop-host.ts` (the `localhost` request), `apps/desktop/main/main.ts` and
`apps/desktop/main/workbench/remote-localhost.ts` (pop-ups only). Produces:

```ts
export type WebTarget =
  | { kind: 'direct'; url: string }
  | { kind: 'localhost'; machine: string; session: string; url: string }   // url keeps the asked address, host `localhost`
  | { kind: 'refused'; reason: 'view_only' | 'offline' | 'https' };
export function webTarget(url: string, session: Session | null): WebTarget;
```
- One function for Open Web, a terminal link, a link in a file and an agent's `open_url`. A local agent keeps today's behavior.
- An agent on another machine: a loopback host (`isLoopbackHost`) or `0.0.0.0` means that machine; every other host is `direct`.
  With View: refused, "You need Control to open this page". Offline: "<machine> is offline". `https` on loopback: "Pages on another
  machine open over http". Each is the tab's own quiet message with Try again where that can help, never a toast alone.
- Desktop: the request `{ op: 'localhost', to, session }` gives a partition; the `<webview>` mounts only after it, with the page's
  real address and that partition. A refusal shows the message above. The address bar shows the real address, and the machine's
  name beside it, so nobody takes it for their own `localhost`. Typing another loopback address there stays on that machine;
  typing a public one leaves the partition (`direct`).
- Losing Control or the agent closes the page and shows the message; getting it back offers Try again.
- Pop-ups from such a page (`deniesPopup` today): one to loopback goes the way of a link in the page, through
  `createGuestOpenGate`, always to a tab of the same agent, never to the operating system's browser. Private addresses stay denied.
- Browser: a frame over the existing worker (`packages/client/host/browser-host.ts` already opens it). A direct page opens in a new
  browser tab on the click (`noopener`); an agent's request leaves a clickable link, because a pop-up needs a gesture. Start from
  `on-shell/.autoloop/scratch/t4-web/` (`app-web-paths.test.tsx`, `components.patch`: intent only, older code).
- The tab stores the address the person asked for and its agent, nothing else, and returns after a refresh or restart.
Check: one table test over the four callers × local/remote × Control/View × online/offline; Desktop mounts no `<webview>` before
the partition; a hidden Desktop drive with a second Engine shows the agent's page while a different page runs on the viewer's port.

**T3.4 Browser page policy.** **Closed without a change.** Measured in Chromium: once a page may load `https:`, an `about:blank`
frame, a service worker of its own or a redirect from a public host reaches the viewer's own loopback, and no policy can exclude
it. The browser keeps the strict policy (ADR 0009 §5): a page that needs a public script or a second port opens in Desktop only.

**T3.5 End to end.** `remote-localhost-browser.e2e.mjs` and `remote-localhost-desktop.e2e.mjs`, two Engines with **different** pages on the
same port on both sides: the agent's page is shown, never the viewer's; WebSocket echo, also behind a login cookie; redirect;
Control removed → closed within 5 s. Desktop also: second port, script from a public host (served locally by the harness).
Browser also: those two are refused and the page says so nowhere but in its own console.

## S4 Cookies for those pages (after S3)

**T4.1 Jar.** Files: `packages/protocol/network/cookie-jar.ts` + test. `createCookieJar(now)` with
`store(setCookie: string[], path)`, `header(path, { crossSite, method })` and `visible(path)` (no HttpOnly). A page script
stores with `{ script: true }`, which can neither set nor touch an HttpOnly cookie.
Path, Expires, Max-Age, Secure (loopback counts as secure), SameSite; at most 50 cookies and 4 kB each. Use an
existing dependency if the tree already has one; don't add one.
**T4.1b Cancel.** With T4.2, same files plus `apps/web/preview-worker.ts`: a new `{ t: 'http-cancel', id }` that ends a request the page
gave up (a reload during a stream). Today it stays open on the Engine and counts toward its 32, so a page with an event stream
stops loading after enough reloads. Producers: Desktop's proxy when the response closes early, the browser's worker when its
stream is cancelled. Consumer: `apps/engine/network/session/localhost.ts`. Check: 40 reloads of a page with an open event stream still load.
T4.2 also writes `docs/adr/0009-localhost-pages-of-another-machine.md`: who may reach what, the proxy, its password, the address rule.

**T4.2 Wire.** Files: `apps/engine/network/session/localhost.ts` + test (allow only `cookie` and `set-cookie`,
the latter as a list), `packages/protocol/network/channel-messages.ts` + test, `apps/web/{localhost,socket}.ts`,
`apps/desktop/main/workbench/remote-localhost.ts` (passes both through; the partition keeps the cookies). The Engine never
logs either header.
`header()` takes whether the request is a navigation, so a `Lax` cookie goes along with a cross-site navigation only, never
with a cross-site subresource. `apps/web/socket.ts` drops its own copy of the three-host list for `isServedHost`.
Check: a login page with an HttpOnly cookie stays signed in after a reload in both shells; another
session, another machine and a restart have an empty jar; another port too in the browser, while Desktop shares it as browsers do; no cookie of Conduit's own address is ever sent.

## S5 Delete SSH and user links (serial, own branch `lane/one-network/cut`)

Map: `on-cut/.autoloop/B4-step5-map.md`; what must stay true: `on-workbench/.autoloop/B4-step5-guarantees.md`
(57 rows). Remove callers before providers, and a dependency with its last consumer.

- **T5.1** Interface: Links panel, connection tabs, dialogs, settings, palette and menu entries, stories, CSS.
  Draft: `on-cut/.autoloop/scratch/b4-slice1.patch`.
- **T5.2** Desktop main: legacy IPC and forwarding (`machine-replies`, `remote-files`, `remote-panes`).
- **T5.3** Engine: `apps/engine/network/` outside `session/`, the SSH transport, link MCP actions.
- **T5.4** Protocol and shared types nobody reads any more.
- **T5.5** Tests, fixtures, active docs.

- **T2.6 A deleted space stays deleted.** Today every Engine of the owner makes it again from its local project of that name. The
  Cloud keeps the ids of deleted spaces with their owner; `POST spaces/adopt` takes the id the project had (`was`) and answers `gone`
  for one its owner deleted. Only on `gone` does the Engine remove the project, as a local delete does: its agents keep running,
  without a space. An id the Cloud merely doesn't know is adopted by name as today, so a lost or restored Cloud deletes nothing.
  Desktop asks the Cloud first, then removes; a refusal keeps both. Losing access to another person's space is not a deletion.
- **T2.7 Editor menus.** Cut, Paste and Select All in the editor's context menu do nothing (so in v0.82.2); `planBlockMenu` was
  never wired: delete it. Then the rows still not driven in `.autoloop/c15-controls.md`.

- **T3.6 Faults the localhost proof found.** (a) `open_url` and the other tools that show something reach the person using the agent
  when its Engine has no window of its own: whoever holds Control of its terminal, else the owner's most recently used window on any
  device; nobody there keeps `window_not_ready`. Never a View-only person. (b) Plain-text addresses, paths and commits in a terminal
  are links in the browser too. (c) HTML forms work on localhost pages (`form-action 'self'`); previews of files keep `'none'`.
  (d) A page that is left or reloaded gives back its sockets and cookie listeners. (e) The tab shows the page's title, as text, capped.

- **T5.6 Alerts for agents on other machines (Desktop).** v0.82.2 had them through links; the new network must too (spec core §5
  "Alerts"). Starts after T5.2 (same files). Which agents: mine on every machine, and those I have Control of; never View only.
  One source: the directory main already receives in `apps/desktop/main/network/`; the rule "who needs me" is the bell's own shared
  projection, not a second one. (a) System notification when such an agent starts to need me or finishes, with `osAttention` and the
  focus rule local agents have; its text names the agent and its machine; a click brings up the window and opens that agent. Never
  for what already waited at start, sign-in or reconnect, and once per person and device, also with two windows. (b) Dock badge and
  tray count include them, the same number as the bell. (c) Sign-out, loss of access or a removed machine takes them out at once;
  an offline machine's agents don't count. Then the Engine's `remoteTrayNeeds` and `remote.attention` go with T5.3.
  (d) The browser (`apps/web/index.tsx`) uses the same rule: today it also alerts for agents one may only view, and never when one finishes.
  Check: unit per rule; a hidden Desktop drive with a second Engine: question there → one notification record, badge = bell; answered
  on a third client → both gone.

- **T5.7 Whole-screen stories follow the new layout.** The full story check on the T5.2 tree fails 49 stories (documents, right Files
  and Messages, every Settings screen, markdown viewer; list in `.autoloop/bad-stories-t52.txt`): their drives still open Settings
  from a button, expect the right panel open and the old file tree. Fix the shared drives in `tools/storybook/fixtures/screens-*.ts`
  to do what a person does now; never drop a story or loosen what it waits for. A story that fails because the product is wrong is a
  finding. Clipped text the same run reported (needs-you list, tree headers narrowest, architecture picker, mermaid labels): fix or
  show why it isn't clipped. Starts when an implementer is free. Check: those files in three themes, then the one `--all` at the end of S5.

Check per slice: types for `tsconfig.json`, `tsconfig.webview.json`, `tools/storybook/tsconfig.json`,
`tsconfig.network.json`; `npm run check:boundaries`; units of the touched folders. After T5.3: a test that an old
peer gets a clean refusal. **Merged only when** W0.4 and T2.2 are green.

## S6 Whole product (lead)

1. Full unit run and all type checks on the merged tree after each slice. Fallow cleanup after S5.
2. `npm run verify` once, clean. Every scenario touched since the last clean run, one at a time.
   `headless-lite-enrollment` skips itself unless `build-lite-fixture.mjs` ran on the final commit and
   `CONDUIT_E2E_LITE_RELEASES` names its output: run it, and don't count a skip as a pass.
3. Screens: `on-peer/.autoloop/screens/capture.mjs`, then the owner's review.
4. Needs the owner: a pushed branch for the remote end-to-end run, Windows and macOS runs (C19, ACL repair), the
   test server for the rest of CG2.

## Order and parallelism

At most three implementers at once, because types, builds and end-to-end runs share one slot.

| Time | A | B | C |
|---|---|---|---|
| 1 | T1.6 → T1.5 (in `on-shell`), then T1.1 → T1.2 → T1.3 → T1.4 → T1.7 | T3.1 → T4.1 → T3.2 | T2.2 → T2.1 → T2.3 → T2.4 |
| 2 | T3.3 | T3.4 | rest of S2 |
| 3 | T5.1 → T5.5 | T3.5 → T4.2 | fixes from S2 |

Worktrees are reused: A `on-engine`, B `network`, C `on-peer`, S5 `on-cut`, each brought to BASE by the lead.

PLAN: docs/plans/2026-12-23-one-network-finish.plan.md
TIER: FULL
SLICES: 6
GROUPS: 3
CLAIMS: packages/client/app.tsx, packages/client/styles.css, packages/client/bridge.ts, apps/desktop/main/main.ts, packages/protocol/network/channel-messages.ts
SCRIPT_CANDIDATES: 0
SURFACES: 3

**S6 addition: test profiles stay behind.** Scenario runs leave their `conduit-ud-*` profiles in the temporary folder (1,300 of them,
8.7 GB, in two days), also after a pass. Find which owner skips its teardown (`cleanupProfiles`, the runner's sweep, direct `solo`
runs, second Engines) and fix it there; a passing scenario leaves nothing.
Same for processes: second Engines (`net-first-e2e-*`, `net-second-e2e-*`) and scenarios whose runner was stopped from outside live on for
hours, one of them spinning. A scenario ends with its runner, and its Engines end with it.

## S7 — Faults the first pass of screens found

Pictures and the full list: `first-pass.md` beside the screen captures (worktree on-peer,
`.autoloop/screens/`). Taken at 5529856a0, Aero Dark. Each fix is made where the fault is, reuses
what is there, adds no helper text, and is proven with real input plus a new picture of the row.

**T7.1 Shell, phone, Settings (one owner; `packages/client/shell`, `settings`, `attention`, `messages` layout)**

1. Phone, Editor with no agent picked: the phone header of the Dashboard (title, bell, search, add,
   picture) and the agent list, never the desktop bar. The empty list says "No agents yet" and has
   the one button; the explaining sentence goes.
2. Settings on a phone fills the screen, one level at a time: the section list, then the section
   with a back arrow. Nothing shows behind it.
3. Settings sections fill their column on a wide window (Account is 190 px wide today); headings and
   rows share one left edge; the Google row lines up with GitHub.
4. "Could not load permission requests" in an ordinary flow: find why the read fails; a read that is
   asked again by itself shows nothing. A lasting failure uses the row the other lists use.
5. Lines at the bottom of Messages ("Waiting for ...", "Not sent to ...") get the panel's padding.
6. The agent menu fits the window; "Close" is whole. It says agent, not session.
7. The search bar names Settings while Settings is open.
8. Notices never cover the phone's Send button or key row: they sit above the composer.
9. Phone terminal while only viewing: the terminal fills the space above the edge, no native
   scrollbar, sideways panning stays. The grid stays the controller's; nothing is rescaled.
10. No stray corner lines at the bottom of a web tab.

**T7.2 Network, Library, questions (one owner; starts when T7.1's neighbours and the accessibility piece are merged)**

1. Cloud unreachable never reads as "You no longer have access": only an answer from the Cloud or
   the machine means access is gone. Needs you doesn't claim "Nothing needs you" when it can't know.
2. The approval page names the computer, not "Conduit Desktop".
3. A sign-in link already used says so at once, without offering to add the computer.
4. The delete-space dialog says "machine", never "linked machine".
5. Permission prompt: the agent's display name and what it wants in words ("Attach a folder"), the
   path, the three answers. Tool ids and raw arguments stay behind the disclosure.
6. The question about a person who left: titled by its own question, Keep and Stop only, no text box,
   no "asks you to choose" without an asker.
7. Share and hand-over inputs carry a placeholder saying what goes in ("Name or email").
8. Library: front matter isn't body text; "1 skill"; Machines row on one line on a phone; the chosen
   tab scrolls into view; no empty "Spaces" heading; the erase control sits with what it erases.
9. A page that does not load says it in words; the raw code stays available to copy.
10. Messages' badge counts only what its list can show.
