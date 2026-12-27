# One Conduit network: implementation plan

**Specs:** [Network core](../specs/archive/2026-12-22-network-core.md) ·
[People and access](../specs/archive/2026-12-22-network-people-and-access.md) ·
[Library](../specs/archive/2026-12-22-network-library.md) · [ADR 0008](../adr/0008-one-conduit-network.md)
**Tier:** FULL

**Measured at** `network/build` b64e7614 (merge base with `main`: bbd1987d, `main` has nothing the branch lacks).
Every statement about code is a source read at that commit. No build, test or cloud command was run for this
plan. Line numbers are from that commit. Slice 0b moves the renderer, so `apps/desktop/renderer/X` below is
`packages/client/X` afterwards.

## Goal

Replace SSH links, user links and the hand-enrolled network with one signed-in network, in which the same client
runs in a browser and in Desktop and any agent can work with any other its person can reach.

## Architecture

The renderer already talks to its host through one bridge (`apps/desktop/renderer/bridge.ts:83-166`). That bridge
becomes the seam: the same client runs over Electron locally and over the relay remotely. File, Git, search,
language and preview work moves from Desktop's main process into an Engine **workbench** that answers the same
messages for both. The Cloud keeps the branch's relay, mailbox and Library history, and loses its owner-signed
device list: it issues short-lived device certificates and access snapshots, and each engine enforces them.

## Data flow

```
 Browser page ── packages/client ── BrowserHost ─┐                       Conduit Cloud
                                                 ├─ wss, sealed frames ─ relay ─ identity, grants,
 Desktop window ─ packages/client ─ preload ─ Electron main                     directory, mailbox,
                     │ local ids        │  └─ DesktopNetworkClient ─┘            Library
                     │                  │                                          │
                     └─── local pipe ───┴─> Engine on this computer <─ sealed frames ┤
                                              ├ access check                         │
                                              ├ workbench (files, git, search,       └─> Engine on another
                                              │   language, previews, folders)            machine, same parts
                                              ├ sessions, tasks, Library copy
                                              └ hc (terminals; Desktop reads hc directly for local, ADR 0007)
```

1. The client sends a `WebviewToHost` message. The router (T1) reads the machine from its ids. No machine prefix
   means local.
2. Local goes to Electron main, which keeps shell work and passes the rest to its engine over the local pipe
   (`packages/workspace/contracts/server-protocol.ts`). Remote is sealed
   to the target engine and sent through the relay.
3. The target engine opens the frame, builds a `Principal`, asks `AccessCheck`, runs the work in that client's
   workbench session, and seals the reply.
4. An agent's request takes the same path from its own engine, with `via: 'agent'`.
5. State: the Cloud holds identity, grants, directory, Library and sealed mail. Engines hold sessions, tasks and
   their Library copy. Clients hold keys, view state and nothing else.

## Settled decisions: do not re-litigate

- Owner decisions N-D1..N-D13, P-D1..P-D7 and L-D1..L-D6 in the specs, and ADR 0008 decisions 1 to 13.
- The layout in Network core §2.4 and `docs/UX.md` §5. Two visual levels: one background, one panel surface.
- One release. Nothing below is a stage, an MVP or a cut. The slice order is build order only.
- SSH links and user links are deleted, not deprecated.
- The client talks to its host only through the bridge. There is one renderer, in `packages/client`.
- The relay keeps the branch's reviewed envelope: a signed payload inside an encrypted one, per message
  (`packages/protocol/wire.ts:409`), with its replay guard (`:424`). A session-key stream was rejected; revisit it
  only if slice B2's throughput check fails.
- The Desktop client has its own device key in Electron main. It never borrows the engine's identity.
- Terminal ownership from ADR 0007 stays: the server owns attach and writes, Desktop reads local output from `hc`.
- The folder browser in Network core §2.9 serves every machine. Desktop keeps the system dialog for this computer.

## Spec staleness

| Claim | Measured | How the plan proceeds |
|---|---|---|
| Library limits: 1 MB per file, 16 MB per change | `packages/protocol/revision.ts:15-16` caps a file at 256 KiB and a whole revision at 8 MiB; `apps/cloud/library-git.ts:58-59,85,294` repeat it | D1 raises both and stops treating one revision as one buffer |
| `submit_library_proposal` and `submit_worker_report` "exist" | They do, with other arguments: `id, parent, changes` and `id, text` (`apps/engine/conduit-mcp/tool-schemas.ts:600-626`) | The new schemas replace them in slice 0. No alias |
| `record_friction` reads as new in the Library spec's table | It exists with `id, text` (`tool-schemas.ts:609-615`) | Replaced the same way |
| "It applies settings to Claude Code and Codex", source assumed | Confirmed by source: `apps/engine/library/materializer.ts:385` | Reused in D3 |
| "Desktop's own file, Git … work runs in Desktop", assumed | Confirmed. Only `apps/desktop/main/files/folder-picker.ts` and `apps/desktop/main/terminal/terminal-paste.ts` in those folders import Electron | The rest can move without a rewrite |
| Remote file denial list, assumed | Confirmed: `.npmrc`, `*.pem` and `.aws` are not in `packages/workspace/network/fs-deny.ts` | B1 adds them |
| Boards are saved as `design/reference/network/<scene>.png` (Network core §6) | The 63 images were committed there in e6839e32. On this branch the root is `docs/design/reference/`, and `test/repository/visual-reference-scenes.test.ts:49-57` checks only that folder | Task 0.8 moves the 59 `NT` images to `docs/design/reference/network/`. The four `NZ` images explain zones and aren't screens, so they go to `docs/design/network/` |
| Relay limits suit a hosted service (implied) | 64 sockets, 128 connections, 16 requests at once (`apps/cloud/main.ts:40-62`, `apps/cloud/relay.ts:109`), one network per process (`main.ts:50`) | A3 |
| The relay decides who may message whom (implied by "stops routing at once") | It checks only that a device is admitted. Any admitted device can publish to any other | A3 adds a per-recipient check |

## Starting point

Line counts exclude tests.

| Area | Exists and is reused | Changes | Deleted |
|---|---|---|---|
| **Sign-in, devices** | Challenge admission (`apps/cloud/auth.ts:73`), strict JSON (`packages/protocol/trust.ts:150`) | Roster check becomes certificate check | Temporary sign-ins (`auth.ts`, `wire.ts:291-407`), roster and checkpoint (`trust.ts`), passphrase envelopes (`packages/protocol/key-envelope.ts`), `tools/owner/`, `tools/deployment/network-enroll-engine.mjs` |
| **Relay** | Aedes over WebSocket, recheck every second, heartbeat (`apps/cloud/relay.ts:17-133`), isomorphic peer (`packages/protocol/peer.ts:128`), seal, open, replay guard | Many networks, channels, routing check, higher limits | Topic prefix per network |
| **Mail and reports** | `apps/cloud/mailbox.ts:175`, `apps/engine/network/cloud/cloud-outbox.ts:153`, `packages/protocol/report.ts` | Messages as well as reports; 64 MB per recipient; 30 days | none |
| **Remote sessions** | `apps/engine/network/cloud/cloud-terminal.ts:155`, `cloud-launch.ts:97` (at most once), `cloud-native-launch.ts:63`, `cloud-orchestration.ts:103` | Principal on every call; control requests | `config.access` lists (`cloud-engine.ts`) |
| **Agent tools** | Routing and single-answer calls (`apps/engine/conduit-mcp/remote-routing.ts:120`, `apps/engine/network/calls.ts`), `apps/engine/mcp/cloud-tools.ts:115` | One path over the relay; tasks and chains | `connect_machine`, `disconnect_machine` (`tool-schemas.ts:484-511`), separate `network` argument of `open_session` (`:639-656`) |
| **Links** | Meaning of space sync, attention, requests, monitor (`apps/engine/network/{space-sync,remote-attention,requests,monitor-publisher}.ts`); install steps in `bootstrap.ts` and `remote-scripts.ts` | Carried over channels | `apps/engine/network/{ssh,links,pairing,guest,transport}/` (6,266 lines), `link-file.ts`, `machines.ts`, `library-link.ts`, `needs-person.ts`, `c2.ts`, `bootstrap.ts`, `remote-scripts.ts`, `packages/workspace/contracts/{link-protocol,ssh-link,network-state,remote-principal}.ts` |
| **Files, Git, search, language, previews** | `apps/desktop/main/{files,source-control,workbench,lsp,documents}` (9,687 lines), confinement in `apps/desktop/main/preview-protocol.ts` and `packages/workspace/files/path-guard.ts` | Moves to `apps/engine/workbench/`, one session per client | `apps/desktop/main/{remote-files,remote-panes,machine-replies}.ts`, `apps/engine/network/remote-operations/{fs,git}-*.ts` |
| **Folder browsing** | `isDenied`, `openFolder` rules | New service and component, see below | `apps/engine/network/remote-operations/folder-list.ts` (B4), `apps/desktop/renderer/remote/remote-folder-picker.tsx`, the `folders` operation (`link-protocol.ts:296,301,1213,1240`) |
| **Client** | All of `apps/desktop/renderer` except the two folders at right | Shell, routing, Dashboard | `renderer/machines/` (2,907 lines) and `renderer/remote/` (3,175); 21 other production files import them |
| **Web app** | Nothing but its deployment shape | `apps/web` becomes an entry page | All 6,308 lines, its five test suites and the `docs/design/reference/conduit-network/` images |
| **Library** | Git history and writer (`apps/cloud/library-git.ts`, `library-service.ts:136`), engine mirror, materializer, read tools (`apps/engine/library/service.ts:122`) | Numbered versions, collections, readers, spaces, passkey approval | Approval signing key, Settings › Library page (`apps/desktop/renderer/library/library-settings.tsx`) |
| **Shell** | Panes, tabs, session bar, menus | Zones per the layout | `apps/desktop/renderer/shell/status-bar.tsx` items for waiting, away, update and commands |
| **Machine install** | Runtime pins for win32-x64, darwin-arm64, linux-x64 (`packages/runtime/runtime-pins.json`) | Installer and CLI | none |

### The folder browser fault

Reproduced on 2026-12-22; see task 0.1.

- `apps/desktop/renderer/app.tsx:2615-2621` turns every refusal into `null`, and
  `remote-folder-picker.tsx` then shows one sentence and an empty list: no parent, no retry.
- `folder-list.ts:87` awaits each child in turn. One child on a dead network mount can hold the whole listing until
  the 15 second limit (`link-protocol.ts:77`).
- `folder-list.ts:21` knows six error codes. Any other code on one child, such as `EIO` or `ESTALE`, is rethrown and
  fails the whole folder.
- A reply is sent only on an accepted inbound SSH link (`apps/engine/network/index.ts:927-933`). A request that
  arrives any other way gets no answer and times out.

## Global constraints

- **Gate:** `npm run verify` on the merged tree. Lanes run only the narrow command in the lane map.
- Node `^22.22.2 || ^24.15.0 || >=26`; TypeScript 7.0.2, React 19.2.8, Zod 4.6.7. New dependencies, added only by the
  lead, exact pins: `openid-client` 6.9.1, `@simplewebauthn/server` 14.2.1, `nodemailer` 11.1.0 in `apps/cloud`;
  `@simplewebauthn/browser` 14.2.0 in `packages/client`. `openid-client` needs jose `^6.2.18`; the pinned 6.3.1 fits.
- Kebab-case file names, exported factories named `createX`, colocated `*.test.ts(x)`, scenarios in
  `test/e2e/scenarios/<feature>/<name>.e2e.mjs`. `npm run check:boundaries` enforces placement and imports.
- Comments say why, never what. A rationale that lives in a spec or ADR is a one-line pointer.
- No band-aids: no `!important`, specificity tricks, magic offsets, swallowed errors, `as any` or `@ts-ignore`.
- CI runs on Ubuntu: never depend on win32 path behavior in a unit test.
- Git only through `runGitBin`. Directories watched only through `watchDir`.
- E2E: launch only with `launchElectron`, exit only with `finishScenario`. No fixed sleeps. Flakes are bugs.
- Every menu, panel or dialog gets a scenario with a real mouse and keyboard that asserts visibility and position.
- Any app or browser started on this machine is hidden: `--ozone-platform=headless`, never a visible window.
- Icons over words where the icon is clear, each with a tooltip and an accessible name.
- Paths, names, prompts, output and file content are never logged and never stored by the Cloud.
- New screens keep their CSS in a file beside the component. `styles.css` belongs to lane S.
- Commit identity is not configured: use `git -c user.name=… -c user.email=…` with the values in `git log main`.

## Out of scope

The non-goals of the three specs. The shader, canvas, boards and interactive plans stay as they are. No change to `hc`.

## Contracts

**The committed files are the contract.** `packages/protocol/network/*.ts` and `apps/cloud/module.ts` win over the listings below, which explain them. Routes
are the tables `cloudRoutes` and `libraryRoutes`; both sides validate with them. `apps/engine/conduit-mcp/tool-schemas.ts` moves to lane B, which matches it to
`agentToolArgs` in the change that implements each tool, so no commit offers a tool that does not work.

Numbered K1 to K10; letters A to G, S and T are lanes. The lead writes these in slice 0. They are read-only to lanes. A lane that needs a change stops and sends
`CONTRACT CHANGE REQUESTED: <file> <symbol> <why>`; the lead changes it on the integration branch and gives every lane
the new `contract_sha`. All network types live in `packages/protocol/network/`, each with a strict Zod schema of the
same name plus `Schema`. The type is inferred from the schema.

### K1. Identity and tokens: `packages/protocol/network/identity.ts`

