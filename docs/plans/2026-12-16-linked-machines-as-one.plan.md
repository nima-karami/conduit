# My linked machines work as one — implementation plan

**Spec:** docs/specs/2026-12-16-linked-machines-as-one.md  **Tier:** FULL

## Goal
Milestone M1: agents on linked machines are ordinary rows in Agents, they alert like local ones, one session has one size in every window, and two machines can add each other.

## Architecture
Each session's own server decides its terminal size through one in-memory arbiter; windows either own the size or mirror it. Remote rows stay a separate type (`RemoteSessionRow`) and join the Agents tree through a neutral `AgentNode` that a local `Session` already satisfies, so one tree sorts, groups and filters both. Alerts are derived on this computer from the snapshots and request mirrors it already receives. A machine keeps one link record but may hold two live connections, one per direction, and each control message is judged by the direction of the connection it arrived on.

## Data flow
```
SIZE
 local window ─ term:resize{claim} ─► electron/terminal-host ─ term.resize{claim} ─┐
                                                                                   ▼
 remote window ─ remote:resize{viewId,claim} ─► its server: drive.ts ─ drive.size ─► size-owner.ts (session's server)
                                                                                   │ 1 announce, 2 apply
        ┌─ C2 term.size ─► local window (owner or mirror)                          │
        ├─ link view.size + view.owner ─► view-relay ─ C2 remote.state/.owner ─► remote window
        └─ runtime.resize + domain.resized ─► hc ─► PTY  (hc's own size event still follows; same value)

ROWS
 remote sessions ─► monitor-publisher ─ snapshot (minor 13 adds detail) ─► coalescer 250 ms ─► remote-directory
   ─► network.changed ─► webview remoteSessionRows() ─► remoteNode() ─┐
 local sessions (Session[]) ──────────────────────────────────────────┴─► AgentNode[] ─► buildAgentTree ─► sidebar

ALERTS
 applied snapshot (sessions + requests) ─► server/network/remote-attention.ts ─ C2 remote.attention ─► electron: OS notification
 network.changed + mcp:state ─► server/tray-channel.ts ─► trayCounts

MUTUAL
 A ══ connection A dialed ══► B      control frames A→B, served frames B→A
 A ◄══ connection B dialed ══ B      control frames B→A, served frames A→B      one LinkRecord on each side
```

## Settled decisions — do not re-litigate
- Owner decisions LM-D1 to LM-D6 (spec §1). LM-D2: an icon in the row, the machine's name only in a tooltip, accessible name or group heading. LM-D6: design choices are delegated; release still needs the owner's OK.
- `RemoteSessionRow` stays separate from `Session`. Remote rows never enter a `Session[]`, the session store or `sessions.json`.
- The size fix (Slice 1) is releasable alone. It therefore takes link minor **12** for itself, and everything else in M1 takes minor **13**. A released minor-12 build would drop a whole snapshot that carried the Slice 2 fields, because the parser is strict.
- Owning the size is explicit: the renderer sends `claim: true` before counted input. The server does not infer ownership from `term.input`, because agent and scheduler input also reach the PTY.
- `isCountedInput` (`src/conduit-mcp/draft-input.ts:29`) is the one classifier of "a person typed or pasted". It already strips focus, mouse, cursor-position and device replies. No second classifier.
- A mirror sends no resize at all. The server ignores a non-claim resize from a non-owner anyway, as a guard.
- The mirror scales by xterm `fontSize`, never a CSS transform: a transform breaks mouse-cell mapping and selection.
- Scaling considers rows as well as columns. Below 70%, columns scroll sideways and the rows that don't fit are clipped at the top, so the prompt line stays visible. The spec covers width only.
- A grid is announced to mirrors **before** the PTY is resized. This is the order the owner pane has today, and ConPTY repaints immediately after a resize.
- Remote rows come only from machines this computer dialed (`NetworkState.machines`), never from a controller that dialed us (spec §4, "agents are listed only from machines this one added").
- An offline agent that was working reads as idle for grouping; every other state is kept, so rows don't jump groups when a link drops.
- Remote agents are in "No space" until M2.
- `alertsMuted` and `controller` are optional, additive keys in `network/links.json`. Its version stays 3: a bump would make an older build treat the file as read-only (`newer`).
- "Reconnect" on an offline pane reuses `connectMachine` (`webview/machines-store.ts:59`).

## Spec staleness
- §2.8 marks the refused back-link ASSUMED. Measured: it is refused today, pinned by the passing test "addSshPeer refuses a controller record: a dial never fills its endpoint" (`test/unit/network-link-manager.test.ts:1355`). Slice 5 inverts that test.
- DN-2's default, "one record with separate grants", is not enough. A peer holds one `conn`, and `keepConnection` (`src/network/link-state.ts:62`) closes the second connection as a duplicate. Both directions need a live connection; Slice 5 adds it.
- §4 "Both machines add each other: Allowed" cannot hold with an older peer, whose own `keepConnection` would keep closing one side. The add is refused with "update Conduit" below minor 13.
- **A Mac cannot be a linked machine today.** `recordPlatform` (`server/network/link-manager.ts:284`) records only Linux and Windows x64, and the probe reports macOS as `other` (`src/network/remote-scripts.ts:271`), which `server/network/bootstrap.ts:406` refuses as `remote_unsupported`. Read from code, not run on a Mac. So "Awby adds the Mac back" can't work on the owner's pair, though "the Mac adds Awby" does. See Decisions Needed.
- §2.8 says the owning machine's window "isn't told" of a size change. Precisely: hc's size event reaches Electron and is discarded (`size: () => {}` in `electron/terminal-host.ts` `attach`).
- `webview/remote-sessions.ts:46` also returns rows for controllers that dialed us, falling back to the link's name. Slice 2 filters them out and changes the test that pins the fallback.
- §2.1(7) lists rename, move, relaunch, new agent and closing a stopped session for remote rows. §6 puts them in M2. M1's row menu has Open and, for a running session, Close.
- §2.4 lists per-machine mute as belonging "to this window". The tray is computed in the server, so it is stored in this computer's link record. It is still never sent to the other machine.

## Global constraints
- Read `CLAUDE.md` in full. The rules that bite here: comments say WHY only, and a why that lives in a spec or ADR is a one-line pointer; no `as any`, `@ts-ignore`, `!important`, swallowed errors; PTY size must equal the xterm's size; each Windows `Terminal` needs the host's `windowsPty`; virtualized rows are direct keyed children; e2e writes into an xterm go through `writeToTerminal`.
- **Executors are Codex sessions, one per group, each in its own git worktree**, opened with no model override. Session name: ticket code, then a one- or two-word tag.
- **Lanes run only** `flock /tmp/claude-1000/conduit-gate.lock npm run verify:quick` and named `npx vitest run <file>` (no lock for named tests). Capture exit codes directly, never through a pipe. The lead runs `npm run verify` on the merged tree.
- **E2E is remote only:** `npm run e2e:remote -- <names>` from a committed SHA. The runner is Windows, so every scenario here also covers ConPTY. One `--full` run at a time across lanes.
- No lane launches the app, a browser or any other GUI. If a lane believes it must, it stops and reports. Apps tested on this machine stay hidden (`--ozone-platform=headless`).
- Lanes launch no agents. If the lead launches any, it passes an explicit non-Fable model.
- Never kill a process by name. Never touch a file outside the task's **Files** list.
- CI unit tests run on Ubuntu: no dependence on `path`, `\`, drive-letter casing or `process.platform`.
- File names are kebab-case; React components PascalCase; factories `createX`; constants UPPER_SNAKE; unit tests `test/unit/<name>.test.ts(x)`.
- User-visible strings live in `webview/machines-strings.ts` and `webview/sidebar-strings.ts`. Muted text is `--text-dim` (`--text-faint` is below 4.5:1 and is not used for words).
- Every UI change has an e2e with real mouse and keyboard input that asserts visibility and position (`boundingBox`), and a visual scene per new state in aero, aero-dark and neon.
- Every release section in `CHANGELOG.md` needs a bullet; only the lead edits it.

## Out of scope
Spaces sync, rename, move, relaunch and start on a remote (M2). Settings picker, remote settings, permission changes, answering a linked machine's own permission asks (M3). Guests. Pin, split, scheduling and move-to-window for remote rows. Making a Mac a linked machine.

## Contracts

The lead commits each block **before** opening that slice's lanes: C1 is Task 1.1, C2 is Task 2.1, C3 is Task 4.1, C4 is Task 5.1. Nothing is added to them by a lane.

### C1 — terminal size (link minor 12)

Minor 12 does not receive the monitor request priority added with minor 13.
```ts
// src/contracts/terminal-size.ts  (new)
import type { TermGeometry } from '../protocol';
/** Who set the size, as one window sees it. `name` is the owner's machine; null when it is unknown or 'you'. */
export interface SizeOwnerState { owner: 'you' | 'other' | 'none'; name: string | null }
/** A window that can own a session's size. `viewId` is null for a controller below minor 12. */
export type SizeViewer = { kind: 'app' } | { kind: 'link'; machineId: string; viewId: string | null };
export interface SizeReport { size: TermGeometry; claim: boolean }

// src/contracts/link-protocol.ts
export const LINK_PROTOCOL = { major: 1, minor: 12 } as const;       // was 11
export const SIZE_OWNER_MIN_MINOR = 12;
  | { t: 'drive.size'; viewId: string; sessionId: string; cols: number; rows: number; claim: boolean }  // controller → session's machine
  | { t: 'view.owner'; viewId: string; owner: 'you' | 'other' | 'none'; name: string | null }           // session's machine → controller