```ts
export type PersonId = Id; export type NetworkId = Id; export type DeviceId = Id;
export type DeviceKind = 'engine' | 'client';
export type Jwk = JsonWebKey;
/** Signed by the Cloud, 24 h, renewed after 12 h. typ: conduit-device+jws */
export type DeviceCertificate = { iss: string; sub: DeviceId; person: PersonId; kind: DeviceKind;
  sign: Jwk; encrypt: Jwk; iat: number; exp: number; serial: Id };
/** Returned for a signed challenge; opens the relay and the HTTP API for 5 minutes. */
export type Admission = { token: string; device: DeviceId; person: PersonId; expiresAt: number };
export type CloudKeys = { keys: (Jwk & { kid: string })[] };            // GET /v2/keys
export type JoinCode = { code: string; verifyUrl: string; expiresAt: number; pollMs: number };
export type JoinState = { state: 'waiting' } | { state: 'connected'; certificate: Jws; engine: DeviceId }
  | { state: 'expired' | 'refused' } | { state: 'owned'; owner: string };
export interface DeviceKeys { id: DeviceId; signKey: CryptoKey; decryptKey: CryptoKey }
export interface DeviceKeyStore { load(): Promise<DeviceKeys | null>; create(kind: DeviceKind): Promise<DeviceKeys>;
  clear(): Promise<void> }
export function verifyDeviceCertificate(input: Jws, keys: CloudKeys, now: number): Promise<Result<DeviceCertificate>>;
```

**Origins.** The client, API and relay share one origin, so the cookie is host-only (`__Host-`). Previews use a wildcard under a
second host, one label for each root, and never receive a cookie. Engines and Desktop use the admission token and send no cookie.
Three rules in today's code refuse cookies and change for this: `apps/cloud/main.ts:188` and `relay.ts:107` (A1), `peer.ts:59` (0a.3).
A certificate is renewed at `devices/:id/certificate` with a signed challenge.

Browser sign-in is an HttpOnly, Secure, SameSite=Lax cookie that lasts 30 days from last use. State-changing requests
also need the exact `Origin`. Private keys are non-extractable `CryptoKey`s in IndexedDB in a browser, sealed with
Electron `safeStorage` in Desktop, and a mode-0600 file (user-only ACL on Windows) for an engine.

### K2. Access: `packages/protocol/network/access.ts`

```ts
export type Level = 'view' | 'control' | 'control-start';
export type Permission = 'people.see-all' | 'machines.bring' | 'library.propose' | 'library.approve'
  | 'people.manage' | 'roles.manage' | 'library.collections' | 'activity.see' | 'network.manage';
export type Role = { id: Id; name: string; builtIn: boolean; permissions: Permission[]; maxLevel: Level };
export type Resource = { kind: 'session'; machine: DeviceId; session: Id } | { kind: 'space'; id: Id }
  | { kind: 'machine'; id: DeviceId };
export type Grant = { id: Id; network: NetworkId; to: PersonId; on: Resource; level: Level; agentsToo: boolean;
  by: PersonId; at: number };
/** person always equals the verified certificate's person. A request that claims another is refused as no_access. */
export type Principal = { person: PersonId; device: DeviceId; via: 'client' }
  | { person: PersonId; device: DeviceId; via: 'agent'; session: Id };
export type RemoteAction = 'list' | 'view' | 'files.read' | 'files.write' | 'git.write' | 'type' | 'answer' | 'stop'
  | 'session.edit' | 'session.start' | 'folders.browse' | 'machine.settings' | 'message' | 'localhost';
/** Signed by the Cloud for one engine. The engine refuses remote work after validUntil. */
export type AccessSnapshot = { engine: DeviceId; owner: PersonId; revision: number; grants: Grant[];
  spaces: { id: Id; people: PersonId[]; sessions: Id[] }[]; ownDevices: DeviceId[]; revokedDevices: DeviceId[];
  issuedAt: number; validUntil: number /* + 60 s */ };
export type AccessDecision = { ok: true; files: 'owner' | 'filtered' }
  | { ok: false; error: 'no_access' | 'stale' | 'remote_off' };
export interface AccessCheck {
  decide(who: Principal, action: RemoteAction, on: Resource, now: number): AccessDecision;
  apply(snapshot: Jws): Promise<Result<void>>;            // refuses a lower revision
  /** Any change of access. Every open stream asks decide() again and closes or narrows. */
  onChanged(listener: () => void): () => void;
}
```

Rules the implementation must hold: the owner's own client gets `files: 'owner'`; everyone else and every agent gets
`'filtered'`. `folders.browse` and `session.start` need the machine's owner or a machine grant of `control-start`; View
or Control of one session never gives them. The strongest grant wins. A session
belongs to its machine's owner and acts for that owner, whoever started it or types in it.
Two agents joined by an active task may message and report to each other without another grant.
Control of a session changes nothing about its agent's principal (ADR 0008 decision 10).

### K3. Directory, presence and cloud API: `packages/protocol/network/{directory,cloud-api}.ts`

```ts
export type NetworkErrorCode = 'signed_out' | 'no_access' | 'machine_offline' | 'remote_off'
  | 'machine_needs_update' | 'cloud_unreachable' | 'session_ended' | 'controlled_by_other' | 'would_loop'
  | 'chain_too_long' | 'task_required' | 'mailbox_full' | 'timeout' | 'invalid' | 'conflict' | 'not_found' | 'limit';
export type MachineEntry = { id: DeviceId; owner: PersonId; name: string; system: 'linux' | 'darwin' | 'win32';
  form: 'full' | 'lite'; version: string; online: boolean; lastSeen: number; remoteAccess: boolean;
  access: Level | 'owner' | 'locked'; agents: { cli: string; state: 'ready' | 'not_signed_in' | 'not_installed' }[] };
export type SessionEntry = { machine: DeviceId; session: Id; title: string; space: Id | null; harness: string;
  state: 'starting' | 'working' | 'needs_you' | 'idle' | 'ended' | 'checking'; openedBy: Id | null;
  controller: PersonId | null; access: Level | 'owner'; lastActivity: number };
export type Connection = { kind: 'leads' | 'messages'; from: Id; to: Id; taskId?: Id;
  state: 'active' | 'done' | 'cancelled'; lastActivity: number };
export type SpaceEntry = { id: Id; name: string; owner: PersonId; shared: boolean; people: PersonId[] };
export type PersonEntry = { id: PersonId; name: string; email?: string; picture?: string; role: Id; lastSeen: number };
export type Directory = { revision: number; networks: { id: NetworkId; name: string; mine: boolean }[];
  machines: MachineEntry[]; sessions: SessionEntry[]; connections: Connection[]; spaces: SpaceEntry[];
  people: PersonEntry[] };
/** Sent on each device's notice topic. A gap in revision makes the client fetch the directory again. */
export type NetworkEvent = { t: 'directory'; from: number; to: number; patch: Partial<Directory>; removed: Id[] }
  | { t: 'presence'; machine: DeviceId; online: boolean; at: number }
  | { t: 'access'; revision: number } | { t: 'mail' } | { t: 'library'; version: number }
  | { t: 'needs-you'; count: number } | { t: 'device-signed-in'; device: DeviceId } | { t: 'signed-out' };
export type Preferences = { lastView: 'dashboard' | 'editor'; showHiddenFolders: boolean;
  spaces: Record<Id, { sort: 'recent' | 'needs-you' | 'name'; group: 'lead' | 'machine' | 'person' | 'state' | 'none' }> };
```

`CloudApi` maps each route to `{ params, result }`; client, engine and Cloud share it, and `apiRequest`
(`packages/protocol/peer.ts:38`) takes its key as a type argument. Routes, all under `/v2`:
`keys`, `auth/{github,google}/{start,callback}`, `auth/passkey/{options,verify}`, `auth/sign-out`, `join`, `join/:code`,
`join/:code/{connect,refuse}`, `desktop/{start,finish}`, `devices`, `devices/:id`, `challenges`, `admissions`,
`directory`, `preferences`, `networks`, `networks/:id/{people,roles,invites,activity,hand-over}`, `invites/:token`,
`peers/:id`, `devices/:id/certificate`, `grants`, `spaces`, `spaces/adopt`, `engine-activity`, `access-requests`, `heartbeat`, `mail`, `library/*`, `account`, `health`.

`GET peers/:id` returns `{ certificate: Jws, epoch: Id | null, revoked: boolean }`, and only for a device the caller has a path to. The sender uses that
certificate's encryption key. Mail may be sealed to the last certificate that isn't revoked even after it expires; live frames may not.

**Ids.** The wire carries the raw local session id, always beside its machine; the UUID derived in `cloud-engine.ts:36` goes. An engine registers its
owner's spaces with `spaces/adopt { local, name }`, which returns the Cloud id: the owner's space with the same name if there is one, otherwise a new
one. The engine stores the pair; the wire and client use the Cloud id. Signed out, the local id is used.

**Caller** is `{ kind: 'browser' | 'desktop'; person; device } | { kind: 'engine'; owner; device }`. An engine token is refused on `grants`, `invites`,
`roles`, `devices`, `networks`, `access-requests` answers, `account` and Library approval. `engine-activity` accepts the typed entries `control`,
`session-started` and `session-kept-or-stopped`, about that engine's own sessions only.

### K4. Relay framing: `packages/protocol/network/channel.ts`

```ts
export type ChannelKind = 'rpc' | 'events' | 'terminal' | 'preview' | 'localhost';
export type ChannelFrame =
  | { t: 'open'; ch: number; kind: ChannelKind; name: string; protocol: 1 }
  | { t: 'data'; ch: number; seq: number; more: boolean; body: string }
  | { t: 'ack'; ch: number; seq: number }
  | { t: 'close'; ch: number; error: NetworkErrorCode | null };
export const CHANNEL_CHUNK_BYTES = 256 * 1024;      // of the serialized frame, measured after escaping
export const CHANNEL_WINDOW = 8;                    // unacknowledged data frames for each channel
export const PEER_RECEIVE_BYTES = 16 * 1024 * 1024; // over it, the peer stops acknowledging; it never drops the link
export const CLOCK_SKEW_MS = 120_000;               // allowed either way between two devices
export interface Channel { send(body: string): Promise<void>; onMessage(cb: (body: string) => void): () => void;
  onClose(cb: (error: NetworkErrorCode | null) => void): () => void; close(error?: NetworkErrorCode): void }
export interface NetworkPeer { readonly device: DeviceId; open(to: DeviceId, kind: ChannelKind, name: string): Channel;
  accept(cb: (from: DeviceCertificate, kind: ChannelKind, name: string, ch: Channel) => void): () => void;
  onEvent(cb: (event: NetworkEvent) => void): () => void;
  state(): 'connecting' | 'online' | 'offline'; onState(cb: () => void): () => void; close(): Promise<void> }
export function connectNetworkPeer(o: { origin: string; keys: DeviceKeys; certificate: () => Promise<Jws>;
  cloudKeys: () => Promise<CloudKeys>; signal?: AbortSignal }): Promise<NetworkPeer>;
```

Topics become `v2/to/<device>` and `v2/notices/<device>`. A sender includes its certificate in the first frame of each
epoch; the receiver verifies it against the Cloud's keys. An engine also checks its snapshot's revoked list; a client asks `peers/:id` once for each epoch. Unacknowledged input is
dropped on reconnect, never replayed. The relay delivers a frame only if `canRoute(from, to)` holds in the Cloud.

**Lifetime.** The peer epoch is fetched once for each connection and again after a `stale` refusal, never for each frame. Admission is renewed on the live
socket before it ends, so a connection has no fixed life. Frame age is judged with `CLOCK_SKEW_MS`; the replay guard keeps its window that much
longer. Snapshot age is measured on the engine's monotonic clock from receipt, not from the Cloud's timestamp.

**What a channel carries: `packages/protocol/network/channel-messages.ts`**, one strict schema for each row. `name` is at most 128 bytes.

| Kind | `name` | Opener sends | Other side sends |
|---|---|---|---|
| `rpc` | `workbench` or `agent` | `{ id, call, args }`; `workbench` also `{ post: WebviewToHost }`; `agent` carries `AgentCall` | `{ id, ok, value }` or `{ id, ok: false, error }`; `workbench` also `{ message: HostToWebview }` |
| `events` | a stream id returned by an rpc call | `{ cancel: true }` | `{ item }`, then close |
| `terminal` | raw session id | `attach { cols, rows }`, `input { data }`, `resize`, `ask`, `allow { person }`, `keep`, `take`, `release` | `snapshot`, `output { data }`, `size`, `control { person }`, `asked { person, until }`, `ended` |
| `preview` | token from `previewOrigin` | `{ id, path, range? }` | `{ id, status, headers, more, body }` |
| `localhost` | `<session>/<port>` | `http { id, method, path, headers, body }`, `ws-open`, `ws-data`, `ws-close` | the same shapes back |

B2 owns the engine end: it accepts every channel, builds the `Principal` from the certificate, asks `AccessCheck`, then hands `workbench` to
`WorkbenchHost`, `agent` to tasks, and `preview` to the workbench. T1 owns the client end.

### K5. Remote client session: `packages/workspace/contracts/client-host.ts`

```ts

/** Total: a new message type fails to compile until it is placed. */
export type HostRule = { owner: 'shell' | 'cloud' } | { owner: 'engine'; action: RemoteAction;
  resource: 'session-field' | 'path' | 'root' | 'machine' };
export const HOST_RULES: Record<WebviewToHost['type'] | HostCallName, HostRule>;   // messages and calls
/** Who may receive each message. 'subject' needs View of the session, path or root it names. */
export type EmitRule = 'subject' | 'reply' | 'filtered' | 'owner' | 'local';
export const EMIT_RULES: Record<HostToWebview['type'], EmitRule>;
export function resolvePath(path: string, sessions: GrantedSession[]): Id | null;  // real path inside a granted session's roots
export interface HostCalls {                          // request and reply, today's bridge functions
  writeFile(path: string, content: string, opts?: WriteOptions): Promise<WriteResult>;
  gitAction(req: GitActionRequest): Promise<GitActionResult>;
  lsp(msg: LspMessage): Promise<LspResult<LspCallType>>;
  fsMutate(req: FsMutationRequest): Promise<MutationResult>;
  fsMove(from: string, to: string, opts?: DndOpts): Promise<DndResult>;
  fsCopy(from: string, to: string, opts?: DndOpts): Promise<DndResult>;
  folders: FolderCalls; previewOrigin(root: string): Promise<{ origin: string; token: string }>;
  fsImport(req: FsImportRequest): Promise<MutationResult>;               // upload, in chunks
  pasteFile(req: { session: Id; name: string; base64: string }): Promise<{ path: string }>;
  agentSetup(req: { cli: string }): Promise<{ command: string }>;        // opens a terminal, never runs it
}
export interface ClientSession { post(msg: WebviewToHost): void; readonly calls: HostCalls; close(): void }
export interface WorkbenchHost { open(who: Principal | 'local', emit: (msg: HostToWebview) => void): ClientSession }
export interface HostTransport { post(msg: WebviewToHost): void; subscribe(cb: (msg: HostToWebview) => void): () => void;
  readonly calls: HostCalls; readonly shell: ShellCapabilities }
export type ShellCapabilities = { tray: boolean; globalShortcut: boolean; systemPicker: boolean; webTabs: boolean;
  startWithComputer: boolean; windowControls: boolean; nativeDrag: boolean };
```

A path that lies in no granted session is `no_access`. `state` is `filtered`: a remote person gets only their granted sessions, those sessions' spaces
and folders, the agent list, and no settings.

Machine-qualified ids: `packages/workspace/contracts/machine-id.ts` exports
`qualify(machine: DeviceId | null, id: string): string`, `split(value: string): { machine: DeviceId | null; id: string }`
and `MESSAGE_IDS: Record<WebviewToHost['type'] | HostToWebview['type'], readonly FieldPath[]>`. `null` returns the input
unchanged, so local traffic stays byte-identical. The table is total
over types, and a test fails on any field named `sessionId`, `session`, `path`, `root` or `cwd` that it doesn't list.

### K6. Folder browser: `packages/protocol/network/folders.ts`

```ts
export type FolderAccess = 'ok' | 'denied' | 'blocked';
export type FolderEntry = { name: string; path: string; access: FolderAccess };
export type FolderListing = { path: string; parent: string | null; home: string;
  roots: string[]; entries: FolderEntry[]; truncated: boolean };
export type FolderError = 'offline' | 'denied' | 'not-found' | 'not-a-folder' | 'blocked' | 'timeout';
export type FolderReply<T, E extends string = FolderError> = { ok: true; value: T } | { ok: false; error: E };
export interface FolderCalls {
  list(q: { path: string | null; hidden: boolean }): Promise<FolderReply<FolderListing>>;
  recent(): Promise<FolderReply<{ last: string | null; recent: string[] }>>;
  details(q: { paths: string[] /* ≤ 64 */ }):
    Promise<FolderReply<{ path: string; branch: string | null; agents: number }[]>>;
  search(q: { id: string; under: string; text: string; hidden: boolean }):
    Promise<FolderReply<{ matches: FolderEntry[]; truncated: boolean }>>;
  cancelSearch(q: { id: string }): Promise<void>;
  create(q: { parent: string; name: string }): Promise<FolderReply<FolderEntry, FolderError | 'bad-name' | 'exists'>>;
}
export const FOLDER_LIST_MAX = 5000; export const FOLDER_PARALLEL = 32; export const FOLDER_CHILD_MS = 1000;
export const FOLDER_REPLY_MS = 10_000; export const FOLDER_SEARCH = { depth: 8, results: 200, ms: 10_000 } as const;
```

The machine builds every path; a client never joins strings. `offline` and `timeout` can be produced by the client's
router as well as the engine. Entries refused to that
person are `blocked` and present: `isDenied` applies when the access decision is `filtered`, never to the owner's own client
(Network core §13 row 5). A slow or failing child is `denied`; it
never fails the listing. `recent` is kept by the target engine for each person, because the Cloud must not hold paths.
Hidden folders are a person's preference (`Preferences.showHiddenFolders`).

### K7. Tasks, tools and mail: `packages/protocol/network/tasks.ts`, `apps/engine/conduit-mcp/tool-schemas.ts`

```ts
/** Defined here because packages/protocol imports no other package. */
export const ROUTED_TOOLS: readonly string[]; export type RoutedTool = (typeof ROUTED_TOOLS)[number];
export type OpenSessionArgs = { path: string; agent: string; model?: string; label?: string; message?: string; space?: Id };
export type SessionAddress = { machine: DeviceId; session: Id };
export type Task = { id: Id; chain: SessionAddress[] /* 1–8, no repeats */; state: 'active' | 'done' | 'cancelled' };
export type AgentCall = { id: Id; task: Task | null; from: SessionAddress;
  body: { tool: 'open_session'; args: OpenSessionArgs } | { tool: 'send_message'; to: SessionAddress; text: string }
    | { tool: 'submit_worker_report'; to: SessionAddress; text: string } | { tool: 'cancel_task' }
    | { tool: RoutedTool; args: Record<string, unknown> } };
export type CallOutcome = { ok: true; value: unknown } | { ok: false; error: NetworkErrorCode | string; message: string };
export type SealedMail = { id: Id; to: DeviceId; keySerial: Id; expiresAt: number; bytes: number; sealed: Jwe };
```

`open_session` and `send_message` gain `parentTask?: string` (`'none'` allowed) and an optional `requestId`; without one the engine makes it from the tool
call's own id, so a retry by the agent's client has one result; `submit_worker_report` takes
`{ task, text, requestId }`; `cancel_task` takes `{ task }`. The three Library read tools gain `network?` and return
`version`. `submit_library_proposal` takes `{ files, reason, requestId }`; `record_friction` takes
`{ what, project?, causes?, requestId }`. `requestId` makes a retry idempotent. The engine fills the chain. An
argument that tries to set either is refused as `invalid`.

### K8. Library API: `packages/protocol/network/library.ts`

```ts
export type Actor = { kind: 'person'; id: PersonId } | { kind: 'agent'; session: Id; person: PersonId };
export type FileChange = { kind: 'put'; path: string; previous: Oid | null; content: { text: string } | { base64: string } }
  | { kind: 'delete'; path: string; previous: Oid } | { kind: 'rename'; from: string; to: string; previous: Oid };
export type LibraryChange = { id: Id; base: number; author: Actor; reason: string; files: FileChange[];
  digest: string /* SHA-256 over base and files, canonical JSON */;
  state: 'pending' | 'out_of_date' | 'approved' | 'declined' | 'withdrawn' };
export type LibraryVersion = { n: number; parent: number; author: Actor; approvedBy: PersonId; at: number; note: string;
  commit: Oid };
export type Collection = { id: Id; name: string; paths: string[]; agentRoles: Id[]; spaces: Id[];
  people: { id: PersonId; level: 'read' | 'read-propose'; agentsToo: boolean }[] };
export type AppliedState = { machine: DeviceId; harness: 'claude' | 'codex'; version: number | null;
  state: 'waiting' | 'applying' | 'up_to_date' | 'conflict' | 'not_installed' | 'offline' };
export interface LibraryApi {
  current(network: NetworkId): Promise<Result<LibraryVersion>>;
  tree(network: NetworkId, version: number): Promise<Result<{ path: string; oid: Oid; size: number; kind: string }[]>>;
  file(network: NetworkId, version: number, path: string): Promise<Result<{ content: { text: string } | { base64: string } }>>;
  submit(c: Omit<LibraryChange, 'state' | 'author' | 'digest'>): Promise<Result<LibraryChange>>;
  approveOptions(change: Id): Promise<Result<{ digest: string; options: PublicKeyCredentialRequestOptionsJSON }>>;
  approve(change: Id, assertion: AuthenticationResponseJSON): Promise<Result<LibraryVersion>>;
  decline(change: Id, reason?: string): Promise<Result<void>>; withdraw(change: Id): Promise<Result<void>>;
  history(network: NetworkId, before?: number): Promise<Result<LibraryVersion[]>>;
  restore(network: NetworkId, version: number, paths: string[]): Promise<Result<LibraryChange>>;   // a change to review, like any other
  eraseOptions(network: NetworkId, path: string): Promise<Result<{ options: PublicKeyCredentialRequestOptionsJSON }>>;
  erase(network: NetworkId, path: string, assertion: AuthenticationResponseJSON): Promise<Result<LibraryVersion>>;
}
```

Every passkey challenge is `SHA-256(action ‖ network ‖ target ‖ digest ‖ nonce)`, stored once and used once, with user verification required. `action` is
`library-approve` (target: change id and base), `library-erase` (target: path) or `sign-in`.
Desktop's pages load from `file://`, where passkeys can't work: there **Approve** and **Erase** open that change's page in the browser, and the
result comes back as a `library` event. The review on both sides shows the same digest. `packages/protocol` declares the two WebAuthn JSON types itself.

### K9. UI shell seams: `packages/client/shell/seams.ts`

```ts
export type AppView = 'dashboard' | 'editor';
export type Place = { view: 'editor'; session: string | null }
  | { view: 'dashboard'; section: 'agents'; space?: Id } | { view: 'dashboard'; section: 'machines'; machine?: DeviceId }
  | { view: 'dashboard'; section: 'people'; page?: 'roles' | 'activity' | PersonId }
  | { view: 'dashboard'; section: 'library'; page?: 'changes' | 'history' | 'machines' | 'friction' };
export interface Navigation { place(): Place; go(to: Place): void; back(): void; forward(): void }
export interface SectionDef { id: 'agents' | 'machines' | 'people' | 'library'; icon: ReactNode; label: string;
  children(): NavChild[]; header(place: Place): HeaderModel; render(place: Place): ReactNode }
export type HeaderModel = { title: string; search?: SearchModel; filter?: FilterModel; sort?: SortModel;
  add?: { label: string; run(): void }; people?: PersonId[]; share?: () => void; menu?: MenuItem[] };
export interface NetworkStore { directory(): Directory | null; status(): 'signed-out' | 'loading' | 'online' | 'offline';
  subscribe(cb: () => void): () => void; call<K extends keyof CloudApi>(k: K, p: CloudApi[K]['params']):
  Promise<Result<CloudApi[K]['result']>>; preferences(): Preferences; setPreferences(p: Partial<Preferences>): void }
export function registerSection(def: SectionDef): void;       // packages/client/dashboard/sections.ts
export interface FullPage { id: string; path: string; render(): ReactNode }   // sign-in, connect, invite, account
export function registerPage(page: FullPage): void;           // packages/client/pages/pages.ts
```

Lane S builds everything around `render`. Screen lanes only register sections and pages, so no screen lane edits the
shell. `packages/client/dashboard/sections.ts` and `packages/client/pages/pages.ts` are created by the lead with every
import already listed, pointing at stub modules that the owning lane fills.

### K10. Composition seams

```ts
// apps/engine/compose/module.ts
export interface EngineModule { handle(method: string, params: unknown, conn: ConnectionId): Promise<unknown> | null;
  connectionClosed(conn: ConnectionId): void; start(): Promise<void>; close(): Promise<void> }
// apps/cloud/module.ts
export interface CloudModule { migrations: { name: string; sql: string }[]; register(app: FastifyInstance): void;
  tick?(now: number): void; close(): Promise<void> }
export interface CloudContext { db: DatabaseSync; clock(): number; authenticate(req: FastifyRequest): Promise<Result<Caller>>;
  notify(device: DeviceId, event: NetworkEvent): void; record(entry: ActivityEntry): void; permit(who: PersonId,
  network: NetworkId, permission: Permission): boolean; verifyPasskey(who: PersonId, challenge: string,
  assertion: AuthenticationResponseJSON): Promise<Result<void>>;
  roleOf(who: PersonId, network: NetworkId): Role | null; spaceMembers(space: Id): PersonId[]; hasPasskey(who: PersonId): boolean;
  onLifecycle(cb: (e: { t: 'person-removed'; person: PersonId; network: NetworkId } | { t: 'network-deleted'; network: NetworkId }) => void): void }
// what each engine module is given and gives
export function createWorkbenchModule(d: { access: AccessCheck; sessions: SessionReader }): EngineModule & { host: WorkbenchHost };
export function createLibraryModule(d: { cloud: CloudCaller; access: AccessCheck; sessions: SessionReader }): EngineModule & { tools: LibraryTools };
export function createNetworkModule(d: { sessions: SessionReader; workbench: WorkbenchHost; library: LibraryTools }):
  EngineModule & { access: AccessCheck; cloud: CloudCaller };
export interface SessionReader { roots(session: Id): string[]; space(session: Id): Id | null; role(session: Id): Id }
export interface LibraryTools { call(tool: LibraryToolName, args: unknown, from: Id): Promise<CallOutcome> }
```

`services.ts` breaks the circle by creating `AccessCheck` and `CloudCaller` first. Deleting a network runs `network-deleted` through every Cloud module
in one transaction.

`apps/engine/services.ts` calls `createNetworkModule`, `createWorkbenchModule` and `createLibraryModule`.
`apps/cloud/main.ts` calls `createIdentityModule`, `createPeopleModule`, `createDirectoryModule`, `createMailModule` and
`createLibraryModule`. `apps/desktop/main/main.ts` calls `createDesktopNetwork(deps)` from
`apps/desktop/main/network/index.ts`; its `deps` include `onOpenUrl(cb)`, fed from the single-instance handler. The local pipe gains
`workbench.open`, `workbench.post`, `workbench.call` and `workbench.close` with the event `workbench.message`. The lead commits each
as a working no-op.

## Producer/consumer map