// src/contracts/server-protocol.ts
'term.resize': { sessionId: string; claim?: boolean } & TermGeometry;                                    // notification
'remote.resize': { params: { machineId: string; sessionId: string; cols: number; rows: number; viewId?: string; claim?: boolean }; result: Empty };
'term.size': { sessionId: string; size: TermGeometry; owner: SizeOwnerState };                           // event
'remote.owner': { viewId: string; owner: SizeOwnerState };                                              // event

// src/protocol.ts   host → webview, then webview → host
  | { type: 'term:size'; sessionId: string; size: TermGeometry; owner: SizeOwnerState }
  | { type: 'remote:owner'; viewId: string; owner: SizeOwnerState }
  | { type: 'term:resize'; sessionId: string; cols: number; rows: number; claim?: boolean }
  | { type: 'remote:resize'; viewId: string; machineId: string; sessionId: string; cols: number; rows: number; claim: boolean }
```
Validation: `drive.size` takes the checks of `drive.resize` plus a string `viewId` and boolean `claim`. `view.owner.name` is null or printable and at most `MAX_NAME_CHARS`. A `remote.resize` without `viewId` comes from an app older than this server and counts as a claim.

### C2 — remote rows (link minor 13)

Monitor requests carry optional `priority: RequestPriority` from minor 13. Missing priority is normal. The strict snapshot parser rejects invalid priority values.
```ts
// src/contracts/link-protocol.ts
export const LINK_PROTOCOL = { major: 1, minor: 13 } as const;
export const SESSION_DETAIL_MIN_MINOR = 13;
// MonitorSession gains, all optional on the wire and absent below minor 13:
  createdAt?: number;                                              // epoch ms, finite, >= 0
  lastActiveAt?: number;                                           // epoch ms, finite, >= 0
  statusText?: AgentStatusText;                                    // the text for its current state, at most STATUS_TEXT_LIMIT
  icon?: { kind: SessionIconKind | null; override: string | null }; // override: a kebab-case Lucide name, at most 64 chars
  space?: { sharedId: string; name: string } | null;               // M2 fills it; M1 always sends null

// src/agent-node.ts  (new)
export type AgentNode = Pick<Session, 'id' | 'name' | 'home' | 'roots' | 'status' | 'createdAt' | 'lastActiveAt'> &
  Partial<Pick<Session, 'projectId' | 'busy' | 'attentionReason' | 'stuckReason' | 'completions' | 'statusText'
    | 'blockedStatusText' | 'finishedMessage' | 'openedBy' | 'treeParentId'>> &
  { remote?: { machineId: string; machineName: string; offline: boolean } };

// src/sidebar-view.ts
export type AgentGrouping = 'status' | 'space' | 'type' | 'machine' | 'none';
export const LOCAL_MACHINE = 'local';
// AgentsView gains:  machines: string[];   /** Machine ids, or LOCAL_MACHINE. Empty = every machine. */
export const machineGroupKey = (machineId: string | undefined) => `machine:${machineId ?? LOCAL_MACHINE}` as const;
/** A saved machine group or filter has no effect while no machine is linked. */
export function effectiveAgentsView(view: AgentsView, linkedMachineIds: ReadonlySet<string>): AgentsView;

// src/sidebar-state.ts
export type AgentGroupKey = AgentGroup | 'flat' | `space:${string}` | `type:${string}` | `machine:${string}`;

// webview/remote-sessions.ts   (`parentSessionId` is renamed, and may now name a remote row)
export interface RemoteSessionRow { key: RemoteKey; id: string; machineName: string; machineState: MachineState; session: MonitorSession; parentId: string | null }
export function remoteNode(row: RemoteSessionRow): AgentNode;
```
A `Session` is assignable to `AgentNode`; an `AgentNode` is not assignable to `Session`, so the compiler keeps remote rows out of session code.

### C3 — alerts
```ts
// src/contracts/network-state.ts   own variant only
  | (NetworkLinkViewBase & { trust: 'own'; alertsMuted?: true })
// src/network/link-file.ts   OwnLinkRecord gains:  alertsMuted?: true;
// src/contracts/server-protocol.ts
'link.setAlertsMuted': { params: { machineId: string; muted: boolean }; result: Record<string, never> };
'remote.attention': { machineId: string; sessionId: string; machineName: string; label: string; kind: 'run-end' | 'needs-you'; requestKind?: RequestKind; count?: number };  // event
// src/protocol.ts
  | { type: 'activateRemote'; machineId: string; sessionId: string }                                    // host → webview
  | { type: 'network:alertsMutedResult'; requestId: number; ok: boolean }                               // host → webview
  | { type: 'network:setAlertsMuted'; requestId: number; machineId: string; muted: boolean }            // webview → host