| Behavior changed | Produced by | Consumed by | Sides this plan touches |
|---|---|---|---|
| Identity and device trust | Cloud (A1) | Engine (B1), browser and Desktop client (T2, T3) | All |
| Access snapshot, revocation | Cloud (A2, A3) | Engine check (B1), workbench confinement (C4), open views (T1) | All |
| Directory and presence | Engine heartbeat (B2), Cloud (A3) | Dashboard (F1), `list_machines`, `list_sessions` (B3), `NetworkStore` (T2) | All |
| Relay frames | `channel.ts` (lead), both ends | Relay (A3), engine (B2), clients (T2, T3) | All. Old `v1` topics stop at once: nothing deployed speaks them, the VM is off |
| File, Git, search, language, preview messages | Workbench (C1–C3) | The same client views, local and remote | Both. Local replies must stay identical: the existing scenarios are the check |
| Machine-qualified ids | Router (T1) | Every client view keyed by session or path | Both. `MESSAGE_IDS` is total, so a missed field fails to compile |
| Folder listing | Workbench (C1) | Folder browser (F1), New agent, Add folder | Both |
| Terminal size and input | Engine control (B2) | Agent bar (S2), terminal, phone key bar | Both. Local ownership from ADR 0007 is unchanged |
| Tasks, reports, messages | Sending engine (B3), mailbox (A4) | Receiving engine, Messages, Needs you, Dashboard counts | All |
| Needs you count | Engine requests, access requests, Library changes | The bell (S1), tray counts (`packages/workspace/tray/tray-counts.ts`), notifications | All |
| MCP tool set | `tool-schemas.ts` (lead) | Role profiles (`packages/workspace/conduit-mcp/{tool-policy,policy-profiles,ui-types}.ts`), activity log, guide, shims | All, in slice 0 and B3 |
| Library versions | Cloud (D1) | Engine copy (D2), agent settings (D3), screens (F2) | All |
| Role to collection access | Library (D1) | MCP › Roles column (`packages/client/permissions/`), read tools | Both. F2 removes the Roles column: readers are managed only in Library (Library §2.4.6) |
| Settings keys `networkBindHost`, `networkBindPort`, `sidebarLinksView`, `rightPaneTab: 'needs'` | `packages/workspace/settings.ts:58,132,196-201` | Settings page, right pane | Both. The coercers drop the first three; `'needs'` becomes `'files'` |
| `networkSelfName` | Settings | Machine name in the directory | Both. Kept: it seeds the machine's name |
| Saved links | `<userData>/network/{links,guest-links,outbox}.json` | Migration (B4), Links replaced notice (F1) | Both |
| Visual references | Canvas export (lead) | `shoot.mjs`, the scene guard | Both |
| Update and restart | `apps/desktop/main/updater.ts` | App bar icon (S1), `machines.update` (G2) | Both |

## File map

| Path | Action | Responsibility | Owner |
|---|---|---|---|
| `packages/protocol/network/*.ts` | create | K1–K4, K6–K8 | lead |
| `packages/workspace/contracts/{client-host,machine-id}.ts` | create | K5 | lead |
| `packages/client/**` | move from `apps/desktop/renderer/**` | The one client | S, T, F1, F2 by folder |
| `packages/workspace/workbench/**` | move from `apps/desktop/model/**` | Types and rules shared by Desktop, client and workbench | C |
| `apps/cloud/{identity,people,directory,mail}/**`, `apps/cloud/{main,relay,database}.ts` | create, modify | Control plane | A |
| `apps/cloud/library/**` | create from `library-git.ts`, `library-service.ts` | Library history and approval | D |
| `apps/engine/network/{identity,access,session,tasks,mail,migration}/**` | create | This engine on the network | B |
| `apps/engine/network/{ssh,links,pairing,guest,transport,remote-operations,cloud}/**` | delete or absorb | Old transports | B |
| `apps/engine/workbench/**` | create from `apps/desktop/main/{files,source-control,workbench,lsp,documents}` | All work on files | C |
| `apps/engine/library/**` | modify | Copy, connected folders, agent settings | D |
| `apps/desktop/main/**` except `network/` | modify | Only what needs the operating system | C |
| `apps/desktop/main/network/**` | create | Desktop's client identity and sign-in hand-back | T |
| `packages/client/host/**`, `packages/client/bridge.ts`, `apps/web/**` | create, rewrite | Router, transports, web entry | T |
| `packages/client/{shell,sessions,attention}/**`, `app.tsx`, `styles.css` | modify | App bar, Editor zones, Dashboard frame | S |
| `packages/client/{machines,remote}/**` | delete | Old links UI | S |
| `packages/client/{dashboard/agents,dashboard/machines,pages,folder-browser,new-session}/**` | create, modify | Screens | F1 |
| `packages/client/{dashboard/people,dashboard/library,sharing}/**`, `packages/client/library/**` | create, delete | Screens | F2 |
| `apps/engine/cli/**`, `tools/installer/**`, `apps/cloud/deploy/**`, `apps/desktop/packaging/**` | create, modify | Conduit Lite, deployment | G |
| `docs/architecture/{05-links,README,07-renderer,06-workbench}.md`, `CHANGELOG.md` | rewrite | Architecture as built | lead |

## Scripts

1. `tools/refactor/move-client.mjs --from <dir> --to <dir> [--check]`: `git mv` plus import and config rewrite, for the
   973 renderer files and the `model` folder. Replaces hand edits in about 340 referring files. Deleted after use.
2. `tools/verification/action-parity.mjs [--write]`: extracts every command, menu item and shortcut from the client and
   writes `test/fixtures/action-inventory.json`. Replaces the hand-made list the spec asks for.
3. `tools/verification/link-remnants.mjs`: fails if a deleted link symbol, setting, file or phrase remains outside
   history. Replaces repeated grep.
4. `tools/verification/content-marker-scan.mjs --data <dir> --marker <text>`: searches the Cloud's database, WAL, Git
   objects (inflated) and logs for a marker. Replaces a manual search at every run.

## Lane map

Nine lanes, up to six at once. Slices inside a lane run in order. The lead's slices are serial.

| Lane | Owns (after slice 0) | Executor | Tier | Size | Starts after | Narrow gate |
|---|---|---|---|---|---|---|
| **A Cloud** | `apps/cloud/**` except `library/`, `deploy/`; `test/integration/cloud/network-*.test.ts` | New Codex session | T3 | 4 slices, about 6,000 lines | 0a | `npm run verify:network:cloud` |
| **B Engine network** | `apps/engine/network/**`; `apps/engine/{conduit-mcp,mcp}/**`; `apps/engine/lifecycle/{link-stdio-bridge,server-secret}.ts`; `packages/workspace/network/**`; `packages/protocol/report.ts`; `apps/engine/{sessions,domain,agents,agent-identity,attention,runtime,runtime-dir,transport,tray,scrollback}/**`; `packages/workspace/{conduit-mcp,agents,sessions,projects,messages}/**`; `test/e2e/helpers/two-engines.mjs`; `test/e2e/scenarios/network/{sessions,tasks,links-replaced}*` | **The existing Codex session** | T3 | 4 slices, about 5,000 new, 13,000 deleted | 0a | `npm run verify:network:engine` |
| **C Engine workbench** | `apps/engine/workbench/**`, `apps/desktop/main/**` except `network/`, `apps/desktop/preload/**`, `packages/workspace/{workbench,files,lsp,plans,review,source-control}/**`, `packages/git/**` | Claude Opus | T3 | 4 slices, about 10,000 moved, 3,000 new | 0b | `npx vitest run apps/engine/workbench apps/desktop/main packages/workspace/workbench` |
| **S Shell** | `packages/client/{app.tsx,styles.css}`, every `packages/client` folder not named in another row; deletes `machines/`, `remote/` | Claude Opus | T3 | 3 slices, about 3,500 new, 7,000 deleted | 0b | `npx vitest run packages/client/shell packages/client/sessions packages/client/attention` |
| **T Transport and web** | `packages/client/{bridge.ts,host/**}`, `apps/web/**`, `apps/desktop/main/network/**` | Codex | T3 | 4 slices, about 3,000 lines | 0b | `npm run verify:network:client` |
| **D Library** | `apps/cloud/library/**`, `apps/engine/library/**`, `packages/workspace/library/**`, `packages/protocol/revision.ts` | Codex | T3 | 4 slices, about 3,500 lines | 0a | `npm run verify:network:library` |
| **F1 Agents, machines, sign-in** | `packages/client/{folder-browser,new-session,pages,settings}/**`, `packages/client/dashboard/{agents,machines}/**` | Claude Opus | T2 | 4 slices, about 5,000 lines | F1.1 after 0b; the rest after S1 | `npx vitest run packages/client/folder-browser packages/client/new-session packages/client/pages packages/client/dashboard` |
| **F2 People and Library** | `packages/client/{sharing,library,permissions}/**`, `packages/client/dashboard/{people,library}/**` | Claude Opus or Codex | T2 | 2 slices, about 4,000 lines | S1 | `npx vitest run packages/client/sharing packages/client/library packages/client/dashboard/people` |
| **G Lite and packaging** | `apps/engine/cli/**`, `tools/installer/**`, `apps/cloud/deploy/**`, `apps/desktop/packaging/**`, `packages/runtime/**`, `.github/workflows/**` | New Codex session | T2 | 3 slices, about 2,000 lines | B1 and A1 merged | `npm run verify:network:deployment` |

Every lane owns the tests beside its files, the scenarios its slices name, and the stories of its own components.

**Running order.** First six: A, B, C, S, T, D. F1.1 takes the first free place, and F2, F1.2–F1.4 follow S1. G has its own
session and starts when B1 and A1 merge. The existing Codex session gets B because B is where its knowledge can't be replaced: it wrote
the terminal, launch, outbox and orchestration code that stays. It also answers questions from A and D, whose code it
wrote, but it does not review them. Review crosses harnesses: Claude reviews Codex lanes and the reverse.

**Dependencies between lanes.** Contracts replace most of them. These remain:

| Needs | From | Until then |
|---|---|---|
| T2, B2 real relay | A3 | `connectPeerPair()` in `packages/test-support/network/peer-pair.ts`, in memory, from 0a |
| B1, T2 real sign-in | A1 | `createTestCloud()` in `packages/test-support/network/test-cloud.ts`: certificates and snapshots signed by a test key |
| T1 remote files | C1–C4 | A `WorkbenchHost` stub from 0a |
| F1.1's scenario | B2, C1, T1 merged | Component tests and stories with a fake `FolderCalls`; the scenario is F1.1's merge check |
| F1, F2 real data | A, B, D | Fixture `NetworkStore` in `tools/storybook/fixtures/network.ts` |
| B2.3 folder check | C1.1 | A `FolderCalls` stub; the real one is the merge check |
| D's reads of people and roles | A2 | `CloudContext` stub in `test-cloud.ts` |
| S3 removal of remote views | T1, C1, C2 merged | S1 and S2 leave the old views reachable |
| B4 removal of link modules | T1, C1, C2, S3 merged | Both transports stay in the tree |
| Lead L1, contract removal | B4, S3 | Old types stay exported |

Anything in `packages/**` or `apps/engine/*.ts` that no lane names belongs to the lead.

**Shared entry files.** One owner each, others ask:

| File | Owner |
|---|---|
| `packages/protocol/network/**`, `packages/protocol/{wire,peer,trust,contracts,key-envelope,reconnect}.ts`, `packages/test-support/network/**`, `packages/workspace/{protocol,settings}.ts`, `packages/workspace/contracts/**`, `apps/engine/{services,main,compose}.ts`, `apps/engine/compose/module.ts`, `apps/cloud/module.ts` | lead |
| Every `package.json`, `package-lock.json`, `tsconfig*.json`, `.fallowrc.json`, `biome.json`, `tools/build/**` except `build-lite.mjs` (G), `tools/verification/**` | lead |
| `packages/client/dashboard/sections.ts`, `packages/client/pages/pages.ts`, `packages/client/index.tsx` | lead |
| `test/e2e/visual/shoot.mjs`, `test/e2e/visual/network-scenes.mjs`, `test/repository/**`, `test/e2e/helpers/cloud-harness.mjs`, `CHANGELOG.md`, `docs/**` | lead, serial last |
| `apps/cloud/main.ts`, `relay.ts`, `database.ts` | A |
| `apps/desktop/main/main.ts`, `apps/desktop/preload/index.ts` | C |
| `packages/client/app.tsx`, `packages/client/styles.css` | S |
| `packages/client/bridge.ts` | T |

**Every lane brief carries these lines:** the lane's row above; `contract_sha`; the narrow gate; "Never launch a Fable
subagent; give every subagent an explicit model"; "Only the lead opens sessions; ask with OPEN LANE"; "Any app or browser
you start is hidden: `--ozone-platform=headless`"; "Stop only what you started, by its process id"; "Do not commit; the lead commits the reviewed tree"; "the interface is quiet: no text that structure or an icon already says; compare every visible string with the reference"; "`flock` the local build, `verify`, full vitest and local e2e; not remote e2e or named
tests"; "`/tmp` is one 15 GB quota: remove your worktree and temporary data when merged". Codex sessions use their
configured default model. Sessions are named `<ticket> <tag>` and stay open until the owner approves.

## Slices

Task format: **files**, then **makes** (signatures others rely on), **callers** where a signature changes, the **red**
test that must fail first, and the steps that are not obvious. "Port" marks moved code, whose proof is the existing suite
staying green. "Visual" marks work proven against its reference image.

### Slice 0: Base, contracts, move (lead)

Two halves with separate checks, so lanes that don't need the client move start sooner.

- **0a** (0.5a, 0.5b, 0.6, 0.7a): K1–K4, K6–K8, K10, peer v2, test Cloud. **Check:** `npm run verify:quick`, the contract tests and the peer v2 tests. Starts A, B, D.
- **0b** (0.1–0.4, 0.5c, 0.7b, 0.8): the base, client move, K5, K9, references. **Check:** `npm run verify`, with `folder-browser` red for the reason in 0.1.
  Starts C, S, T and F1.1.

0a edits only `packages/protocol/network/**`, `packages/protocol/{peer,wire}.ts`, `packages/test-support/network/**`, `apps/cloud/module.ts` and
`apps/engine/compose/module.ts`; 0b edits none of those, so they run at once and 0a merges into the base. Each lane's brief names its `contract_sha`.

#### Task 0.1: Reproduce the folder browser fault (done 2026-12-22, existing Codex session)
- Measured: a failed listing leaves an empty picker with no Parent and one general message, and it doesn't recover when the machine returns. After a
  mouse click, Backspace did nothing in 6 of 7 tries, because focus is lost while the list loads (`remote-folder-picker.tsx:25-44,60-85`). Children are checked one after
  another, and names stop at 1,000. Any of these fits the owner's report; all are fixed, so which one they met no longer blocks.
- Left red: 11 cases in `apps/engine/network/remote-operations/folder-list.test.ts` (carried to C1.1) and `test/e2e/scenarios/network/folder-browser.e2e.mjs` (F1.1).

#### Task 0.2: Base branch (existing Codex session, `lane/one-network/base`)
- [ ] Branch from 841f53df or later. Merge `con-130`, porting it to the current layout.
- [ ] Record the full-suite result as the baseline. Fix the two failures already known (policy fixture size, references without scenes), so every later red is new.
- [ ] Write the action inventory (`tools/verification/action-parity.mjs --write`) from today's Editor before any redesign. S2 and T4 compare with it.

#### Task 0.3: Move the client (port)
- Files: `apps/desktop/renderer/**` → `packages/client/**`; `apps/desktop/model/**` → `packages/workspace/workbench/**`;
  `tsconfig.webview.json:16`, `tsconfig.json:31`, `.fallowrc.json:11-12,51`, `tools/build/esbuild.mjs:54-78`,
  `tools/storybook/**` (276 files), `test/**`, `CLAUDE.md`
- [ ] Write `tools/refactor/move-client.mjs`; run it; `--check` reports no remaining reference.
- [ ] Built `out/` before and after differ only in source paths. The existing unit suite and storybook build pass.

#### Task 0.4: Boundary rules
- Files: `tools/verification/workspace-boundaries.mjs:9-10,72-97` and its test
- [ ] `packages/client` counts as browser code; may import `packages/{protocol,ui,assets,workspace}`; `apps/web` may import
      only `packages/{client,protocol,ui,assets}`; `apps/desktop/preload` may not import `packages/client`. Red: a
      `packages/client` file importing `node:fs` is refused.

#### Task 0.5: Contracts (0.5a: K1–K4, K6–K8 · 0.5b: peer v2 · 0.5c: K5)
- Files: `packages/protocol/network/*.ts`, `packages/workspace/contracts/{client-host,machine-id}.ts`,
  `apps/engine/conduit-mcp/tool-schemas.ts:484-511,590-656`, `packages/workspace/settings.ts`
- [ ] Red for each schema: accepts its fixture, refuses an extra key, an over-limit value and a wrong type.
- [ ] `HOST_RULES`, `EMIT_RULES` and `MESSAGE_IDS` compile for every message in `packages/workspace/protocol.ts` and every host call.
- [ ] `channel.ts` is implemented here, not stubbed: chunking, window, ack, close. Red: 3 MB crosses in order with 8 frames
      outstanding; a dropped epoch rejects the sender's pending writes and replays nothing.
- [ ] **Peer v2.** Files: `packages/protocol/{peer,wire}.ts`. `open` and `seal` take certificates instead of the roster; the old path stays until L1. Implements
      "Lifetime" in K4. Red: 'a session lasts six minutes without a break' (fake clock); 'a device 30 seconds ahead or behind is heard, 3 minutes is not';
      'eight full frames in flight keep the link'; 'one epoch request serves 1,000 frames'; 'a certificate for another person is refused'.
- [ ] Freeze examples in `packages/test-support/network/fixtures/` for compatibility tests.

#### Task 0.6: Composition seams (K10)
- Files: `apps/engine/compose/module.ts`, `apps/engine/services.ts:519-841,996-1022,1147`, `apps/cloud/{module,main}.ts`,
  `apps/desktop/main/main.ts` (one call)
- [ ] Port: today's behavior through three engine modules. Existing engine suites stay green.

#### Task 0.7: Stand-ins (0.7a: `packages/test-support/network`) and UI seams (0.7b: K9, stubs, storybook)
- Files: `packages/client/shell/seams.ts`, `packages/client/dashboard/sections.ts`, `packages/client/pages/pages.ts`,
  `packages/test-support/network/{test-cloud,peer-pair,test-provider,mail-sink}.ts`, `tools/storybook/fixtures/network.ts`,
  `test/e2e/helpers/cloud-harness.mjs`
- Makes: `startTestProvider(): Promise<{ issuer, addUser(u), close() }>` (GitHub-shaped OAuth and Google-shaped OIDC),
  `startMailSink(): Promise<{ smtpUrl, messages(), close() }>`, `startCloud(o?): Promise<{ origin, provider, mail, dataDir, close() }>`
- `test-provider.ts` and `mail-sink.ts` are written by lane A in A1; the lead gives only their signatures.
- `FolderCalls` is wired through `packages/client/app.tsx` here, so F1.1 never edits that file.
- [ ] The harness fails a run that tries to reach any host but 127.0.0.1.

#### Task 0.8: References, gates, dependencies
- Files: `docs/design/reference/network/*.png`, `test/e2e/visual/network-scenes.mjs`,
  `test/repository/visual-reference-scenes.test.ts:52`, `tools/verification/network-gate.mjs`, every manifest
- [ ] `git mv` the 71 committed boards (12 were added on 2026-12-22) as described in Spec staleness. Scenes use the board id as their name. A scene not built yet is registered with
      `pending: '<lane slice>'`; the last slice requires zero pending.
- [ ] Rename gate suites to `cloud`, `engine`, `client`, `library`, `deployment`. Add the four dependencies at the pins above.
- [ ] Commit; this commit is `contract_sha`.

### Lane A: Cloud

#### Slice A1: Identity
**Check:** `npx vitest run apps/cloud/identity test/integration/cloud/network-identity.test.ts`: a new user signs in with each
test provider, gets one network named after them, joins an engine by code, adds a passkey and signs in with it.
- **A1.1 Accounts and sessions.** Files: `apps/cloud/identity/{module,providers,sessions,accounts}.ts`. Makes:
  `createIdentityModule(ctx, { providers, mailer, origin }): CloudModule`. OAuth with PKCE and state; exact return targets
  (N 2.1.4). Red: 'the same email from the second provider opens nothing before the first is proven'; 'a state value works once'.
- **A1.2 Passkeys.** Files: `identity/passkeys.ts`. Adding one needs a provider sign-in under 5 minutes old. Red: 'a passkey
  assertion for another origin is refused'; 'an assertion is used once'.
- **A1.3 Devices and joining.** Files: `identity/{devices,join,desktop}.ts`; reuse challenge code from `apps/cloud/auth.ts:73`.
  Join codes: 10 minutes, once, five wrong tries. Desktop hand-back: one-time code bound to a PKCE verifier. Red: 'an engine that
  belongs to someone else is refused and names the owner'; 'two presses on Connect make one device'; 'a removed device gets no
  new certificate'.
- **A1.5 Test provider and mail sink**, to the signatures in 0.7. Cookies are accepted on the client origin only, and refused on every preview host.
- **A1.4 Account page data and deletion.** Files: `identity/account.ts`. Deletion is refused while the person owns a network with
  other members. Red: 'deletion leaves no row that names the person except an anonymized activity entry'.
- **Delete:** temporary sign-ins and roster paths in `apps/cloud/auth.ts`. The matching code in `packages/protocol` and `tools/owner/` goes
  in L1, once A1, B1 and D1 have stopped using it.

#### Slice A2: People and access
**Check:** `npx vitest run apps/cloud/people test/integration/cloud/network-people.test.ts` runs every scenario of People §7 at the
API, including the refused ones.
- **A2.1 Networks, roles, members.** Files: `apps/cloud/people/{module,roles,members,networks}.ts`. Built-in roles from People §2.1.
  "Below their own" follows People §13 row 1. A save carries the role's revision; a stale one returns `conflict` with the newer version. Red: 'an admin can't change an owner or
  another admin'; 'a role with a permission its editor lacks is refused'; 'a role in use can't be deleted without a replacement'; 'a role change applies to an open client without a new sign-in';
  'deleting a network removes its access, invites, mail and Library'; 'a person who leaves has their requests and waiting messages cancelled'; 'hand over waits for acceptance'.
- **A2.2 Invites.** Files: `people/invites.ts`. Token stored hashed, 7 days, once. An emailed invite needs that verified address. A
  copied link with Control waits for the inviter's confirmation. Red: 'two people open one link, one joins'.
- **A2.3 Grants, spaces, access requests.** Files: `people/{grants,spaces,requests}.ts`. Red: 'only the machine's owner can grant it,
  whatever the role'; 'adding a session to a shared space grants View and never Control'; 'lowering a role lowers existing grants';
  'nobody can add another person's session to a space'; 'an engine token can't read or change grants'.
- **A2.4 Activity and security log.** Files: `people/activity.ts`. Typed entries only, no free text. Red: 'an entry with an unknown
  field does not compile and does not parse'.

#### Slice A3: Directory, relay, revocation
**Check:** `npx vitest run test/integration/cloud/network-relay.test.ts test/integration/cloud/network-revocation.test.ts`: two people and
three devices over real sockets; removing access closes the routed channel in under 5 seconds.
- **A3.1 Relay for many networks.** Files: `apps/cloud/relay.ts:17-133`, `apps/cloud/main.ts:40-62`. Topics by device; `canRoute(from, to)`
  read from grants on every frame, cached until the access revision moves. Limits: 1,000 sockets, 2,000 connections, 128 requests,
  50 devices for each person, 8 MB/s for each device. Red: 'an admitted device can't publish to a device it has no path to'.
- **A3.2 Directory and presence.** Files: `apps/cloud/directory/{module,view,heartbeat}.ts`. `view(person)` returns only what that person may
  see; locked machines have a name and owner only, none for Guests. Offline at 45 s. Red: 'a guest's directory holds only items shared
  with them'; '500 sessions on 20 machines answer in one page under 200 ms at the API'.
- **A3.3 Access snapshots.** Files: `directory/snapshots.ts`. Signed for each engine, valid 60 s, renewed at 20 s, pushed with an `access`
  notice at once on change. Red: 'a revoked device appears in the next snapshot and loses its socket at once'.

#### Slice A4: Mail and operation
**Check:** `npx vitest run apps/cloud/mail test/integration/cloud/network-mail.test.ts test/integration/cloud/network-backup.test.ts`
- **A4.1 Sealed mail.** Files: `apps/cloud/mail/{module,mailbox}.ts` from `apps/cloud/mailbox.ts:175`. 64 MB for each recipient, 30 days, returned
  to the sender as undelivered, resealed when the key changes. Red: 'delivered once across a crash between send and ack'.
- **A4.2 Notices by email.** Files: `apps/cloud/mail/email.ts`. New sign-in and invites. Red: 'a mail server that is down never blocks a sign-in'.
- **A4.3 Backup, health, limits.** Files: `apps/cloud/operations/{backup,health}.ts`. Online SQLite backup plus Library bundle, restore proven in
  the test. Structured logs with an allow-list of fields. Red: 'a request body never reaches a log line'.

### Lane B: Engine network (existing Codex session)

#### Slice B1: This engine on the network
**Check:** `npx vitest run apps/engine/network/identity apps/engine/network/access`
- **B1.1 Identity and joining.** Files: `apps/engine/network/identity/{module,key-store,join}.ts`. Makes: `createNetworkIdentity(deps): { state(),
  join(origin): Promise<JoinCode>, leave(), certificate(), onChange(cb) }`. Reads key loading from `apps/engine/network/cloud/cloud-peer.ts:56-92`. Local
  pipe methods `network.state`, `network.join`, `network.leave`, `network.adopt` (Desktop hands over a finished sign-in). No local pipe method takes a
  remote target, so the local secret never lets a terminal act as its owner on another machine.
- **B1.2 Access check.** Files: `access/{access-check,snapshot-store}.ts`. Implements K2 exactly. Red, table-driven: every action × owner client,
  owner agent, viewer, controller, control-start, removed person, stale snapshot at 61 s, remote access off. 'a lower snapshot revision
  is refused'.
- **B1.3 Files refused to others.** Files: `packages/workspace/network/fs-deny.ts`. Add `.npmrc`, `.netrc`, `.pypirc`, `*.pem`, `*.key`, `.aws`, `.azure`,
  `.kube`, `.docker/config.json`, `.config/gcloud`, `.config/gh`, and Conduit's own data folder. Callers: Library never-served list
  (`apps/engine/library/never-served.ts`), workbench confinement (C4). Red: each new pattern, both path styles, both cases.
- **B1.4 Full control.** No limit follows Control. Red: 'an agent keeps its owner's reach while someone else types'; 'the person who was given Control gains no directory entry or path of their own'.

#### Slice B2: Sessions over the relay
**Check:** `npx vitest run apps/engine/network/session` and `npm run e2e:remote -- sessions-remote`: attach, type, take and give control,
size follows the controller, machine drops and returns.
- **B2.1 Heartbeat.** Files: `session/heartbeat.ts` from `cloud-engine.ts` `directory()`. All harnesses, not only Claude and Codex; no 512 cap, paged
  instead; names cleaned as today. Red: 'a session name is never taken from a prompt'.
- **B2.2 Remote terminal and control.** Files: `session/{terminal,control}.ts` from `cloud-terminal.ts:155`. Requests lapse at 30 s; a disconnected
  controller loses control at 30 s; the owner always wins. Red: 'typing by a watcher is refused by the engine, not only the client';
  'unsent keys are not replayed after a reconnect'. Throughput: 20 MB of output reaches the client at 5 MB/s or more on loopback; if it
  doesn't, stop and report before changing the envelope.
- **B2.3 Start and stop.** Files: `session/launch.ts` from `cloud-launch.ts:97`, `cloud-native-launch.ts:63`. Folder checked by the workbench's `openFolder`.
  Red: 'a retried start makes one session'; 'unknown outcome reports checking'.
- **B2.0 Accept and dispatch.** Files: `session/{accept,dispatch}.ts`, per K4. Red: 'a principal that isn't the certificate's person is refused'; 'lowering Control to View stops
  typing on an open terminal within 5 seconds'; 'folder calls from someone who can't start agents are refused'.
- **B2.6 Machine settings.** Rename, Remote access and start with the machine (Core §2.7.1), and `engine-activity` for control changes and sessions started by others.
- **B2.4 Localhost.** Files: `session/localhost.ts`. Loopback addresses only, Control level, HTTP and WebSocket framing from K4. Red: 'a LAN address is refused'.
- **B2.5 Swap the inside of `startTwoEngines`** to the cloud harness.