```
`link.setAlertsMuted` throws `RpcFault('not_found')` for an unknown machine and `RpcFault('invalid')` for a guest or TLS link, or a non-boolean `muted`. `MachineView` is not changed: it is the shape the MCP tool `list_machines` returns. Grouped remote request alerts use the local request notice window per machine and this computer’s Away setting.

### C4 — two connections
```ts
// src/contracts/link-protocol.ts
export const MUTUAL_LINK_MIN_MINOR = 13;
// src/network/link-file.ts   OwnLinkRecord gains:  controller?: true;
/** This peer has dialed me. A record written before the key existed says so by having no endpoint. */
export const isController = (r: LinkRecord): boolean;   // own && ssh transport && (controller === true || ssh === null)
// src/network/link-channel.ts  (new)
export type LinkChannel = 'dialed' | 'accepted';        // who opened the connection: me, or the peer
export type FrameLane = 'control' | 'served' | 'either';
export function frameLane(t: LinkFrame['t']): FrameLane;
export function sendChannel(lane: FrameLane, up: { dialed: boolean; accepted: boolean }): LinkChannel | null;
export function admits(lane: FrameLane, channel: LinkChannel): boolean;
// server/network/link-manager.ts   LinkManager gains:
channelState(machineId: string, channel: LinkChannel): LinkState | null;
```
Lanes, as an exhaustive `Record<LinkFrame['t'], FrameLane>` so a new frame can't compile without one:

| Lane | Frames | Sent on | Accepted from |
|---|---|---|---|
| control | `call`, `drive.input`, `drive.resize`, `drive.size`, `drive.open`, `drive.close`, `drive.stage`, `drive.discard`, `fs.req`, `fs.write`, `fs.watch`, `fs.unwatch`, `git.req`, `request.answer`, `policy.push`, `policy.revoke`, `library.result`, `view.open`, `view.close` | dialed | accepted |
| served | `call.result`, `drive.result`, `drive.staged`, `fs.res`, `fs.changed`, `git.res`, `request.mirror`, `request.answered`, `policy.changed`, `policy.pushed`, `library.call`, `snapshot`, `view.opened`, `view.data`, `view.size`, `view.owner`, `view.end` | accepted | dialed |
| either | everything else: handshake and keep-alive, `caps`, `msg`, `ack`, `receipt`, `guest.directory` | dialed if up, else accepted | both |

A mutual peer publishes its session snapshot on the connection its controller opened.
For two-way records, results, `request.mirror` and `policy.changed` rely on the link manager’s lane check alone.

The table applies only while a record has both directions (`ssh !== null && isController(r)`). With one direction, today's per-module checks and their audited refusals are unchanged. M2's space sync will be an `either` frame; M3's settings frames will be `control` with `served` answers.

## Producer/consumer map
| Behavior changed | Produced by | Consumed by | Sides this plan touches |
|---|---|---|---|
| PTY size | `server/runtime/size-owner.ts` (was: every caller of `runtime.resize` in `server/services.ts:449,848`) | hc, `domain.resized`, scrollback ring, `session-screens`, local pane, remote panes | Producer and both panes. Ring, screens and domain are unaffected: they read the same `runtime.resize`, `domain.resized` and hc size event |
| Reconnect re-send of a size | `electron/terminal-host.ts:334` | size arbiter | Both |
| `drive.resize` from older controllers | their RemotePane on typing | `server/network/drive.ts` `serveResize` | Consumer only; treated as a claim, which is when they send it |
| Snapshot detail | `monitorRows` in `server/network/monitor-publisher.ts` | `remote-directory`, `webview/remote-sessions.ts`, MCP `list_sessions` | Producer and webview. `list_sessions` builds its rows from named fields, so it doesn't change (guarded in Task 2.2) |
| Remote rows | `remoteSessionRows` | sidebar, `app.tsx`, `center-pane.tsx`, `link-page.tsx`, right pane | All |
| Remote completions and attention | peer snapshot | `useAgentRuntime`, `remote-attention.ts`, tray | All |
| Mirrored open requests | `src/conduit-mcp/remote-requests.ts` | Needs-you queue, tray (counts them today, stale ones included) | Tray only. The queue is unchanged, and alerts read the snapshot's own request list |
| `attention.edge` | local attention | `electron/server-events.ts` | Neither: remote alerts use their own event, because this one is keyed by a local session |
| Live connection per peer | `link-manager.ts` | every module under `server/network/` that asks for a link's state or role | Both; the call sites are in Task 5.4 |
| `alertsMuted` | machine page | `remote-attention.ts`, `tray-channel.ts` | Both |

## File map
| Path | Action | Responsibility |
|---|---|---|
| `src/contracts/terminal-size.ts` | create | Size ownership types |
| `src/contracts/link-protocol.ts`, `src/contracts/server-protocol.ts`, `src/contracts/network-state.ts`, `src/protocol.ts` | modify | Contracts C1 to C4 |
| `server/runtime/size-owner.ts` | create | The size arbiter |
| `server/services.ts` | modify | Arbiter wiring; `term.resize`, drive |
| `server/network/drive.ts`, `server/network/view-relay.ts` | modify | `drive.size`, `view.owner`, older peers |
| `server/network/index.ts`, `server/network/c2.ts` | modify | Wiring of every new server piece |
| `electron/terminal-host.ts`, `electron/remote-panes.ts`, `electron/server-events.ts`, `electron/main.ts` | modify | Pass size, owner and alerts to windows |
| `webview/terminal-grid.ts` | create | Mirror layout and the grid controller both panes share |
| `webview/components/size-hint.tsx` | create | "Sized for …" and **Use this size** |
| `webview/components/terminal-pane.tsx`, `webview/components/remote-pane.tsx` | modify | Use the grid controller; offline and ended states |
| `server/network/monitor-publisher.ts` | modify | Snapshot detail, stripped for older peers |
| `src/agent-node.ts` | create | Neutral node type |
| `src/agent-tree.ts`, `src/sidebar-state.ts`, `src/sidebar-view.ts`, `src/session-groups.ts` | modify | Tree, state, view and search over `AgentNode` |
| `webview/remote-sessions.ts`, `webview/use-agent-runtime.ts`, `webview/sidebar-view-menu.ts`, `webview/components/view-menu.tsx` | modify | Remote nodes; runtime; machine group and filter |
| `webview/components/sidebar.tsx`, `webview/components/session-card.tsx`, `webview/components/remote-session-row.tsx`, `webview/components/center-pane.tsx`, `webview/components/project-group-header.tsx` | modify | Remote rows and machine headings in the tree |
| `webview/machines-strings.ts`, `webview/sidebar-strings.ts`, `webview/icons.tsx`, `webview/styles.css`, `webview/app.tsx` | modify | Strings, link icon, styles, app wiring |
| `server/network/remote-attention.ts` | create | Baseline and edges for linked machines |
| `src/os-attention.ts`, `src/tray-counts.ts`, `server/tray-channel.ts` | modify | Notification text; tray counts with remotes |
| `webview/components/link-page.tsx`, `webview/machines-store.ts` | modify | **Mute alerts** switch and its request |
| `src/network/link-channel.ts` | create | Frame lanes |
| `src/network/link-file.ts`, `server/network/link-store.ts`, `server/network/link-manager.ts`, `server/network/machines.ts` | modify | `controller`, `alertsMuted`, two connections, demote on remove |
| `server/network/calls.ts`, `requests.ts`, `policy.ts`, `fs-serve.ts`, `git-serve.ts`, `library-link.ts` in `server/network/` | modify | Role and state per direction |
| `test/unit/size-owner.test.ts`, `terminal-grid.test.ts`, `size-hint.test.tsx`, `agent-node.test.ts`, `remote-attention.test.ts`, `link-channel.test.ts` in `test/unit/` | create | Unit tests |
| `test/e2e/net-shared-size.e2e.mjs`, `net-remote-agents.e2e.mjs`, `net-remote-alerts.e2e.mjs`, `net-mutual-add.e2e.mjs` in `test/e2e/` | create | E2E |
| `test/e2e/net-machines-ui.e2e.mjs`, `test/e2e/net-remote-files.e2e.mjs`, `test/e2e/net-drive.e2e.mjs` | modify | Selectors and calls that change |
| `test/e2e/visual/shoot.mjs` | modify | Visual scenes |
| Existing unit tests named in each task | modify | Changed and added cases |
| `CHANGELOG.md` | modify | One bullet per slice |

## Surfaces
No design reference exists for any row. Reason, the same for all: `no reference: the owner delegated design choices (LM-D6)`. The lead captures every scene in aero, aero-dark and neon, and the owner signs off before release.

| # | Surface and state | Layout and tokens | Scene | Reference |
|---|---|---|---|---|
| 1 | Local terminal, mirror, window larger | Grid at chosen size, top-left, rest of the pane `--panel` with a 1px `--border` at the grid's right and bottom edge. Hint bar above the terminal: 28px high, 10px side padding, `--text-dim`, bottom border `--border`, text left, `.btn .btn--sm` right | `links-size-letterbox` | no reference: delegated (LM-D6) |
| 2 | Remote terminal, mirror, window smaller | Same hint bar; text scaled to 70% at least | `links-size-scaled` | no reference: delegated (LM-D6) |
| 3 | Mirror below 70% | As 2, with a horizontal scrollbar under the grid; `--focus-ring-inset` when the scroller has keyboard focus | `links-size-scroll` | no reference: delegated (LM-D6) |
| 4 | Remote agent row | Local row geometry. 12px link icon in `--text-dim` between name and state mark, in a 24px hit area with a tooltip. No machine text, no badge | `links-agents-remote` | no reference: delegated (LM-D6) |
| 5 | Remote agent row, offline | Name and icon in `--text-dim`, glyph at `--state-disabled-o`, "Offline" where the status text was, hollow mark | `links-agents-offline` | no reference: delegated (LM-D6) |
| 6 | Agents grouped by machine | Existing group header. "This computer" first, then machines by name; an offline machine's header reads "{name}, offline" | `links-agents-by-machine` | no reference: delegated (LM-D6) |
| 7 | View menu with machines | "By machine" as the fourth Group radio; under Filter a "Machine" chip row, styled as the agent-type chips | `links-agents-view-menu` | no reference: delegated (LM-D6) |
| 8 | Agents list, only remote agents | The list and its header, never the first-run message | `links-agents-only-remote` | no reference: delegated (LM-D6) |
| 9 | Agents list, filter matches nothing | Existing empty block with "No agents match" and a `.btn .btn--sm` "Clear filters" | `links-agents-no-match` | no reference: delegated (LM-D6) |
| 10 | Remote row menu | Existing `ContextMenu`: Open, then Close (running only) | `links-agents-row-menu` | no reference: delegated (LM-D6) |
| 11 | Remote pane, link lost | Last screen at 0.45 opacity (existing), note bar "{machine} is offline" with `.btn .btn--sm` "Reconnect" at its right | `links-remote-pane-offline` | no reference: delegated (LM-D6) |
| 12 | Remote pane, session gone | Last screen, note "Session ended" | `links-remote-pane-ended` | no reference: delegated (LM-D6) |
| 13 | Machine page, Mute alerts | `.link-page__line` with a `Toggle`, in a section "Alerts" above "Rules and activity" | `links-machine-mute` | no reference: delegated (LM-D6) |
| 14 | Add a machine, peer too old to link both ways | Existing dialog error: "Update Conduit on {machine} to link both ways." | `links-add-mutual-old` | no reference: delegated (LM-D6) |

The OS notification has no scene because the OS draws it; Task 4.5 asserts its text.

## Scripts
None. The one repeated edit, renaming `parentSessionId`, is six files and the compiler finds each.

## Slices

### Slice 1: One size per session (ships alone)

**Check:** `npm run e2e:remote -- net-shared-size net-drive net-machines-open-fresh` passes, and `npm run verify` exits 0 on the merged tree.

**Parallel groups:** G1: T1.2, T1.3, T1.7 (in order) · G2: T1.4, T1.5, T1.6 (in order) · Serial: T1.1 first, T1.8 last
**Claims (serial lane):** `src/contracts/link-protocol.ts`, `src/contracts/server-protocol.ts`, `src/protocol.ts`, `electron/server-events.ts`, `webview/app.tsx`, `webview/styles.css`, `webview/machines-strings.ts`, `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`. G1 alone edits `server/services.ts`, `server/network/index.ts` and `server/network/c2.ts` in this slice.

#### Task 1.1: Contracts C1 and the host pass-through (lead)
**Files:**
- Create: `src/contracts/terminal-size.ts`
- Modify: `src/contracts/link-protocol.ts` (`LINK_PROTOCOL` :51, union :231, parser beside `drive.resize` :625 and `view.size` :601), `src/contracts/server-protocol.ts`, `src/protocol.ts`
- Modify: `electron/server-events.ts` (handlers map), `electron/terminal-host.ts`, `electron/remote-panes.ts`, `webview/components/remote-pane.tsx` (:234 only)
- Modify: `webview/machines-strings.ts` (`sizedFor(name)` "Sized for {name}", `sizedForOther` "Sized for another window", `useThisSize` "Use this size")
- Test: `test/unit/link-protocol.test.ts` (`SAMPLES`), `test/unit/terminal-host.test.ts`, `test/unit/remote-panes.test.ts`

**Interfaces:**
- Produces: all of C1; `terminals.sized(e: ServerEvents['term.size']): void`; `remotePanes.owner(e: ServerEvents['remote.owner']): void`; `terminals.resize(sessionId: string, g: TermGeometry & { claim?: boolean }): void`
- Consumes: nothing

**Call sites:** `terminals.resize` at `electron/main.ts:4587` already passes the whole message. `remotePanes.resize` at `electron/main.ts:4439` likewise. The only sender of `remote:resize` is `webview/components/remote-pane.tsx:234`: add `viewId` and `claim: true` there so the tree type-checks; Task 1.6 replaces it.

**Steps:**
- [ ] Failing test that proves the spec's "isn't told" row: 'tells the window when the session takes another size' — after `term.size {size: 120×40, owner: other}`, `sendToOwner` received `{type:'term:size', size:{cols:120,rows:40}, owner:{owner:'other',name:'Mac'}}`. Expect FAIL: no such handler. **If it already passes**, the window is told by another path: stop, and find that path before adding a second one.
- [ ] Failing test: 'a mirror pane re-sends no size when the server reconnects' — after `sized` with owner `other`, `serverConnected()` sends `term.facts` and no `term.resize`. With owner `you` it sends both.
- [ ] Failing test: `parseLinkFrame` accepts both new frames, and refuses `drive.size` with `cols: 80.5`, `claim: 1` or an extra key.
- [ ] Implement. `sized` keeps the last owner on the pane.

#### Task 1.2: The size arbiter (G1)
**Files:**
- Create: `server/runtime/size-owner.ts`
- Test: `test/unit/size-owner.test.ts`

**Interfaces:**
- Consumes: `SizeViewer`, `SizeReport` from `src/contracts/terminal-size.ts`
- Produces:
```ts
export const SIZE_CLAIM_INTERVAL_MS = 500;
export interface SizeArbiterDeps {
  /** Told before `apply`, and after any report that was ignored. Must not throw. */
  announce(sessionId: string, size: TermGeometry, owner: SizeViewer | null): void;
  apply(sessionId: string, size: TermGeometry): void;
  currentSize(sessionId: string): TermGeometry | undefined;
  now(): number;
  after(fn: () => void, ms: number): () => void;
}
export interface SizeArbiter {
  report(sessionId: string, viewer: SizeViewer, report: SizeReport): void;
  viewing(sessionId: string, viewer: SizeViewer): void;
  left(sessionId: string, viewer: SizeViewer): void;
  /** Every session the viewer was in: an app or a link that went away. */
  leftEverywhere(match: (viewer: SizeViewer) => boolean): void;
  ownerOf(sessionId: string): SizeViewer | null;
  forget(sessionId: string): void;
  stop(): void;
}
export function createSizeArbiter(deps: SizeArbiterDeps): SizeArbiter;
```

**Steps** — one failing test each, `apply`/`announce` recorded in one ordered list:
- [ ] 'a claim takes the size and announces before applying' — list is `[announce 120×40, apply 120×40]`.
- [ ] 'a plain resize from a non-owner leaves the PTY alone' — no `apply`; `announce` repeats the current size and owner, so the sender learns it is a mirror.
- [ ] 'a plain resize from the owner applies.'
- [ ] 'the first window to show an unowned session adopts it' — plain report, owner null, no other viewer present: applies and owns. With another viewer present it is ignored.
- [ ] 'two windows claiming in turn change the size at most every 500 ms, ending on the last' — claims at 0, 100 and 200 ms give `apply` at 0 and 500 ms, the second with the 200 ms size. A claim by the current owner is not delayed.
- [ ] 'an owner that leaves keeps the size' — `ownerOf` is null, nothing applied, `announce` with owner null.
- [ ] 'an owner that leaves during the wait drops its held claim'; 'forget and stop cancel timers'.

#### Task 1.3: Drive and relay (G1)
**Files:**
- Modify: `server/network/drive.ts` (`DriveFrame`, `DriveDeps`, `Drive`, `serveResize`, `resize`), `server/network/view-relay.ts`
- Test: `test/unit/network-drive.test.ts`, `test/unit/network-view-relay.test.ts`

**Interfaces:**
- Consumes: C1 frames; `SIZE_OWNER_MIN_MINOR`; `SizeOwnerState`
- Produces:
```ts
// DriveDeps: `resize(sessionId, size)` is replaced by
reportSize(sessionId: string, viewer: { machineId: string; viewId: string | null }, report: SizeReport): void;
peerMinor(machineId: string): number | null;
// Drive: `resize(machineId, sessionId, cols, rows)` is replaced by
size(machineId: string, sessionId: string, viewId: string | null, report: SizeReport): void;
// ViewRelayDeps gains; emitTo's E also admits 'remote.owner'
peerMinor(machineId: string): number | null;
viewing(sessionId: string, viewer: { machineId: string; viewId: string }): void;
left(sessionId: string, viewer: { machineId: string; viewId: string }): void;
ownerFor(sessionId: string, viewer: { machineId: string; viewId: string }): SizeOwnerState;
// the object createViewRelay returns gains
/** Sends every served view of the session its grid and its own reading of the owner. */
sizeAnnounced(sessionId: string, size: TermGeometry): void;
```
**Call sites:** `drive.resize` → `server/network/c2.ts:191`; `deps.drive.resize` → `server/services.ts:449`; `createViewRelay` → `server/network/index.ts:578`; unit tests `test/unit/network-drive.test.ts:149,245-249,410`. Task 1.7, next in this lane, changes the first three, so the lane hands over only after 1.7.

**Steps:**
- [ ] 'drive.size with claim reports a claim for that view' — `reportSize` gets `{machineId, viewId:'v-1'}` and `claim: true`.
- [ ] 'a drive.resize from an older controller counts as a claim' — `viewId: null, claim: true`.
- [ ] 'drive.size is refused like drive.resize' — capability off, unknown session, `cols: 0`, and a machine I dialed: no report, one audit entry.
- [ ] 'a size goes to an older peer as drive.resize, and only for a claim' — at minor 11, claim sends `drive.resize`, a plain report sends nothing; at 12 both send `drive.size`.
- [ ] 'sizeAnnounced sends view.size then view.owner', and at minor 11 only `view.size`.
- [ ] 'a view that ends leaves', for close, link down, resync, exit and refusal. A view is `viewing` only after `view.opened` was sent, and is then sent its `view.owner`.
- [ ] 'a view.owner frame for my own view becomes remote.owner to the window that attached it'; one for an unknown view is dropped.
- A C2 caller with no view ID sends `drive.resize` at every link minor. The receiver records a claim with a null view ID.
- While a C2 attach is pending, Electron queues unowned view events by ID and delivers the matching view's events in order after `remote:attached`. A closed attaching window discards its queue, and completion of the last attach clears any unmatched events.

#### Task 1.4: Grid layout, controller and hint (G2)
**Files:**
- Create: `webview/terminal-grid.ts`, `webview/components/size-hint.tsx`
- Test: `test/unit/terminal-grid.test.ts`, `test/unit/size-hint.test.tsx`

**Interfaces:**
- Produces:
```ts
export const MIN_MIRROR_SCALE = 0.7;
/** `own` is what fits at `fontSize`. fontSize is floored to 0.5 px and never under 70% of the chosen size. */
export function mirrorLayout(i: { grid: TermGeometry; own: TermGeometry; fontSize: number }): { fontSize: number; scrollX: boolean };
/** A peer below minor 12 sends no owner: it is you while the grid is the one you last claimed. */
export function legacyOwner(grid: TermGeometry, claimed: TermGeometry | null, machineName: string): SizeOwnerState;
export interface GridView {
  readonly owner: SizeOwnerState;
  /** The session's grid, or its owner, changed. */
  apply(size: TermGeometry, owner: SizeOwnerState): void;
  /** The container or the chosen font changed: an owner refits and reports, a mirror only re-lays out. */
  refit(): void;
  /** Claims first when a person typed into a mirror, then sends. */
  input(data: string): void;
  claim(): void;
  dispose(): void;
}
export function createGridView(o: {
  term: Pick<Terminal, 'cols' | 'rows' | 'resize' | 'options'>;
  fit: Pick<FitAddon, 'fit' | 'proposeDimensions'>;
  visible(): boolean;
  chosenFontSize(): number;
  initialOwner: SizeOwnerState;
  report(size: TermGeometry, claim: boolean): void;
  send(data: string): void;
  onChange(state: { owner: SizeOwnerState; scrollX: boolean }): void;
}): GridView;
/** The panes register under their session id or remoteKeyId, so the palette command reaches the active one. */
export function registerGridView(key: string, view: GridView): () => void;
export function gridViewOf(key: string): GridView | undefined;
// webview/components/size-hint.tsx
export function SizeHint(props: { owner: SizeOwnerState; onClaim: () => void }): JSX.Element | null;
```
**Steps:**
- [ ] `mirrorLayout`: grid 80×24 in own 120×40 at 14 px → `{14, false}`; grid 120×40 in own 100×40 → `{11.5, false}`; grid 200×40 in own 80×40 → `{9.8, true}` (the floor is exact, not rounded down).
- [ ] 'typing in a mirror claims, then sends' — order is `report(own, true)` then `send('a')`; `'\x1b[I'`, an SGR mouse report and a cursor-position reply only `send`.
- [ ] 'a paste claims'. 'typing as owner only sends'.
- [ ] 'a mirror takes the exact grid and reports nothing on refit'. 'an owner refit reports with claim false'.
- [ ] 'claim restores the chosen font size before fitting'. 'a hidden pane neither fits nor claims, and lays out when shown'.
- [ ] `SizeHint`: "Sized for Mac" with the button; name null → "Sized for another window"; owner `you` renders nothing; Enter on the button calls `onClaim`. The text is `role="status"`.

#### Task 1.5: The local pane (G2)
**Files:**
- Modify: `webview/components/terminal-pane.tsx` (`tellHostSize` :200, `fitIfVisible` :1068, `ptySize` :1101, `onData` :1128, `sync` :1163, `refitAfterFonts`, refit :1252, zoom :1285, the JSX wrapper)
- Test: `test/unit/terminal-grid.test.ts`

**Interfaces:** Consumes `createGridView`, `SizeHint`, and the `term:size` message. `createPtySizeSync` stays the gate for the owner's own reports; `report` from it posts `term:resize` only while `owner` is `you`. `initialOwner` is `{owner:'you', name:null}`.

**Steps:**
- [ ] Failing test: 'a size that arrives during a replay is applied when the replay ends', using the existing `replayRef` deferral, so the replay's own grid is never overwritten midway.
- [ ] Implement. A mirror's pane keeps its `windowsPty` option and `matchConhostCellWidths`, so a ConPTY rows-grow keeps its lines.
- [ ] The horizontal scroller wraps `.termpane`, is focusable only while `scrollX`, scrolls 4 cells on Left and Right, and never takes those keys while the terminal has focus.

#### Task 1.6: The remote pane (G2)
**Files:**
- Modify: `webview/components/remote-pane.tsx` (the `staleRef` logic, `handle`, `onData`, the note bar)
- Test: `test/unit/remote-pane.test.tsx` (:234-381 pin the old rule)

**Interfaces:** Consumes `createGridView`, `legacyOwner`, `SizeHint`, `remote:owner`. `initialOwner` is `{owner:'none', name:null}`.

**Steps:**
- [ ] Change the pinned tests first: the first keystroke posts `remote:resize` with `viewId` and `claim: true`, then `remote:input`; a second keystroke posts only `remote:input`; a window resize as a mirror posts nothing; as the owner it posts `claim: false`.
- [ ] 'with no remote:owner, typing makes you the owner and a different grid makes the machine the owner'.
- [ ] 'a read-only view (drive off) shows no Use this size button'.

#### Task 1.7: Server wiring (G1)
**Files:**
- Modify: `server/services.ts` (:449 drive deps, :845 `term.resize`, :917 `disconnected`, session removal, `close`), `server/network/index.ts` (:447 frame routing, :578 relay, :593 drive), `server/network/c2.ts` (:186)
- Test: `test/unit/server-compose-services.test.ts`

**Interfaces:** Consumes `createSizeArbiter`, `Drive.size`, `relay.sizeAnnounced`. `apply` is `runtime.resize` then `domain.resized`. `announce` emits `term.size` with the app's reading and calls `relay.sizeAnnounced`. An owner's name is the link's name for a link viewer and `selfName()` for the app.

**Steps:**
- [ ] Failing test (the spec's measured repro, in-process): 'a plain term.resize from the app does not change a size a link owns' — after a `drive.size` claim at 120×40, `term.resize` 80×24 leaves the runtime at 120×40 and emits `term.size {120×40, owner:{owner:'other'}}`.
- [ ] 'term.resize with no claim still sizes a session nobody owns', so the existing e2e helpers keep working.
- [ ] 'agent input, scheduler input and auto-resume never claim' — drive them through `send_input` and the scheduler path and assert no size event.

#### Task 1.8: Palette command, styles, e2e, scenes (lead, serial)
**Files:**
- Create: `test/e2e/net-shared-size.e2e.mjs`
- Modify: `webview/app.tsx`, `webview/styles.css`, `test/e2e/net-drive.e2e.mjs` (:119 pass `claim: true`), `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`

**Interfaces:** Consumes `gridViewOf(key: string): GridView | undefined`.

Two app profiles share one session over `fake-ssh.cjs`; each is launched through `launchElectron`. The session runs a small program that prints its own column count on every resize.
**Steps:**
- [ ] Add the palette command "Use this size for the terminal", listed only while the active terminal's `owner` is not `you`. Focus returns to the terminal. Style the hint and the scroller as surfaces 1 to 3 say.
- [ ] 'typing decides the size': type in A with `page.keyboard`; within 500 ms `pollUntil` sees both xterms at A's columns and rows, and their logical lines are equal. Then type in B.
- [ ] 'resizing the mirror leaves the program alone': resize B's window; the program prints no new size.
- [ ] 'focus, click, wheel and mouse reports don't claim': turn on mouse tracking, click and wheel with the real mouse in the mirror; the size stays.
- [ ] 'Use this size': click it; then again by Tab and Enter. The button's box is inside the pane and above the first terminal row. Focus is in the terminal afterwards.
- [ ] 'a grid too wide scrolls': the scroller's `scrollLeft` moves by wheel and by Right key.
- [ ] 'rows grow under ConPTY': claim from 24 to 40 rows; lines printed before the claim are all still in both buffers.
- [ ] 'restarting the mirror's server leaves the size alone'.
- [ ] Scenes `links-size-letterbox`, `links-size-scaled`, `links-size-scroll`, with no font transition under reduced motion.

### Slice 2: Remote agents join the tree

**Check:** `npx vitest run test/unit/network-monitor-publisher.test.ts test/unit/agent-node.test.ts test/unit/agent-tree.test.ts test/unit/agent-tree-view.test.ts test/unit/remote-sessions.test.ts test/unit/view-menu.test.tsx` passes on the merged tree, and `npm run verify:quick` exits 0.

**Parallel groups:** G1: T2.2 · G2: T2.3, T2.4 (in order) · Serial: T2.1 first
**Claims (serial lane):** `src/contracts/link-protocol.ts`

#### Task 2.1: Contracts C2 and the two proofs (lead)
**Files:**
- Modify: `src/contracts/link-protocol.ts` (`LINK_PROTOCOL`, `MonitorSession`, `isMonitorSession` :1159)
- Test: `test/unit/link-protocol.test.ts`, `test/unit/network-service.test.ts`, `test/unit/network-monitor-publisher.test.ts`

**Interfaces:** Produces the link-protocol part of C2.

**Steps:**
- [ ] **Proof for "All remote sessions already reach the window" (ASSUMED):** in `network-service.test.ts`, 'a linked machine's sessions all reach the network state, with or without a lead' — three sessions with `openedBy: null` sent as a snapshot appear in `state().links[0].snapshot.sessions`. Expected to PASS at once. **If it fails**, rows are lost before the window: stop, and the loss is fixed in `remote-directory` or the publisher before any sidebar task starts.
- [ ] **Proof for "Space information is removed before sending" (ASSUMED):** in `network-monitor-publisher.test.ts`, 'no snapshot row carries a space' — a source row with `spaceId: 'p1'` gives a wire row without `spaceId`. Expected to PASS. **If it fails**, local space ids already cross the link: M2's identity must replace that field rather than add one, and C2's `space` is re-agreed.
- [ ] Failing test: 'a row with every detail field parses; a bad one is refused' — `createdAt: -1`, a 65-character `icon.override`, `space: {}` and an unknown key each give null.

#### Task 2.2: Publish the detail (G1)
**Files:**
- Modify: `server/network/monitor-publisher.ts` (`monitorRows` :40, `withoutOpeners` :80, the push path)
- Test: `test/unit/network-monitor-publisher.test.ts`

**Interfaces:** Consumes C2's `MonitorSession` fields and `SESSION_DETAIL_MIN_MINOR`. Produces no new export.

**Steps:**
- [ ] 'a peer below minor 13 gets none of the detail fields' — `createdAt`, `lastActiveAt`, `statusText`, `icon` and `space` are absent as keys, not undefined, beside the existing opener rule for minor 2.
- [ ] 'the status text is the one for the state' — blocked sends `blockedStatusText`, a finished run `finishedMessage`, otherwise `statusText`.
- [ ] 'a messaging-only peer gets no detail'. 'space is null'.
- [ ] 'list_sessions keeps its shape': an entry from `src/network/remote-directory.ts:123` has exactly today's keys when the snapshot carries every detail field. Add it to the directory's existing unit test, `test/unit/network-remote-directory.test.ts`.

#### Task 2.3: Nodes, states and the tree (G2)
**Files:**
- Create: `src/agent-node.ts`
- Modify: `src/agent-tree.ts`, `src/sidebar-state.ts`, `src/sidebar-view.ts`, `src/session-groups.ts`, `webview/use-agent-runtime.ts`, `webview/sidebar-view-menu.ts`, `webview/sidebar-strings.ts`, `webview/components/view-menu.tsx`
- Modify: `webview/components/sidebar.tsx`
- Test: `test/unit/agent-node.test.ts`, `test/unit/agent-tree.test.ts`, `test/unit/agent-tree-view.test.ts`, `test/unit/sidebar-state.test.ts`, `test/unit/view-menu.test.tsx`, `test/unit/session-card.test.ts`

**Interfaces:**
- Produces C2's `AgentNode`, `AgentGrouping`, `AgentsView.machines`, `LOCAL_MACHINE`, `machineGroupKey`, `effectiveAgentsView`, `AgentGroupKey`. These functions take `AgentNode` where they took `Session`, with no other change: `sessionTreeParent`, `inSelection`, `buildAgentTree`, `buildSpaceRows`, `agentOwnState`, `agentRowStatusText`, `advanceAgentRuntime`, `useAgentRuntime`, `agentViewCounts`.
- `buildAgentTree` gains `machines?: readonly { id: string }[]` (linked machines in name order). Keep `remoteChildren` and `remoteChildCount` until T3.2, when the sidebar starts feeding remote nodes into the tree.
- `sessionMatchesFilter` context gains `machineName?: string`.
- `buildAgentsViewMenu(view: AgentsView, counts: { running: number; needsYou: number }, machines: readonly { id: string; name: string }[], onChange: (next: AgentsView) => void): ViewMenuModel`

**Call sites:** `buildAgentTree` → `sidebar.tsx:578`; `agentViewCounts` and `buildAgentsViewMenu` → `sidebar.tsx:1181-1183`; `useAgentRuntime` → `app.tsx:2322`; `coerceAgentsView` → `src/settings.ts:535`. A `Session[]` still type-checks at each, so `app.tsx` needs no edit here. `sidebar.tsx:1181` passes `[]` for machines until Slice 3.

**Steps:**
- [ ] Type guard in `agent-node.test.ts`: `expectTypeOf<Session>().toMatchTypeOf<AgentNode>()` and `expectTypeOf<AgentNode>().not.toMatchTypeOf<Session>()`.
- [ ] 'a remote agent nests under a local lead, and under a remote one'. 'grouped by machine, a child whose lead is elsewhere is a root of its own machine'.
- [ ] 'By machine lists this computer first, then machines in the given order'. 'a fold of machine:m-1 survives parseSidebarUi'.
- [ ] 'an offline working agent counts as idle; an offline blocked one stays in Needs you'. 'offline agents are not in the running count'.
- [ ] 'with no machine linked, a saved machine group falls back to By status and the filter is ignored' — and the saved setting itself is not rewritten.
- [ ] 'the menu has no machine option or chips when machines is empty'. 'Reset clears the machine filter'.

#### Task 2.4: Remote rows as nodes (G2)
**Files:**
- Modify: `webview/remote-sessions.ts`
- Modify (rename only): `webview/components/sidebar.tsx`, `test/unit/remote-changes-view.test.tsx`, `test/unit/right-pane-remote-changes.test.tsx`, `test/unit/remote-files-view.test.tsx`, `test/unit/sidebar-tree-ui.test.ts`
- Test: `test/unit/remote-sessions.test.ts`

**Interfaces:** Produces `RemoteSessionRow.parentId` and `remoteNode(row: RemoteSessionRow): AgentNode`. `remoteSessionRows(state, localSessions)` keeps its signature.

**Steps:**
- [ ] Change the pinned fallback test to 'a controller that dialed us gives no rows'.
- [ ] 'an opener on the same machine, on this one, and on another linked machine each resolve to a row id'; an unknown handle gives null.
- [ ] 'remoteNode falls back for an older machine' — no `createdAt` gives 0 for both times, never NaN, and no status text.
- [ ] 'remoteNode marks every state but up and degraded offline'.

### Slice 3: Remote agents in the sidebar

**Check:** `npm run e2e:remote -- net-remote-agents net-machines-ui net-remote-files net-machines-open-fresh` passes.

**Parallel groups:** G1: T3.1, T3.2 (in order) · G2: T3.3 · Serial: T3.0 first; T3.4, T3.5 last
**Claims (serial lane):** `webview/app.tsx`, `webview/styles.css`, `webview/machines-strings.ts`, `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`

#### Task 3.0: Strings and props (lead)
**Files:**
- Modify: `webview/machines-strings.ts`, `webview/components/remote-session-row.tsx` (:56), `webview/components/sidebar.tsx` and `webview/components/center-pane.tsx` (prop types only), `webview/app.tsx`
- Test: `test/unit/remote-sessions.test.ts`

**Interfaces:** Produces the props, passed by `app.tsx` with working handlers, so both lanes type-check from the start:
```ts
// Sidebar
onCloseRemote(key: RemoteKey): void;            // confirmRemoteClose, then remote:close
// CenterPane
activeRemoteGone: RemoteSessionRow | null;      // the last row of an active remote that vanished
onReconnectMachine(machineId: string): void;    // connectMachine
```
Strings: `onMachine(name)` "On {name}", `onMachineOffline(name)` "On {name}, offline", `offline` "Offline", `paneOffline(name)` "{name} is offline", `reconnect` "Reconnect". `remoteRowLabel` becomes `(o: { label: string; state: string; machine: string; offline: boolean }) => string`. `badge` stays until its last caller goes in T3.4.

**Steps:**
- [ ] Failing test in `test/unit/remote-sessions.test.ts`: 'the row label names the machine, and offline when it is' — "build, Working, on Awby" and "build, Offline, on Awby". Its one caller, `webview/components/remote-session-row.tsx:56`, changes with it.
- [ ] The effect at `webview/app.tsx:2560` no longer clears `activeRemote` when its row vanishes; it keeps the last row as `activeRemoteGone`. The effect at :2508 stays.

#### Task 3.1: The row (G1)
**Files:**
- Modify: `webview/components/remote-session-row.tsx`, `webview/icons.tsx` (a `link` glyph beside `IconPlug` :477)
- Test: `test/unit/sidebar-tree-ui.test.ts`

**Interfaces:** Produces `IconLink` and
```ts
export function RemoteSessionRow(props: {
  row: RemoteSessionRowModel; tree: AgentTreeRow; level: number; guides: RowGuides; lastChild: boolean; selected: boolean; tabbable: boolean;
  onSelect(): void; onToggleFold(): void; onContextMenu(e: React.MouseEvent): void; onFocus?(): void;
}): JSX.Element;
```
where `RemoteSessionRowModel` is the type `RemoteSessionRow` from `webview/remote-sessions.ts`, imported under that alias.

**Steps:**
- [ ] 'the row's text has no machine name' — `textContent` lacks it, `aria-label` has "on {machine}", and the icon is `aria-hidden` with the tooltip "On {machine}".
- [ ] 'focusing the row by keyboard shows the tooltip'. 'offline replaces the status text with Offline and adds it to the name'.
- [ ] 'the icon comes from the snapshot, then from the agent id for an older machine'.

#### Task 3.2: The tree (G1)
T3.1 and T3.2 land in one commit because the row's tree model is first available here.
**Files:**
- Modify: `webview/components/sidebar.tsx` (`flattenGroup` :110, `remoteByLead` :551, `onTreeKey` :839, `liveCount` :1180, empty states :1194-1221), `src/agent-tree.ts`, `webview/components/project-group-header.tsx`, `webview/components/session-card.tsx` (remove `remoteChildren` and `remoteChildCount` when the sidebar feeds remote nodes into the tree)
- Test: `test/unit/agent-tree.test.ts`, `test/unit/session-card.test.ts`
- Test: `test/unit/sidebar-tree-ui.test.ts`

**Interfaces:**
- Consumes: `remoteNode`, `buildAgentTree`, `effectiveAgentsView`, `buildAgentsViewMenu`, `RemoteSessionRow`.
- Consumes: `onCloseRemote(key: RemoteKey): void` from T3.0. `remoteRows` and `onSelectRemote` are unchanged.
- `remoteByLead`, `FlatRemote` and `leadOfRemote` are deleted; a row is remote when its id is in `remoteById`.

**Steps:**
- [ ] 'an agent with no lead is a row' (the owner's report). 'search by machine name finds its agents'.
- [ ] 'Up, Down, Left, Right, Home, End and Enter cross local and remote rows in visual order'.
- [ ] 'only remote agents: the list shows, not the first-run message'. 'No agents match offers Clear filters, which clears search, kind, state and machine'.
- [ ] 'the menu on a remote row has Open and Close only; a stopped one has Open only', by right-click and by the keyboard menu key. Drag, pin and F2 do nothing on a remote row.
- [ ] 'when the focused row vanishes, the next row takes focus'.
- [ ] Each row stays a direct keyed child. 150 remote rows render only the visible window.
- [ ] A saved machine filter ignores removed ids; if no selected id remains it shows every linked machine. Preserve the saved filter.
- [ ] Older peers with unknown timestamps show no age until the first observed state change.
- [ ] Link drops and reconnects do not reset age. Compare runtime state independent of offline display grouping.

#### Task 3.3: Pane states (G2)
**Files:**
- Modify: `webview/components/remote-pane.tsx`, `webview/components/center-pane.tsx` (:318, :688)
- Test: `test/unit/remote-pane.test.tsx`

**Interfaces:** Produces `RemotePaneProps.ended: boolean` and `RemotePaneProps.onReconnect(): void`. Consumes `activeRemoteGone: RemoteSessionRow | null` and `onReconnectMachine(machineId: string): void` from T3.0.

**Steps:**
- [ ] 'a lost link keeps the last screen and offers Reconnect'. 'opening an offline agent shows its name, folder and Reconnect, not an error'.
- [ ] 'after the link returns, the same pane attaches again without a click'.
- [ ] 'ended keeps the last screen and says Session ended'. The header shows the link icon with the tooltip, not the badge.

#### Task 3.4: App wiring (lead, serial)
**Files:**
- Modify: `webview/app.tsx`, `webview/styles.css` (:2791-2830), `webview/machines-strings.ts`
- Test: `test/unit/agent-node.test.ts`

**Interfaces:** Consumes everything above.
- `useAgentRuntime` at :2322 gets local sessions plus `remoteRows.map(remoteNode)`; `viewedTerminalIds` adds the active remote pane's id when it has focus, so opening a finished remote agent clears its mark here only.
- `sessionNavigation` (:2460) and `sessionHistory` include remote ids; a `remote:` id goes to `selectRemote`, any other to `selectAgent`.
- `searchItems` (:5060) gains remote entries, with the machine as the subtitle and in the search text.
- `pruneSidebarUi` is given the remote ids too, but only once the first snapshot of each linked machine has arrived, so folds survive a restart.

**Steps:**
- [ ] Guard test: 'nothing remote is written to the session file' — serialize the app state with remote rows present; no `remote:` id and no remote session id appears.
- [ ] Remove `MACHINES_STR.badge`, `.machine-badge` and `.remote-session__presence` once `rg` finds no user; update the comment above them.
- [ ] Offline text meets 4.5:1 in all three themes.

#### Task 3.5: E2E and scenes (lead, serial)
**Files:**
- Create: `test/e2e/net-remote-agents.e2e.mjs`
- Modify: `test/e2e/net-machines-ui.e2e.mjs` (:101), `test/e2e/net-remote-files.e2e.mjs` (:174) from badge text to the accessible name; `test/e2e/visual/shoot.mjs`; `CHANGELOG.md`

**Steps:**
- [ ] 'three sessions nobody here opened appear within 2 s of Online', and one click shows a live terminal: type, and B echoes it.
- [ ] 'the tooltip shows on hover and on keyboard focus', and its box is on screen.
- [ ] 'group by machine and filter by machine from the menu', with the mouse and again with the keyboard.
- [ ] 'palette and next/previous session reach a remote agent by keyboard'.
- [ ] 'stopping B dims its rows and says Offline; starting it brings them back in place with the selection kept'.
- [ ] 'removing the last machine removes the menu options and shows every local agent', with a machine group saved.
- [ ] 'a linked machine at minor 11 still lists its agents', using a test server whose hello reports 11, and that server logs no refused frame.
- [ ] Scenes for surfaces 4 to 12.

### Slice 4: Alerts, tray and mute

**Check:** `npm run e2e:remote -- net-remote-alerts` passes.

**Parallel groups:** G1: T4.2 · G2: T4.3 · G3: T4.4 · Serial: T4.1 first, T4.5 last
**Claims (serial lane):** `src/contracts/server-protocol.ts`, `src/contracts/network-state.ts`, `src/protocol.ts`, `src/network/link-file.ts`, `server/network/link-store.ts`, `server/network/link-manager.ts`, `server/network/index.ts`, `server/network/c2.ts`, `electron/main.ts`, `electron/server-events.ts`, `webview/app.tsx`, `webview/machines-strings.ts`, `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`

#### Task 4.1: Contracts C3, stored mute and the host side (lead)
**Files:**
- Modify: `src/contracts/server-protocol.ts`, `src/contracts/network-state.ts`, `src/protocol.ts`, `src/network/link-file.ts` (own branch of `parseLink` :239), `server/network/link-store.ts` (the `update` patch's `Pick` gains `alertsMuted`), `server/network/link-manager.ts` (own view), `server/network/c2.ts`, `electron/server-events.ts`, `electron/main.ts` (:2471 and the message switch), `src/os-attention.ts`, `webview/app.tsx` (`activateRemote` → `selectRemote`), `webview/machines-strings.ts` (`muteAlerts` "Mute alerts", `muteFailed` "Couldn't change alerts. Try again.")
- Test: `test/unit/network-link-file.test.ts`, `test/unit/network-link-store.test.ts`, `test/unit/os-attention.test.ts`

**Interfaces:** `LinkManager.setAlertsMuted(machineId, muted)` returns `ok`, `not-found`, or `refused` and updates the live record with the stored value without sending a frame. Electron event-router fixtures include its remote notification callback. Produces C3, and `remoteAttentionBody(e: Pick<ServerEvents['remote.attention'], 'label' | 'machineName' | 'kind' | 'requestKind'>): string` in `src/os-attention.ts`. `alertsMuted` is in the `LinkStore.update` patch as `alertsMuted?: boolean`, stored only when true.

**Steps:**
- [ ] 'a links file without the key reads as not muted, and true survives a rewrite'. The file's version stays 3.
- [ ] `remoteAttentionBody`: "build finished on Awby", "build needs your approval on Awby". Agent text never appears in it.
- [ ] A click on the notification focuses the last focused window, or the first one, and sends `activateRemote`.

#### Task 4.2: Edges (G1)
**Files:**
- Create: `server/network/remote-attention.ts`
- Test: `test/unit/remote-attention.test.ts`

**Interfaces:**
```ts
export const REMOTE_ATTENTION_MERGE_MS = 2000;
export interface RemoteAttention {
  snapshot(machineId: string, snapshot: Pick<MonitorSnapshot, 'sessions' | 'requests'>): void;
  /** The link went down or came back: the next snapshot is a baseline again. */
  linkChanged(machineId: string): void;
  forget(machineId: string): void;
}
export function createRemoteAttention(deps: {
  machine(machineId: string): { name: string; muted: boolean } | null;   // null: not a machine I dialed
  emit(e: ServerEvents['remote.attention']): void;
  now(): number;
}): RemoteAttention;
```
**Steps:**
- [ ] 'the first snapshot raises nothing, though agents finished and one is blocked'; so does the first after `linkChanged`.
- [ ] 'more completions raise one run-end'; a counter that fell re-baselines silently.
- [ ] 'a session that turns blocked and its open request within 2 s raise one needs-you', in either order, matched by `requests[].sessionHandle === sessions[].handle`. The mirror's `requester` is a display string and is not used (`src/contracts/link-protocol.ts:401`). `requestKind` is the request's `type` when it is a known `RequestKind`.
- [ ] 'a request with no session handle raises nothing', because a click would have nowhere to go; the Needs-you queue still lists it.
- [ ] 'a second request later raises again'. 'a muted machine raises nothing, and unmuting doesn't replay'. 'a controller that dialed us raises nothing'.

#### Task 4.3: Tray (G2)
**Files:**
- Modify: `src/tray-counts.ts`, `server/tray-channel.ts`, `src/tray-view.ts` (show while the needs-you count is positive).
- Test: `test/unit/tray-counts.test.ts`, `test/unit/server-tray-channel.test.ts`, `test/unit/tray-view.test.ts`.

**Interfaces:**
```ts
export interface TrayNeeds {
  openRequests: readonly Pick<RequestView, 'session' | 'machine' | 'remote'>[];
  waitingAsks: number;
}
export interface RemoteTrayNeeds {
  muted: readonly string[];
  /** Agents that need you and have no open request in the same snapshot: the request counts for itself. */
  waitingAgents: number;
}
export function remoteTrayNeeds(state: NetworkState): RemoteTrayNeeds;   // online, dialed, unmuted machines only
export function trayCounts<T extends SessionStateFields & { id: string }>(sessions: readonly T[], health: RuntimeHealth['state'],
  stopping: TrayCounts['stopping'], needs: TrayNeeds, remote?: RemoteTrayNeeds): TrayCounts;