#### Slice B3: Agents together
**Check:** `npx vitest run apps/engine/network/tasks apps/engine/conduit-mcp` and `npm run e2e:remote -- tasks-across-machines`: the four
agent scenarios of Network core §7.
- **B3.1 Tasks.** Files: `tasks/{task-store,chain}.ts`. Makes: `createTaskStore(db): { give(from, to, parent): Result<Task>, finish(id, by), cancel(id, by),
  active(session) }`. Red: `would_loop`, `chain_too_long` at 9, `task_required`; 'two agents lead each other on different tasks'.
- **B3.2 One routed path.** Files: `apps/engine/conduit-mcp/remote-routing.ts:120`, `apps/engine/mcp/cloud-tools.ts:115`, `apps/engine/network/calls.ts` →
  `tasks/calls.ts`. `NetworkPort` keeps `call` and `resolve`, loses guest and peer-minor members. Callers: `conduit-mcp/{host,control-tools,tools}.ts`,
  `requests/remote-requests.ts`. Delete `connect_machine` and `disconnect_machine` from `machine-tools.ts`, `machine-errors.ts` and the profile lists.
- **B3.3 Messages, requests, space sync, attention.** Files: `tasks/{messages,requests}.ts`, `session/{spaces,attention}.ts` from the modules named in Starting
  point. Red: 'a worker's lead is told once when its machine goes and once
  when it returns'; 'same-named spaces of mine are one space'.
- **B3.5 After someone leaves.** Sessions they started stay running, stop accepting them, and ask **Keep** or **Stop** in Needs you. Red: 'a removed person's session
  raises one request'.
- **B3.4 Outbox.** Files: `mail/outbox.ts` from `cloud-outbox.ts:153`. Red: 'a report whose lead ended reaches its person'.

#### Slice B4: Links end (after S3, T1, C1, C2)
**Check:** `node tools/verification/link-remnants.mjs --scope engine` and `npm run e2e:remote -- links-replaced`
- **B4.1 Migration.** Files: `migration/{read-links,replace-links}.ts`. Order in Migration below. Red: 'a stop between any two steps ends in the same
  state'; 'agents on a formerly linked machine keep running'.
- **B4.2 Delete** the paths in Starting point, their tests, `apps/engine/lifecycle/link-stdio-bridge.ts`, the link endpoint record
  (`apps/engine/lifecycle/server-secret.ts`), `packages/workspace/network/{addresses,guest-invite,host-port,pairing-code,pairing-words}.ts`, the 27
  `net-*` scenarios, `web-tabs/guest-links-ui`, `agent-permissions/permissions-remote-ui`, `conduit-cloud-network`, `test/e2e/fixtures/{fake-ssh,fake-mutual-ssh,visual-guest-peer}.cjs`. Before deleting a scenario, name the new one that
  covers its behavior in the lane report. `net-idle`-style cost checks move to `sessions-remote`.

### Lane C: Engine workbench