```
**Call sites:** `server/tray-channel.ts:109,168`. The seed in `server/main.ts:185` is unchanged: the network emits `network.changed` as it starts, and the channel taps that.

**Steps:**
- [ ] 'a remote agent that asked and is blocked counts once'. 'a remote request open at connect counts'.
- [ ] 'muted and offline machines add nothing' — a mirrored request with `remote.stale`, or from a muted machine, is left out.
- [ ] 'running counts only local sessions', as today. The tray appears for a remote request even with zero local agents.

#### Task 4.4: The switch (G3)
**Files:**
- Modify: `webview/components/link-page.tsx`, `webview/machines-store.ts`
- Test: `test/unit/machines-store.test.ts`

**Interfaces:** Produces `setAlertsMuted(machineId: string, muted: boolean): Promise<boolean>` in `webview/machines-store.ts`.

**Steps:**
- [ ] 'the switch shows the stored value and sends the opposite'; on failure it returns to the stored value with "Couldn't change alerts. Try again." in the section's existing `role="alert"` line.
- [ ] It is present for a machine this computer added, offline too, and absent for guests and controllers.

#### Task 4.5: Wiring, e2e, scene (lead, serial)
**Files:**
- Create: `test/e2e/net-remote-alerts.e2e.mjs`
- Modify: `server/network/index.ts` (the snapshot coalescer's `apply` :355, link changes, forget), `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`, `server/services.ts` (pass the named `NetworkDeps.emitAttention` broadcast callback), and network fixtures that construct `NetworkDeps`.
- Separate prerequisite: reset the remote directory's snapshot sequence guard on a new connection while retaining its rows. `server/network/index.ts` rejects coalesced snapshots from old connection generations.

**Steps:**
- [ ] The e2e replaces `Notification` in the main process with a recorder, so no OS notification is shown. A finish on B records one with "on {bName}" in its body.
- [ ] 'clicking it opens that session': invoke the recorded click; the remote pane is visible and focused.
- [ ] 'reconnecting raises none, and the tray count includes the request still open'.
- [ ] 'Mute alerts, with the mouse and with Space, stops both, and the row still shows Needs you'.
- [ ] Scene `links-machine-mute`.

### Slice 5: Adding each other

**Check:** `npm run e2e:remote -- net-mutual-add net-ssh-link net-routed net-policy net-requests net-library` passes.

**Parallel groups:** G1: T5.2 · Serial: T5.1 first; then T5.3, T5.4, T5.5, T5.6. The role change and its wiring only type-check together, so they are not split across lanes.
**Claims (serial lane):** `src/contracts/link-protocol.ts`, `src/network/link-file.ts`, `server/network/link-manager.ts`, `server/network/index.ts`, `server/network/c2.ts`, `webview/machines-strings.ts`, `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`

#### Task 5.1: Contracts C4 and the proofs (lead)
**Files:**
- Modify: `src/contracts/link-protocol.ts`, `src/network/link-file.ts`, `server/network/link-store.ts` (the `update` patch's `Pick` gains `controller` and `machine`; an explicit `ssh: null` clears the endpoint)
- Test: `test/unit/network-link-manager.test.ts`, `test/unit/network-link-file.test.ts`, `test/unit/network-link-store.test.ts`

**Interfaces:** Produces `MUTUAL_LINK_MIN_MINOR`, `OwnLinkRecord.controller`, `isController(r: LinkRecord): boolean`.

**Steps:**
- [ ] **Proof for "a machine can't add back one that already added it" (ASSUMED, DN-2):** run `npx vitest run test/unit/network-link-manager.test.ts -t "addSshPeer refuses a controller record"`. It passed while this plan was written, so the claim holds. Rewrite it as 'adding back a machine that added me gives one record with both directions up' — FAIL today with `identity-conflict`.
- [ ] **Proof for "adding at the same moment is unchecked":** 'both adding at once end with one record each and both directions up', using `sshPair`'s two dials. Expect FAIL. **If it passes**, duplicate resolution already allows two connections: stop, and cut Task 5.3 to the lanes.
- [ ] 'a version-3 record with no endpoint and no key is a controller; a dialed one is not'. 'an older build's rewrite that drops the key loses nothing but the key', and the peer's next connection sets it again.

#### Task 5.2: Lanes (G1)
**Files:**
- Create: `src/network/link-channel.ts`
- Test: `test/unit/link-channel.test.ts`

**Interfaces:** Produces `LinkChannel`, `FrameLane`, `frameLane`, `sendChannel`, `admits` exactly as in C4.

**Steps:**
- [ ] 'every control frame is admitted only from a connection the peer opened', iterating the table. 'a served frame only from one I opened'.
- [ ] 'sendChannel gives null when the lane's own connection is down, even if the other is up'.

#### Task 5.3: Two connections per peer (lead, serial)
**Files:**
- Modify: `server/network/link-manager.ts` (`Peer` :163, `claimRefusal` :560, `pinSshPeer` :575, `attach` :622, capability re-send :703, `acceptStream` :750, `send`, `views`, `forget` :1157, `isSshController` :1153)
- Test: `test/unit/network-link-manager.test.ts`, `test/unit/network-service.test.ts`

**Interfaces:** Consumes C4. Produces `channelState(machineId: string, channel: LinkChannel): LinkState | null`. `send(machineId, frame)` keeps its signature and picks the connection.

`Peer` holds one `{conn, dialer, sm, peerHello, attempt}` per channel. A record with one direction uses one of them and behaves as today. `view().state` is the dialed connection's state when the record has an endpoint, otherwise the accepted one's. A newer connection in the same direction replaces the older, as today; `keepConnection` still applies to TLS peers.

**Steps:**
- [ ] The two failing tests from 5.1 pass.
- [ ] 'a control frame on a connection I dialed is dropped and audited' when both directions exist: `link.refused` with `reason: 'direction'`, at most one a minute per peer.
- [ ] 'the hello I send when dialing never grants drive, though the record does'. 'losing one direction leaves the other up'.
- [ ] 'a back-link with a peer below minor 13 is refused before our proof is sent, as incompatible', and the existing link stays up.
- [ ] 'revoke closes both'. 'when the lane for `either` frames moves, connectionReplaced and reconnected fire', so messages re-flush and views resync.
- [ ] 'a guest or TLS record is unchanged'.
- [ ] The native-review integration fixture replaces a dialed stream with another dialed stream. The review assertions stay, and an accepted stream sending the same policy frames is refused and audited.

#### Task 5.4: Roles by direction (serial)
**Files:**
- Modify: `server/network/calls.ts` (:48, :55), `server/network/requests.ts` (:108), `server/network/policy.ts` (:98), `server/network/fs-serve.ts` (:203, :304), `server/network/git-serve.ts` (:240), `server/network/library-link.ts`
- Test: `test/unit/network-requests.test.ts`, `test/unit/network-drive.test.ts`

**Interfaces:**
- Consumes `isController`. `isInboundSsh(record)` becomes `record !== null && isController(record)`, keeping its type guard; `requests.ts:108` and `policy.ts:98` use it instead of their own copies. `isDialedSsh` is unchanged.
- Each serving module's deps gain `servedState(machineId: string): LinkState | null`, read where it now reads `linkState` to decide whether to serve.

**Call sites to wire in 5.5:** `server/network/index.ts:537, 600, 608, 625, 655, 700, 716, 733`, `server/network/c2.ts:277`, `server/network/machines.ts:97, 397` (both already mean "has an endpoint", so no change), `src/network/link-policy.ts:40` (same).

**Steps:**
- [ ] 'a machine that is both serves calls, files, git, answers and rules to its controller, and still sends its own'.
- [ ] 'when only my dialed connection is up, nothing is served'.

#### Task 5.5: Wiring and removal (lead, serial)
**Files:**
- Modify: `server/network/link-manager.ts`, `server/network/index.ts`, `server/network/c2.ts`, `server/network/machines.ts` (`remove` :380, `machineErrorOf` :143), `webview/machines-strings.ts`
- Test: `test/unit/network-machines.test.ts`, `test/unit/network-service.test.ts`, `test/unit/add-machine-dialog.test.tsx`

**Interfaces:** `LinkManager.forgetDialed(machineId)` clears the endpoint and machine metadata and closes only the dialed stream. Full forget and revoke still close the relationship. `drive`'s `dialedSsh` becomes `isDialedSsh(r) && !isInboundSsh(r)`, since the manager has already checked the direction. `servedState` is `manager.channelState(id, 'accepted')` for a controller.

**Steps:**
- [ ] 'removing a machine that also controls me keeps it as a controller' — `ssh` and `machine` become null, its accepted connection stays up, its rows go, and it can still drive this computer. Restart does not dial it.
- [ ] 'removing one that doesn't deletes the record', as today.
- Disconnecting a mutual machine stops both connections.
- [ ] The add dialog's error for an old peer is "Update Conduit on {machine} to link both ways."
- [ ] `link.setCapability` for drive stays refused for any controller.

#### Task 5.6: E2E and scene (lead, serial)
**Files:**
- Create: `test/e2e/net-mutual-add.e2e.mjs`
- Modify: `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`

**Steps:**
- [ ] 'A adds B, then B adds A from its own dialog with the mouse and keyboard': each lists the other's agents, each opens one and types, and each echoes.
- [ ] 'both add at once'. 'removing B on A leaves B controlling A'.
- [ ] 'a file request sent the wrong way is refused and is in Activity', from a scripted peer.
- [ ] 'restarting either server brings both directions back within the retry window'.
- [ ] Scene `links-add-mutual-old`.

## Later milestones — outline only

**M2, synced spaces.** A `space.sync` frame, lane `either`, with identity, name, counter stamp and tombstone; a `sharedId` and stamp on the local space record; first-link matching by normalized name; relay between own machines; `MonitorSession.space` filled in. Rename, move, relaunch, start and close-when-stopped as `control` frames with `served` answers, including `needs_confirmation`. Space counts, icons and drag targets for remote agents.
**M3, settings and permissions.** The machine picker; allowlisted settings, launchers, limit rules, library and MCP setup as `control` requests that carry a base revision; answering any open request, which starts with a failing test for the refusal at `src/conduit-mcp/request-service.ts:726-729`; another for "no link message carries settings"; always-on messaging and monitoring for own machines.
**Fixed in M1 for them:** the shape of `space`, the lane table, per-direction state, `AgentNode.remote`, and the minor-version stripping pattern.

## Verification
- **Per task:** the named failing test, then the same test passing. `npx vitest run <file>; echo "exit=$?"`.
- **Per lane, before handing over:** `flock /tmp/claude-1000/conduit-gate.lock npm run verify:quick; echo "exit=$?"`.
- **Per slice, on the merged tree (lead):** `flock /tmp/claude-1000/conduit-gate.lock npm run verify; echo "exit=$?"`, then the slice's **Check**.
- **Before Slice 1 ships, and again before M1 does:** a clean `npm run e2e:remote -- --full` with no retry-passes on the merge SHA; the visual ledger with every scene in three themes; the owner's sign-off. `evidence/terminal-sizing/repro.mjs` was read for this plan but not rerun; its cases are Task 1.7's first test and `net-shared-size`.
- **On real machines:** the spec's "Agents appear" and "Same session, two widths" flows between the owner's Mac and Awby, with windows hidden on Awby. This is the only check of macOS and of a real SSH path.
- **Spec §7 in M1:** Online within 2 s (3.5); names only in tooltips, names and headings (3.1); nothing shown with no machine (2.3, 3.5); size within 500 ms (1.8); mirror resize (1.8); offline (3.5); refusals by direction (5.3, 5.6); no size change from focus, mouse or agents (1.7, 1.8); one alert and no baseline alerts (4.2, 4.5); 70% then scroll (1.4, 1.8); older machines (1.3, 2.2, 3.5). The rest belongs to M2 or M3.

## Deviation rule
If a task's assumption turns out wrong — the piece it builds on is misaligned, a locked signature doesn't fit reality — that task **stops**, and fixing the misaligned piece becomes the work. Never a shim, second copy, special case, widened type, fallback, or an override patched in place of its source. The report leads with the fix that keeps the locked decision. A contract changes only by a lead commit that every open lane then rebases on. No gate is weakened, skipped or narrowed to get green.

## Decisions Needed
- [high] A Mac can't be the machine that is added: only Linux and Windows x64 are supported. "Awby adds the Mac back" therefore stays refused after Slice 5. Default taken: M1 ships both-way adding for Linux and Windows, and macOS support is its own piece of work.
- [normal] Whether Slice 1 is released on its own or with the rest of M1. Default taken: it is ready to release alone, and the owner decides.
- [normal] Rows that don't fit a mirror at 70% are clipped at the top. Default taken as above; the spec says nothing about height.
- [normal] A mirror whose owner has left says "Sized for another window". Default taken: the size stays until someone types or presses **Use this size**, per spec §2.3(7).