#### Slice C1: Files and folders
**Check:** `npx vitest run apps/engine/workbench/folders apps/engine/workbench/files` and `npm run e2e:remote -- explorer file-integrity-rename reveal`
with Desktop on the new path.
- **C1.1 Folder service (red first).** Files: create `apps/engine/workbench/folders/{folder-service,list-folders,search-folders,recent-folders}.ts`. The old
  `apps/engine/network/remote-operations/folder-list.ts` stays until B4 because lane B's `index.ts:89` imports it. Makes: `createFolderService(io): (who: Principal | 'local') =>
  FolderCalls`. Red, before any code: 'one child that never answers does not hold the list'; 'a child that fails with EIO is listed as
  denied'; 'each failure has its own error'; 'a folder refused to another person is listed as blocked, and is ok for the owner's own client'. Then: 1,000 folders under 300 ms with a 5 ms stat; Windows drives
  and `/` as roots; symlink to a folder, to a file and to itself; names with spaces, Arabic, Japanese and a backslash on POSIX; search stops within
  50 ms of cancel; create refuses `a/b`, `..`, an existing name. A parallel cap of 32 is asserted.
  Listing runs in a child process that is ended when it doesn't answer, because a dead mount would otherwise hold one of the engine's four file threads. Access is
  tested by opening the folder: one without permissions passes `stat`. Red: 'four dead mounts don't delay a file read'.
- **C1.2 File work (port).** Files: `apps/desktop/main/files/**` → `apps/engine/workbench/files/**` except `folder-picker.ts`; `ipcMain` handlers at
  `main.ts:5399,5433,5462,5469,5478` become calls through `ClientSession.calls`.
- **C1.3 Read, watch and save.** Compare-before-write stays (`WriteOptions.expected`). Large files go in chunks. Red: 'a remote save over a changed file returns
  conflict'.

#### Slice C2: Git, search, index
**Check:** `npx vitest run apps/engine/workbench/git apps/engine/workbench/search` and `npm run e2e:remote -- changes-multi-repo branch-switch git-history`
- **C2.1 Git (port).** Files: `apps/desktop/main/source-control/**` and the `git:*`, `changes:*`, `repo:*`, `review:*` cases of `main.ts:3029-5251` →
  `apps/engine/workbench/git/**`.
- **C2.2 Search and index (port).** Files: `apps/desktop/main/workbench/**` → `apps/engine/workbench/search/**`. Results stream over an `events` channel; a new query
  cancels the last. Red: 'a closed client stops its search and its watchers'.

#### Slice C3: Language, documents, previews
**Check:** `npx vitest run apps/engine/workbench/{lsp,documents,preview}` and `npm run e2e:remote -- goto-index lsp-trust-multi preview-origin preview-transport`
- **C3.1 Language servers (port).** Files: `apps/desktop/main/lsp/**` → `workbench/lsp/**`; the trust file moves with it, same format. Trust is the machine
  owner's to give; others see "Restricted".
- **C3.2 Previews.** Files: split `apps/desktop/main/preview-protocol.ts` into `workbench/preview/confine.ts` (tokens, root checks, both kept as they are) and
  the Electron handler. Remote and browser previews load from an origin for each root (wildcard host) that carries no sign-in, served from the client's
  sealed channel by a service worker in T2. Security change under ADR 0005: needs its own review. Red: 'a token for one root can't read another';
  '`..` and symlinks out are refused'.
- **C3.3 Plans, boards, documents (port).** Files: `apps/desktop/main/documents/**`.

#### Slice C4: One host for every client, small Desktop main
**Check:** `npx vitest run apps/engine/workbench apps/desktop/main` and `npm run e2e:remote -- --affected`; `apps/desktop/main/main.ts` holds no case whose
owner is `engine`.
- **C4.1 Client sessions.** Files: `apps/engine/workbench/{host,module}.ts`. Makes: `createWorkbenchHost(deps): WorkbenchHost`. One session for each window or
  remote client with its own subscriptions, grants and limits. `files: 'filtered'` applies `isDenied` to lexical and real paths. Red: 'two
  windows get only their own replies'; 'every engine-owned message and call asks AccessCheck when the caller is not local'
  (loops over `HOST_RULES`); 'a viewer of one session receives nothing about another' (loops over `EMIT_RULES`).
- **C4.2 Desktop passthrough.** Files: `apps/desktop/main/main.ts:3029-5251,5355-5478,5550-5575`, `apps/desktop/preload/index.ts`. Shell messages stay; the rest
  go over the local pipe. Red: 'keystroke to echo does not get slower': local typing still skips the new path.
- **C4.3 Delete** `remote-files.ts`, `remote-panes.ts`, `machine-replies.ts`.

### Lane S: Shell

#### Slice S1: App bar and Dashboard frame
**Check:** `npm run e2e:remote -- app-bar view-switch needs-you-bell` and captures NT2_06, NT3_07, NT3_14, NT7_05 beside their references.
- **S1.1 App bar.** Visual. Files: `packages/client/shell/{app-bar,view-switch,location,update-icon,account-menu}.tsx` (Away, Settings, Sign out; there is no gear); delete `top-bar.tsx`. Keep `-webkit-app-region: no-drag`
  on every control and update `drag-region.test.ts`. Red: 'picking another agent changes only the location'.
- **S1.2 Needs you.** Visual. Files: `packages/client/attention/needs-you-list.tsx` from the panel. Lists Open and History; the count equals the open rows. Callers: `workbench-chrome-state.tsx`
  (`rightTab: 'needs'` goes), tray counts, the quit dialog. Red: 'it never opens by itself'.
- **S1.3 Navigation and frame.** Files: `packages/client/shell/{navigation,dashboard-frame,dashboard-header}.tsx`. One history for both views. Below 1024 px and on a phone
  per Network core §13 row 3. Makes `Navigation`, `SectionDef` host. Red: 'back returns to the same section, scroll and filter'; 'signed out, there is
  only Editor and no switch'.

#### Slice S2: Editor zones
**Check:** `npm run e2e:remote -- editor-zones session-bar right-rail` and captures NT3_01–NT3_06, NT3_08–NT3_11, NT6_03.
- **S2.1 Capture today's Editor first**, in every theme, from the integration branch. Later steps compare against it.
- **S2.2 Agent bar.** Visual. Files: `packages/client/sessions/agent-bar.tsx` from `session-bar.tsx`: permissions, control, timed messages, session menu as its own
  button; on a file tab, path and file actions. Red: '{person} has control' disables typing and says why.
- **S2.3 Right rail and bottom bar.** Visual. Files: `packages/client/shell/{right-pane,right-rail,bottom-bar}.tsx`; delete `status-bar.tsx`. Red: 'closing the panel leaves
  the rail'; 'the bottom bar has nothing to click'.
- **S2.4 Left pane.** Visual. Files: `packages/client/sessions/sidebar.tsx`: only Spaces, Agents, search, New agent. Settings and Links go.
- **S2.5 Phone key bar.** Files: `packages/client/terminal/key-bar.tsx`: Esc, Tab, Ctrl, arrows.

#### Slice S3: Remote sessions become ordinary sessions (after T1, C1, C2)
**Check:** `node tools/verification/link-remnants.mjs --scope client` and `npm run e2e:remote -- sessions-remote editor-zones`
- [ ] Remove `activeRemote`, `remoteRows` and the imports of `remote/` and `machines/` from the files S owns. The nine in `new-session/`, `settings/`,
      `permissions/` and `library/` are removed by F1 and F2 before this slice merges. Delete both folders,
      except `remote-folder-picker.tsx`, which F1.1 deletes. A remote session uses the local terminal, Files, Changes and editor components.
- [ ] Red: 'a remote file opens in the same editor component as a local one'.

### Lane T: Transport and web

#### Slice T1: Router
**Check:** `npx vitest run packages/client/host`
- **T1.1 Ids.** Files: `packages/client/host/{router,qualify-message}.ts`. Red: 'every message type round-trips through a machine prefix' (loops over `MESSAGE_IDS`);
  'local messages are the same object'; 'a Windows path keeps its drive'.
- **T1.2 Transport.** Files: `packages/client/host/{transport,remote-session}.ts`, `bridge.ts`. `bridge.ts` keeps its exports, so its 78 importers don't change. Access loss closes
  the machine's sessions with "You no longer have access". Red: 'a revoke event closes open views and rejects pending calls'; an offline machine
  gives `offline` to `FolderCalls` at once, and a silent one `timeout` at 10 s.

#### Slice T2: Browser host and web entry
**Check:** `npm run verify:network:client` and `npm run e2e:remote -- web-first-run`: sign in with the test provider in headless Chromium, open a session on a real
engine, type, edit a file, see the diff.
- **T2.1 Keys and peer.** Files: `packages/client/host/{browser-host,browser-keys,network-store}.ts`. Red: 'the private key can't be exported'; 'clearing site data
  makes a new device, not an error'.
- **T2.2 Web entry.** Files: replace `apps/web/**` with `index.html`, `index.tsx`, `preview-worker.ts`. Content security policy as strict as
  `tools/build/esbuild.mjs:103` plus Monaco's workers and the relay origin. No inline script. Nothing that differs from Desktop except `ShellCapabilities`.
- **T2.4 Localhost and previews.** The service worker answers preview and localhost hosts from the K4 channels; Desktop uses its own handler for the same messages. Red: 'a
  remote dev server loads with its WebSocket'; 'a preview page can't read another root or the client's origin'.
- **T2.5 Browser notifications**, off until the person turns them on, with no session content.
- **T2.3 Weight.** Monaco, PDF, diagrams and terminal load when first used. First Dashboard paint ships under 400 kB compressed.

#### Slice T3: Desktop on the network
**Check:** `npm run e2e:remote -- desktop-sign-in desktop-sign-out`
- Files: `apps/desktop/main/network/{index,desktop-keys,sign-in,protocol-link}.ts`. `conduit://` is registered in the installers (G3) and at start. Hand-back also
  works by typed code. Where `safeStorage` has no system keyring, Desktop says so and asks for sign-in at each start.
- Signing out offers to remove this computer too, unticked.
- Red: 'a second `conduit://` link does nothing'; 'cancel after closing the browser leaves nothing joined'; 'signed out, no network request is made'.

#### Slice T4: The same actions in both clients
**Check:** `npm run e2e:remote -- action-parity`
- [ ] Generate `test/fixtures/action-inventory.json`. The scenario runs each action in Electron and in Chromium and compares effect, or presence plus the stated
      reason. Allowed gaps are exactly Network core §6: tray, global shortcut, start with computer, system notifications, web tabs. A new entry
      in the allowed list needs the owner.

### Lane F1: Agents, machines, sign-in

#### Slice F1.1: Folder browser and New agent
**Check:** `npm run e2e:remote -- folder-browser` (the red scenario of 0.1) and captures NT3_12, NT3_13, NT3_15, NT6_05.
- **Component.** Visual. Files: create `packages/client/folder-browser/{folder-browser,folder-places,folder-path,use-folder-listing}.tsx`, `folder-browser.css`,
  `folder-browser-strings.ts`; delete `remote-folder-picker.tsx` with its test and story. Makes: `FolderBrowser({ calls, machine, hidden, onHiddenChange, onChoose,
  onBack })`. Consumes `FolderCalls`.
- **Dialog.** Files: `packages/client/new-session/{new-session-modal,new-session-folders,new-session-machine}.tsx`, plus **Add folder** on a remote session, which only the machine's owner gets, after "Everyone with
  access to this session can see this folder". The browser replaces the
  dialog's content; Back restores every field. On this computer in Desktop, the system dialog stays (`ShellCapabilities.systemPicker`).
- Red, by component test: 'click selects, double-click opens'; 'Backspace goes up after a mouse click' (keys sent to the page, not to an element); 'after a failure the last list and path stay'; 'offline dims and recovers without a click';
  'details arriving later never move a row'; 'changing machine resets the folder'; 'in a browser, `/`, `~` or the edit icon opens the path as text; Ctrl/Cmd+L does it in Desktop'. By scenario, with real mouse and keyboard: browse,
  select, open, up, type a path, paste a path, hidden, new folder, start, and assert the agent's working directory on the second engine; then offline,
  no permission, gone and timed out; a symlink; a name with spaces and one in Japanese. Windows roots run on the Windows runner.

#### Slice F1.2: Sign-in, account, links replaced
**Check:** `npm run e2e:remote -- web-first-run passkey account-devices links-replaced` and captures NT0_02–NT0_06, NT1_04, NT7_01–NT7_03.
- Files: `packages/client/pages/{sign-in,continue-as,connect,account,links-replaced}.tsx`, `packages/client/settings/**` (Links and Library pages go, Account is its first section, the machine
  picker reads the directory). Passkeys use Chromium's virtual authenticator.

#### Slice F1.3: Agents and spaces
**Check:** `npm run e2e:remote -- dashboard-agents dashboard-space` and captures NT2_01–NT2_04, NT2_07, NT6_01, NT6_02.
- Files: `packages/client/dashboard/agents/{section,agent-list,space-page,filters,new-space}.tsx`. Virtual rows are direct keyed children. Red: 'a session on another
  machine sits under the agent that opened it'; '500 sessions filter under 100 ms'; 'a shared space appears once'.

#### Slice F1.4: Machines
**Check:** `npm run e2e:remote -- add-machine machine-page` and captures NT1_02, NT1_03, NT1_05, NT1_06.
- Files: `packages/client/dashboard/machines/{section,machine-card,machine-page,add-machine}.tsx`. **Sign in** and **Install** open a terminal with the command filled in, not
  run. Red: 'a locked machine shows its name and owner and nothing else'.

### Lane F2: People and Library

#### Slice F2.1: People and sharing
**Check:** `npm run e2e:remote -- invite-and-share roles remove-person` and captures NT2_05, NT4_02–NT4_06, NT4_08–NT4_11.
- Files: `packages/client/dashboard/people/{section,everyone,person-page,roles,activity}.tsx`, `packages/client/sharing/{share-dialog,invite-dialog,invite-page,confirm-control}.tsx`,
  `network-settings.tsx` (a page in Settings). The Control confirmation uses the spec's sentence. Also **Bring a machine** after joining, **Ask for access** on a locked machine, and Network
  settings with hand over and delete. Red: 'a level above the role's highest is
  disabled with the reason'; 'a stale role save shows the newer version'.

#### Slice F2.2: Library
**Check:** `npm run e2e:remote -- library-propose-approve library-folder library-settings-apply` and captures NT5_01–NT5_09, NT6_04.
- Files: `packages/client/dashboard/library/{section,browse,item,access,add-folder,changes,review,history,machines,friction}.tsx`; delete `packages/client/library/library-settings.tsx`.
  Review reuses the diff components. Content is text, never rendered as HTML with scripts. Red: 'approve sends the digest of what is on screen'.

### Lane D: Library

#### Slice D1: Cloud Library
**Check:** `npx vitest run apps/cloud/library test/integration/cloud/network-library.test.ts`
- **D1.1 Versions and changes.** Files: `apps/cloud/library/{module,git,changes,versions}.ts` from `library-git.ts`, `library-service.ts:136`. 1 MB per file, 16 MB per change, 500 MB per
  Library; binary files allowed. Red: 'two approvals at once: one wins, the other is out of date only if files overlap'.
- **D1.2 Passkey approval.** Files: `library/approval.ts`. Uses `ctx.verifyPasskey`. Red: 'an assertion for another digest, base or change is refused'; 'an engine token
  can't approve'. Then remove the approval key and `Checkpoint` from `packages/protocol/revision.ts`.
- **D1.3 Collections, readers, spaces, erase.** Files: `library/{collections,erase}.ts`. Erase rewrites history, runs Git garbage collection and leaves a marker. Red: 'an
  erased blob is not in the object store or in the next backup'; 'a denied collection's name never appears in an answer';
  'an item given to a space is readable by agents in that space and no others'; 'restore makes a change to review, then a new version'.

#### Slice D2: Engine reader and folders
**Check:** `npx vitest run apps/engine/library`
- **D2.1 Sealed copy.** Files: `apps/engine/library/{mirror,reader}.ts` from `verified-mirror.ts`, `cloud-sync.ts`. New version in under 10 s; opens for 7 days without contact. Red: 'a
  failed integrity check keeps the last good copy and says so'.
- **D2.2 Connected folders.** Files: `library/connected-folders.ts`, with `watchDir`. One pending change for each folder. Red: 'a deleted folder makes one change that
  removes its files and applies nothing'; 'Conduit never commits in that folder'; 'an approved change is written back to the folder'; 'a file changed on both
  sides shows a conflict and overwrites nothing'.
- **D2.3 Never added.** Files: `library/{never-served,secret-patterns}.ts`. Runs on the machine before upload and again in the Cloud. Red: 'a key inside a proposed file
  blocks the change and names the file'.
- **D2.4 Tools.** `browse_library`, `search_library`, `read_library`, `submit_library_proposal`, `record_friction` against the schemas in slice 0. Red: 'a person can't widen their
  reading with an agent role on their own machine'.

#### Slice D3: Agent settings
**Check:** `npx vitest run apps/engine/library/apply` and `npm run e2e:remote -- library-settings-apply`
- Files: `apps/engine/library/apply/{materializer,plan,confirm}.ts` from `materializer.ts:385`, `harness-settings.ts`. Off until the owner of the machine turns it on after a preview. A version
  that touches a hook, MCP server, permission or command waits. Red: 'a remote person can't turn it on'; 'my own lines survive removal'; 'a line of Conduit's part edited by hand stops applying and
  says so';
  'a stop halfway finishes or undoes on restart'.

#### Slice D4: Friction and today's folders
**Check:** `npx vitest run apps/cloud/library/friction.test.ts apps/engine/library/folder-import.test.ts`
- Files: `apps/cloud/library/friction.ts`, `apps/engine/library/folder-import.ts`. Folders in Settings › Library keep working on that machine until added; adding carries over collections and
  agent roles. Red: 'signed out, the folders are still readable by local agents'.

### Lane G: Conduit Lite and deployment (own Codex session)

#### Slice G1: Install and command
**Check:** `npm run verify:network:deployment` and, in a clean container with no Conduit, the installer against the test cloud.
- Files: `tools/installer/{install.sh,install.ps1}`, `apps/engine/cli/{main,login,status,logout}.ts`, `tools/build/build-lite.mjs` (lead adds the script entry). Downloads by exact version and SHA-256. Installs for the current
  user. `conduit login`, `logout`, `status` only.
- Red: 'an unsupported system stops before writing anything'; 'a wrong hash installs nothing'; 'a second run takes over the running engine and its
  sessions'; 'a stop during the switch leaves the old engine working'.

#### Slice G2: Start at boot, update
**Check:** on each system's CI runner: install, restart the service, and see the same session.
- Files: `apps/engine/cli/{service-linux,service-macos,service-windows,update}.ts`. Linux: a user systemd unit, plus the one `loginctl enable-linger` command when it isn't on.
  macOS and Windows: Decision 6. `machines.update` keeps running agents, as Desktop updates do.
  On a Full machine it goes through Desktop's updater, because an engine newer than Desktop shuts Desktop out (`server-lifecycle.ts:356`). Lite and Desktop use one data
  folder. Red: 'an engine update never leaves Desktop without local work'.

#### Slice G3: Deployment and packaging
**Check:** `npm run verify:network:deployment`: build the image, start it locally, back up, destroy, restore, sign in again.
- Files: `apps/cloud/deploy/**`, `apps/desktop/packaging/{electron-builder.json,installer.nsh,linux/**}` (register `conduit://`), `.github/workflows/**`. Two web origins: the client, and previews with no cookies.
  Delete `tools/deployment/network-enroll-engine.mjs`. Nothing here starts the VM.

### Slice L1: Remove what nobody uses (lead, serial, after B4 and S3)
**Check:** `node tools/verification/link-remnants.mjs` with no scope, `npm run verify`
- [ ] Delete `packages/protocol/{key-envelope,trust}.ts` (`parseTrustJson` moves to `packages/protocol/strict-json.ts`), the borrowed-browser code in
      `packages/protocol/wire.ts:291-407`, `tools/owner/`, and the old
      `tools/verification/network-{owner,temporary}-proof*` and owner-key checks. Point `test:compatibility` at the K fixtures.
- [ ] Delete `packages/workspace/contracts/{link-protocol,ssh-link,network-state,remote-principal}.ts`, their messages in `packages/workspace/protocol.ts:710-772,1662-1689` and methods in
      `packages/workspace/contracts/server-protocol.ts:576-717`; raise `SERVER_PROTOCOL_GENERATION` (`:85`). Move the few types still used
      (`AttachmentSnapshot` users in `packages/workspace/conduit-mcp/`) to their owner.
- [ ] Rewrite `docs/architecture/05-links.md` as `05-network.md`, and the lines in `README.md`, `06-workbench.md`, `07-renderer.md`, `CLAUDE.md`. Update the agents' guide. Changelog.

### Slice L2: Prove the whole (lead, serial, last)
**Check:** everything in Verification, "Once at the end".
- [ ] Zero `pending` scenes. Every capture in the screens ledger beside its reference. Owner sign-off recorded.
- [ ] Marker run: a random string put in a terminal, a file, a message and a folder name is not found by `content-marker-scan.mjs`.
- [ ] The owner completes the first two scenarios of Network core §7 on their own machines and phone.

## Migration for people on linked machines today

Runs in the engine at its first start on this version (B4.1), in this order. Each step can be repeated.

1. Read `<userData>/network/{links,guest-links,outbox}.json`. A file that can't be parsed is kept beside its name with `.unreadable` and named in
   the notice.
2. Write `<userData>/network/links-replaced.json` with a file sync: for each of my machines its name and system; for each person their name; undelivered
   messages with recipient and text; dismissed or connected state. No keys, addresses or tokens.
3. Remove link records, invites, pairing state, the owner key, the link endpoint record, and the settings `networkBindHost`,
   `networkBindPort` and `sidebarLinksView`. Close the listener. Agent rules that name a linked machine are removed and listed in the notice.
4. Show the notice once. It stays in Machines until each machine is connected or dismissed. Signed out, it offers **Sign in**.

| What a person has | What happens |
|---|---|
| Agents running on a linked machine | They keep running under that machine's own engine. Nothing is sent to it |
| That machine's engine | The install command takes it over with its sessions (G1). If it has Desktop, signing in there is enough |
| Same-named spaces | Joined again once both machines are in the network. Order and names come from the local copy |
| Undelivered messages | Shown in the notice to copy or send again. Never resent by themselves |
| People with access | Their access ends. **Invite** opens the invite dialog with their name |
| Folders in Settings › Library | Keep working on that machine until added (D4) |
| Theme, shortcuts, other settings, role profiles | Unchanged |
| An older Desktop linked to an updated one | Its link shows as offline. No message can be sent to an old version, so the changelog says to update both |
| Data from a `network/build` trial | Not migrated. That build was never released; only the disposable proof used it |

Downgrading after step 3 loses the links; the release notes say so before the update.

## Without the owner

Every lane can finish its slices against local stand-ins. The release can't happen without the first five rows.

| Needed | Blocks | Stand-in until then |
|---|---|---|
| Web address, and a wildcard one for previews | Production cookies, passkeys, `conduit login`, installer address | `https://localhost` with a test certificate; the address is one setting, never a literal in code |
| GitHub and Google app registrations | Real sign-in | `startTestProvider()`. One manual run with real registrations before release |
| Email sender and support address | Sign-in notices, emailed invites, account recovery text | `startMailSink()` |
| Cloud cost approval | Any deployment. **The VM stays off** | All tests run the Cloud as a local process. Earlier estimate for one e2-micro with 10 GB: USD 3.65 to 11 a month before traffic. It was made for one owner and a small relay; price it again for the limits in A3.1, plus backups and email, before asking |
| Signing: macOS notarization, Windows certificate | Download without warnings, for Desktop and Lite | Unsigned builds in CI; hash checks still run |
| A phone and a real second computer | The real-use check in L2 | 390 px headless captures and touch events |
| Approved boards for screens that have none | The screens listed under SURFACES | The builder stops at that screen, as the specs' design gate says, and does the rest |

## SURFACES

References: `docs/design/reference/network/<id>.png`. The scene in `network-scenes.mjs` has the same id. All are 1440 × 900 except phone (390 × 844) and
NT3_15 (1440 × 1300). Titles are from the canvas on 2026-12-22.

| Id | Screen and state | Spec area | Built in | Scene |
|---|---|---|---|---|
| NT0_02 | Sign in on the web: three choices, nothing to type | Core §2.1–2.2 | F1.2 | `NT0_02` |
| NT0_03 | First time in: two ways to add a machine | Core §2.1–2.2 | F1.2 | `NT0_03` |
| NT0_04 | Desktop before signing in: local agents work as today | Core §2.1–2.2 | F1.2 | `NT0_04` |
| NT0_05 | Sign in opens the browser. Already signed in there: one button | Core §2.1–2.2 | F1.2 | `NT0_05` |
| NT0_06 | Back in Desktop: signed in, and this computer is in the network | Core §2.1–2.2 | F1.2 | `NT0_06` |
| NT1_02 | Add machine: one command | Core §2.3 | F1.4 | `NT1_02` |
| NT1_03 | On the machine: a link and a code, then done | Core §2.3 | F1.4 | `NT1_03` |
| NT1_04 | Confirm on your phone | Core §2.3 | F1.2 | `NT1_04` |
| NT1_05 | Its page: see which agent programs are ready, and fix the rest here | Core §2.3 | F1.4 | `NT1_05` |
| NT1_06 | Machines: a card each, with the agents running there | Core §2.3 | F1.4 | `NT1_06` |
| NT2_01 | Agents: every agent, grouped by space | Core §2.4 | F1.3 | `NT2_01` |
| NT2_02 | A space: its agents beside its Library and people | Core §2.4 | F1.3 | `NT2_02` |
| NT2_03 | Filter, from the icon in the header. Search and view work the same way | Core §2.4 | F1.3 | `NT2_03` |
| NT2_04 | Make a space | Core §2.4 | F1.3 | `NT2_04` |
| NT2_05 | Share a space: people can view, not control | People §2.3 | F2.1 | `NT2_05` |
| NT2_06 | Needs you opens under the bell: agents, people and Library changes in one place | Core §2.4 | S1 | `NT2_06` |
| NT2_07 | A machine goes offline: said once, nothing disappears | Core §2.4 | F1.3 | `NT2_07` |
| NT3_01 | Open an agent and you’re in the Editor: everything Conduit has today, in the browser | Core §2.5 | S2 | `NT3_01` |
| NT3_02 | A file: opens in a tab beside the terminal, and can be split | Core §2.5 | S2 | `NT3_02` |
| NT3_03 | Changes: branch, staged and unstaged files | Core §2.5 | S2 | `NT3_03` |
| NT3_04 | Review: read, stage or discard each change | Core §2.5 | S2 | `NT3_04` |
| NT3_05 | Git history | Core §2.5 | S2 | `NT3_05` |
| NT3_06 | Messages between agents and you, on every machine | Core §2.5 | S2 | `NT3_06` |
| NT3_07 | Needs you, in the Editor | Core §2.5 | S1 | `NT3_07` |
| NT3_08 | The same session in Desktop: only the window is different | Core §2.5 | S2 | `NT3_08` |
| NT3_09 | Watching Sam’s agent | Core §2.5 | S2 | `NT3_09` |
| NT3_10 | Someone asks for control | Core §2.5 | S2 | `NT3_10` |
| NT3_11 | The machine drops while you watch | Core §2.5 | S2 | `NT3_11` |
| NT3_12 | Start an agent anywhere | Core §2.5 | F1.1 | `NT3_12` |
| NT3_13 | Choose the folder, on any machine: Browse opens this in the same dialog | Core §2.5 | F1.1 | `NT3_13` |
| NT3_14 | In Desktop: an update downloading shows in the app bar | Core §2.5 | S1 | `NT3_14` |
| NT3_15 | When a folder can’t be opened, it says why and keeps your place | Core §2.5 | F1.1 | `NT3_15` |
| NT4_02 | People: pick someone, see both directions | People §2 | F2.1 | `NT4_02` |
| NT4_03 | Invite: a role, and what to share | People §2 | F2.1 | `NT4_03` |
| NT4_04 | What the invited person sees | People §2 | F2.1 | `NT4_04` |
| NT4_05 | Give someone more than the space gives: share one agent | People §2 | F2.1 | `NT4_05` |
| NT4_06 | Giving control says what it really means | People §2 | F2.1 | `NT4_06` |
| NT4_08 | Roles | People §2 | F2.1 | `NT4_08` |
| NT4_09 | Make your own role | People §2 | F2.1 | `NT4_09` |
| NT4_10 | Activity | People §2 | F2.1 | `NT4_10` |
| NT4_11 | Remove someone | People §2 | F2.1 | `NT4_11` |
| NT5_01 | Library: browse, read, and see who can use it | Library §2 | F2.2 | `NT5_01` |
| NT5_02 | Access is managed here, not in the space | Library §2 | F2.2 | `NT5_02` |
| NT5_03 | Add a folder you already have | Library §2 | F2.2 | `NT5_03` |
| NT5_04 | Changes waiting for a person | Library §2 | F2.2 | `NT5_04` |
| NT5_05 | Review what an agent suggested | Library §2 | F2.2 | `NT5_05` |
| NT5_06 | History: who approved what, and go back | Library §2 | F2.2 | `NT5_06` |
| NT5_07 | Which machines use it | Library §2 | F2.2 | `NT5_07` |
| NT5_08 | Your own edits are never overwritten | Library §2 | F2.2 | `NT5_08` |
| NT5_09 | Friction: what went wrong | Library §2 | F2.2 | `NT5_09` |
| NT6_01 | Every agent, with your spaces along the top | Core §6, phone | F1.3 | `NT6_01` |
| NT6_02 | One space | Core §6, phone | F1.3 | `NT6_02` |
| NT6_03 | Open one to answer it, with a key bar | Core §6, phone | S2 | `NT6_03` |
| NT6_04 | Approve a Library change | Core §6, phone | F2.2 | `NT6_04` |
| NT6_05 | Choose a folder from your phone | Core §6, phone | F1.1 | `NT6_05` |
| NT7_01 | Your account: devices, sign-in, delete | Core §2.7–2.8 | F1.2 | `NT7_01` |
| NT7_02 | Sign out of Desktop | Core §2.7–2.8 | F1.2 | `NT7_02` |
| NT7_03 | Once, after the update | Core §2.7–2.8 | F1.2 | `NT7_03` |
| NT7_05 | Your menu: Away, Settings, sign out | Core §2.7–2.8 | S1 | `NT7_05` |
| NT0_07 | Continue page | Core §2.1 | F1.2 | `NT0_07` |
| NT4_12 | Bring machines | People §2 | F2.1 | `NT4_12` |
| NT4_13 | Invite expired | People §2 | F2.1 | `NT4_13` |
| NT4_14 | A machine you can’t use | People §2 | F2.1 | `NT4_14` |
| NT4_15 | Machine page without access | People §2 | F1.4 | `NT4_15` |
| NT5_10 | Library add menu | Library §2 | F2.2 | `NT5_10` |
| NT5_11 | Compare versions | Library §2 | F2.2 | `NT5_11` |
| NT5_12 | Erase a file | Library §2 | F2.2 | `NT5_12` |
| NT7_06 | Network settings | People §2 | F2.1 | `NT7_06` |
| NT7_07 | Hand over a network | People §2 | F2.1 | `NT7_07` |
| NT7_08 | Delete a network | People §2 | F2.1 | `NT7_08` |
| NT7_09 | Delete your account | Core §2.7–2.8 | F1.2 | `NT7_09` |

Other empty, loading and error states are built from the screen they belong to.

## Verification

Exit codes are read directly, never through a pipe.

**In a lane, for each task.** Watch the red test fail, make it pass, then run the lane's narrow gate from the lane map, plus Biome and the type check on what
changed (`npm run verify:quick`). A slice that names a scenario runs that one scenario by name.

**At each merge, by the lead.**
1. Review by the other harness against the slice and the spec. Verdict on the exact tree.
2. Merge that tree. Run `npm run check:boundaries`, `npm run typecheck`, the narrow gates of every lane whose contracts it touches, and
   `npm run e2e:remote -- <the scenarios the slice names>`.
3. For a visual slice, open each capture beside its reference in all themes and at 1440, 1024 and 390 px. Differences are fixed in the lane or put to the
   owner, never waved through.
4. The lane removes its worktree. Rerun only what failed.

**After each group of merges that completes a dependency row.** `npm run verify` once and one `npm run e2e:remote -- --affected`. Remote full runs never overlap.

**Once at the end (L2).**
1. `npm run verify` on the release tree, then one `npm run e2e:remote -- --full` on the same commit, on Linux and Windows. Signed macOS smoke in CI.
2. The packaged Desktop and the Lite installer, not the development build, through both Network core scenarios with two engines and the local Cloud.
3. The marker scan, the revocation test (under 5 seconds) and the cloud-lost test (under 60 seconds).
4. Speed: click to live terminal under 2 seconds at 50 ms; 500 sessions first rows under 1 second; 1,000 folders first names under 300 ms.
5. Keyboard only and 390 px, for every flow in the three specs' §2. Automated accessibility check on every scene.
6. The screens ledger, every scene in every theme beside its reference. The owner signs it.
7. An independent security review of sign-in, relay routing, access check, preview origin, localhost relay and installer.

A flaky scenario is a bug with an owner. It is not rerun until it is understood, and `test/e2e/quarantine.json` doesn't grow.

**Acceptance criteria to slices**

| Criterion | Proven in |
|---|---|
| Core: first sign-in, no input | A1, T2, F1.2 |
| Core: Desktop returns signed in; computer in other clients in 5 s | T3, A3 |
| Core: signed out, local work as before | T3, C4 |
| Core: a double press has one result | A1.3, B2.3, F1.2 |
| Core: live terminal in 2 s, nothing requested before | B2, T1, L2 |
| Core: same actions in both clients | T4 |
| Core: access ends in 5 s | A3, B1.2, T1.2 |
| Core: cloud lost, remote refused in 60 s | B1.2 |
| Core: `would_loop` | B3.1 |
| Core: nobody is asked for a key, address or path | F1.2, G1, `link-remnants` |
| Core: marker not found in the Cloud | L2 |
| Core: links gone | B4, S3, L1 |
| Core: keyboard, 390 px | each screen slice, L2 |
| Core: zones, app bar, Needs you, controls kept | S1, S2 |
| Core: connect code, control request, worker offline, 30-day return, remote access off | A1.3, B2.2, B3.3, A4.1, B1.2 |
| People: all 14, and every scenario | A2, A3, B1.2, B1.4, B2.6, B3.5, F2.1 |
| Library: all 15, and every scenario | D1–D4, F2.2 |
| Core: folder browser (§2.9), 300 ms, failures, right working directory | 0.1, C1.1, T1.2, F1.1 |

## Largest risks

1. **Control is full control** (owner, 2026-12-22): the warning before it is the only safeguard, so its scenario may never be skipped.
2. **The renderer move and CON-130.** 43 commits on the old layout touch `webview/app.tsx`, `styles.css` and `code-viewer.tsx`. Merging after the move means porting twice.
3. **`main.ts` and `app.tsx`** (6,397 and 6,840 lines) each have one owner for most of the build. C and S are the longest chains; no other lane should be started at their cost.
4. **Browser previews and web tabs** need a second origin and a service worker, which nothing in the tree proves yet. C3.2 and T2.2 build one end-to-end preview before either goes on.
5. **Boot start without administrator rights** isn't possible on macOS and Windows (Decision 6).
6. **Security work written quickly.** Sign-in, routing and access carry other people's machines. Their review is not optional or shortened.

## Deviation rule

If a task's assumption turns out wrong, because the piece it builds on doesn't fit or a locked signature doesn't match reality, the task **stops** and
fixing that piece becomes the work. Never a shim, a second copy, a special case, a widened type, a fallback, or an override in place of the source. The
report starts with the fix that keeps the locked decision. A contract change goes through the lead.

## Decisions Needed

1. Settled by the owner, 2026-12-22: Control is full control, with a warning and no limit. Nothing is switched off.
2. Settled by the lead: CON-130 is merged into the integration branch before task 0.3. `main` is not touched.
3. [high] Web addresses, GitHub and Google registrations, email sender, support address. Default taken: the stand-ins above.
4. [high] Running cost. Default taken: the VM stays off. The estimate is priced again at the A3.1 limits before asking.
9. Settled by the lead from the owner's "full control": an agent acts for the owner of the machine it runs on, whoever started it (People §2.4). Told to the owner.
5. Settled: the missing boards were drawn on 2026-12-22 (NT0_07, NT4_12–15, NT5_10–12, NT7_06–09).
6. [normal] Start at boot. Linux needs one `loginctl` command if lingering is off. macOS and Windows need one administrator command to run before login.
   Default taken: the installer starts the engine at login without rights, and prints the command that makes it start at boot.
7. [normal] macOS and Windows signing for Lite. Default taken: unsigned builds in CI, signed before release.
8. [normal] The previous security model kept working if the Cloud was compromised; this one doesn't (accepted in ADR 0008). Default taken: device certificates last 24 hours and
   every new device is announced.

#1 Coverage: fixed: added the folder browser criteria, the unticked sign-out choice and signed-out Editor after the specs were committed mid-draft
#2 Placeholder scan: ok
#3 Signature consistency: fixed: contracts renumbered K1 to K10 so C1 to C4 can only mean lane C's slices; folder limits set to the spec's
#4 Placement: fixed: remote-operations stays with lane B until B4, so lanes B and C never edit one folder
#5 Caller scan: fixed: old trust and envelope exports are deleted in L1, after A1, B1 and D1 stop using them
#6 Producer/consumer: ok
#7 Handoff arithmetic: ok

PLAN: docs/plans/2026-12-22-one-network.plan.md
TIER: FULL
SLICES: 35
GROUPS: 10
CLAIMS: packages/protocol/network/**, packages/protocol/{wire,peer,trust,contracts,key-envelope,reconnect}.ts, packages/test-support/network/**, packages/workspace/{protocol,settings}.ts, packages/workspace/contracts/**, apps/engine/conduit-mcp/tool-schemas.ts, apps/engine/{services,main,compose}.ts, apps/engine/compose/module.ts, apps/cloud/{module,main,relay,database}.ts, package.json files, package-lock.json, tsconfig*.json, .fallowrc.json, biome.json, tools/build/**, tools/verification/**, packages/client/{app.tsx,styles.css,bridge.ts,index.tsx}, packages/client/dashboard/sections.ts, packages/client/pages/pages.ts, apps/desktop/main/main.ts, apps/desktop/preload/index.ts, test/e2e/visual/{shoot,network-scenes}.mjs, test/repository/**, test/e2e/helpers/cloud-harness.mjs, CHANGELOG.md, docs/**
SCRIPT_CANDIDATES: 4
SURFACES: 71
