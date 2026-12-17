# Shared spaces and managing agents on linked machines — implementation plan (M2)
**Spec:** docs/specs/2026-12-16-linked-machines-as-one.md (§2.1(7–9), §2.2, §3, §4)  **Tier:** FULL
**Builds on:** docs/plans/2026-12-16-linked-machines-as-one.plan.md (M1, contracts C1 to C4, taken as written)
## Where the spec is wrong or thin about the code
Line numbers were read on `feat/linked-machines` at ee3ad859 to 8e62c271. M1 moves some of them; the symbol names are the anchor.
- **§2.1(9) says a rule may change "what the agent may do".** A space-scoped rule matches the *target* of a tool call, not the caller (`src/conduit-mcp/policy-profiles.ts:134-135`). Moving an agent into a space therefore changes mostly what *other* agents may do to it. The prompt names a rule only when the move lets an agent do more: an allow that starts, or a deny or ask that stops. A rule that gets stricter is not asked about.
- **§2.1(9) "as a local move does today" covers guests only**, and only an existing session (`server/network/guest-access.ts:287-317`, called only at `server/domain/index.ts:1849`). *Starting* an agent in a guest-shared space asks nothing today, locally either. Slice 2 adds both checks for local and remote.
- **§3 "a space record gains a stamp beside its local id"**: `parseProjects` keeps only `id`, `name`, `order` (`src/project-store.ts:18-48`), so an older build that rewrites `projects.json` drops the stamps. Nothing the owner can see is lost; see Scenarios, "older build".
- **§2.1(8) "folders are picked by browsing that machine"**: today's remote file service only answers inside the folders of an existing session (`server/network/fs-serve.ts`, `confineFsPath(frame.path, roots)`), and the dialog uses the native picker (`webview/components/new-session-folders.tsx`, `folder:pick`). A new folders-only request is needed.
- **`remote.open` can't carry a name, space or brief** (`src/contracts/link-protocol.ts:281`), and `drive.close` answers `unknown_session` for a stopped session. Both stay for older peers; new operations use a new frame.
- **§3(3) "records every change in Activity"**: Activity copies only the action, machine and handle (`server/mcp/activity-audit-sink.ts`), never what changed. Slice 3 adds a bounded `target`.
- **§2.2(8) "two synced spaces never merge after the first link"** is read with §2.2(7) "only new ones match by name": a space that no other machine has seen yet can still match by name. This is what makes the same name created on both at once one space.
## Goal
Spaces with the same name on my machines are one space that stays in sync, and an agent on a linked machine can be renamed, moved, relaunched, closed and started from here.
## Architecture
Each machine's own server stays the only writer of its `projects.json`. The file also holds each space's shared identity, a counter stamp and tombstones, so a delete and its tombstone land in one atomic write. Machines exchange their full set of space records; a pure, order-independent merge turns (my book, your records) into my next book. Local ids never change, so sessions, guest shares and permission rules keep pointing where they did. Managing a remote agent is one request and one answer over the link, executed by the same domain functions the local window uses.
## Data flow
```
SPACES
 window ─ projects.* ─► domain ─► ProjectStore (book) ─► projects.json (spaces + tombstones, one write)
                                       │ onChange
                                       ▼
            server/network/space-sync.ts ─ space.sync (full set) ─► every own ssh peer, minor >= 14
 peer ─ space.sync ─► space-sync.ts (trust, caps) ─► domain.spaces.apply ─► mergeSpaces ─► projects.json
                              ▲                                                  │ changed
                              └────────── sends to a peer whose last set differs ◄┘

ROWS     spaceId ─► monitor-publisher fills MonitorSession.space{sharedId,name} ─► remoteNode(row, spaces).projectId
MANAGE   window ─ remote:manage ─► C2 remote.agent ─► remote-agents.ts ─ agent.req (control) ─► linked machine
         domain ops ◄─ agent-serve.ts (inbound ssh only, audit) ─ agent.res (served) ─► window
```
## Settled decisions — do not re-litigate
- LM-D1, LM-D2, LM-D6. Order is per machine. A delete is confirmed with the machines, and any rules that stop, named (DN-3).
- `projects.json` stays version 1; every new key is optional. A bump would make an older build treat the file as `future` and refuse to write it (`src/project-store.ts:30`).
- A frame is always the **full set**. Absence never means deleted; only a tombstone does. A machine whose `projects.json` is unreadable, corrupt or newer sends nothing and applies nothing.
- One global counter per machine: a change takes `clock + 1`, where `clock` is the highest counter seen in any record. Order is `(n, by, name)`. No wall clock.
- `ids` is a set. A name match unions the two sets and neither id is retired below the cap of 16, so a third machine that knows either one still finds the space. Past the cap the smallest 16 stay, in the merge itself. The shown `sharedId` is the smallest.
- A machine runs one first exchange at a time. Two at once could join spaces that a third machine had split (Scenarios).
- A delete removes a space on a machine only if it covers every id that machine knows for it at that moment and is newer. A synced delete never loosens a rule.
- Merging never moves a session between two local spaces, so it can't widen access (spec §3 invariant 5). Adding or moving an agent isn't a change to the space record. It doesn't protect a space from a delete.
- Link minor **14** for everything here, released together; M3 takes 15. If Slice 3 ever ships alone, D4 takes 15 and M3 takes 16, because the parser drops a frame it doesn't know.
- Remote managing is not optimistic on the linked machine's side: its snapshot is the truth. The window overlays the pending value and drops it on failure.
- No request is queued or re-sent by itself. **Try again** reuses the same request id, and the serving side remembers work in progress and successes, never a refusal, so a start never runs twice and a retry can still succeed.
## Global constraints
- Read `CLAUDE.md` in full. Those that bite: WHY-only comments with one-line pointers to the spec or ADR; no `as any`, `@ts-ignore`, `!important` or swallowed errors; git only through `runGitBin`; virtualized rows are direct keyed children; unit tests never depend on `path`, `\`, drive-letter casing or `process.platform`.
- Executors are Codex sessions, one per group, each in its own git worktree, no model override, named ticket code plus a one- or two-word tag. Lanes launch no agents; if the lead launches any it passes an explicit non-Fable model.
- Lanes run only `flock /tmp/claude-1000/conduit-gate.lock npm run verify:quick` and named `npx vitest run <file>` (no lock). The lead runs `npm run verify` on the merged tree. Read exit codes directly, never through a pipe.
- E2E only with `npm run e2e:remote -- <names>` from a committed SHA; one `--full` at a time. No lane starts the app, a browser or any GUI; apps tested on this machine stay hidden (`--ozone-platform=headless`). Never kill a process by name; stop only what you started. Never touch a file outside the task's **Files**.
- Strings live in `webview/sidebar-strings.ts` and `webview/machines-strings.ts`. Muted words use `--text-dim`. Every UI change has an e2e with real mouse and keyboard that asserts visibility and position, and a scene in aero, aero-dark and neon. Only the lead edits `CHANGELOG.md`.
## Out of scope
Settings, rules, answering requests, the picker (M3). Guests. Pin, split, schedule, move-to-window, and moving a running agent between machines. Syncing space order, colours or boards. Editing folders, icon or pin of a remote agent.
## Contracts
The lead commits each block before that slice's lanes open: D1 is Task 1.1, D2 is Task 2.1, D3 is Task 3.1, D4 is Task 5.1.
### D1 — the space book (finished text: Task 1.1 commits it as written)
```ts
// src/types.ts        Project gains (optional: an older server sends none):
  sharedIds?: string[];            // sorted; [0] is the identity shown to other machines; absent until another machine has the space
  held?: { by: string };           // deleted elsewhere (by = the tombstone's machineId), kept here because a rule needs it; the window shows that machine's name, or "another machine"
// src/space-sync.ts   (new; pure; imports only src/types.ts and src/project-name.ts)
export interface SpaceStamp { n: number; by: string }                                 // by = machineId
export interface SpaceRecord { ids: string[]; name: string; stamp: SpaceStamp; deleted: boolean; fresh: boolean }   // deleted: name '' and fresh false
export interface StoredSpace extends Project { sharedIds: string[]; stamp: SpaceStamp; fresh: boolean; held?: { by: string } }
export interface SpaceTombstone { ids: string[]; stamp: SpaceStamp }   export interface SpaceBook { spaces: StoredSpace[]; tombstones: SpaceTombstone[]; peers: string[] }
/** The body of a `space.sync` frame. `first`: the sender hasn't merged a frame from you yet. */
export interface SpaceSyncBody { first: boolean; records: SpaceRecord[] }
export const SPACE_RECORDS_MAX = 500, SPACE_TOMBSTONES_MAX = 1000, SPACE_IDS_MAX = 16, SPACE_ID_CHARS = 64, SPACE_STAMP_JUMP_MAX = 1_000_000;
export const SPACE_NAME_UNITS = 80;   // UTF-16 units, as normalizeProjectName counts
export type SpaceChange = { kind: 'added' | 'renamed' | 'deleted' | 'matched' | 'held'; localId: string; name: string };
export interface MergeResult { book: SpaceBook; changes: SpaceChange[]; refused: { name: string; reason: 'stamp' | 'name' | 'capacity' }[] }
export interface MergeOptions { newLocalId(): string; mustKeep(localId: string): boolean; hash(s: string): string }   // hash: 1 to 64 printable characters (SHA-256 hex)
/** The name as it crosses a link: NFC, no control characters, spaces collapsed, cut to 80 units without splitting a pair, 'Untitled project' when empty. */
export function wireName(name: string): string;
export function clockOf(book: SpaceBook): number;   export function nextStamp(book: SpaceBook, by: string): SpaceStamp;
export function recordsOf(book: SpaceBook): SpaceRecord[];                            // first 500 spaces in local order without held ones, names through wireName, then tombstones
export function spaceDigest(records: readonly SpaceRecord[]): string;                 // order-free and without `fresh`, so two machines that agree give the same text
export function isSpaceSyncBody(v: unknown): v is SpaceSyncBody;                      // the parser's check; T3.1 only calls it
export function mergeSpaces(book: SpaceBook, from: string, frame: SpaceSyncBody, o: MergeOptions): MergeResult;   // T1.2
// src/project-store.ts, src/session-migration.ts   (T1.3)
// ProjectsLoad 'ok' becomes { kind: 'ok'; projects: ParsedSpace[]; tombstones: SpaceTombstone[]; peers: string[] };  ParsedSpace = Project & Partial<Pick<StoredSpace, 'sharedIds' | 'stamp' | 'fresh' | 'held'>>
export function bookOf(load: Pick<Extract<ProjectsLoad, { kind: 'ok' }>, 'projects' | 'tombstones' | 'peers'>, o: { machineId: string; newSharedId(): string }): { book: SpaceBook; filled: boolean };
export function serializeProjects(book: SpaceBook): string;                           // { version: 1, projects, tombstones, peers }
new ProjectStore(initial: SpaceBook, o: { newId(): string; newSharedId(): string; machineId(): string })   // book(), replaceBook(book) are new; replaceAll goes; the rest keep their signatures
// StartupModel: `projects` becomes `book: SpaceBook`;  buildStartupModel's input gains  machineId: string; newSharedId(): string
```
**Parser limits (`isSpaceSyncBody`).** Exact keys at every level. `first`, `deleted`, `fresh` are booleans. At most 500 live and 1000 deleted records. `ids`: 1 to 16 different strings, each 1 to 64 UTF-16 units. `n`: a safe integer >= 0. `by`: 1 to 64 units. `name`: 1 to 80 UTF-16 units when live, exactly '' when deleted. No string holds a control character. `deleted` with `fresh` is refused. Anything else is false and the whole frame is dropped, as for every frame.
`fresh` is true from creation until any peer's frame contains one of the ids. `peers` lists machines whose frame this one has merged; it survives unlinking. Before filling missing IDs in a version 1 file, keep the original at `projects.pre-ids.bak.json`. A stored space without the new keys gets one new random id, stamp `{ n: 0, by: self }`, `fresh: true`.
**Merge rules, in order.** "Beats" means a higher `(n, by, name)`, comparing names through `wireName`; on a full tie the local name stays, so a long local name is never cut on disk by its own echo.
1. `first` is `frame.first` or `from` not in `peers`; then `from` is added to `peers`. Refuse a record whose `n` exceeds `clock + SPACE_STAMP_JUMP_MAX`, is within that distance of `Number.MAX_SAFE_INTEGER`, or whose live name `normalizeProjectName` rejects. The rest of the frame still applies.
2. *Live records by id*, in the sender's order. Group live records connected by shared IDs, including connections through an existing local space's IDs. Apply each group in place of its first record, with the union of its IDs and its highest-stamped name by the same rule. A group is fresh if any record in it is fresh. A hit is a local space sharing any id; a held space is hit only by a record that no tombstone, here or in the frame, removes, and the hit clears `held`. The first hit in local order takes the winning name and stamp and the union of all ids, sorted, smallest 16. Two records that hit one local space both go into it. If one record hits several spaces, each further one keeps its own name, stamp, agents and local id, and its ids become the single id `hash(union joined by '\n')`, with `'\n' + i` added from the second on; both machines compute the same.
3. *Tombstones, before any name matching.* An incoming one with exactly the ids of a stored one keeps the higher stamp; any other is stored beside it. Overlapping tombstones are never joined. Then **settle**: a tombstone with a higher `(n, by)` that holds every id of a live space removes it, or marks it `held` when `mustKeep` is true (the tombstone stays; a repeat changes and records nothing). Otherwise the space stays. Only live spaces advertised by this machine can take IDs out of a tombstone; an empty tombstone goes.
4. *Remaining live records by name.* Skip one that a stored tombstone removes. Recheck for an ID hit after splits before matching by name. Otherwise it may match a local space by `wireName` without case, in local order, if `first`, the record's `fresh` or the local `fresh` is true, and the space isn't held, wasn't hit or matched already, wasn't added by this frame, and shares no id with a tombstone in this frame. Ids union as in 2. With no match it is added last with a new local id, unless the local book already has 500 spaces. Report capacity once per frame. A tombstone never matches by name.
5. Every space hit, matched, or added from a peer is no longer `fresh`. Settle again. Over 1000 tombstones, the lowest stamps go first.
### D2 — widening access
```ts
// src/placement.ts  (new)
export interface SpaceRuleChange { key: string; tool: ToolName; effect: 'allow_starts' | 'limit_stops' }   // only changes that widen; key: stable hash of the exception or grant
export interface PlacementConfirm { guests: string[]; rules: string[] }                        // linkIds, rule keys
// src/protocol.ts
export type ProjectMoveRefusal =
  | { reason: 'needs_confirmation'; gains: MoveAccessGain[]; rules: SpaceRuleChange[] }
  | { reason: 'links-unavailable'; message: string };
  // 'session:setProject' gains confirmedRules?: string[];  'openRepo' gains confirm?: PlacementConfirm
  // 'openRepo:result' gains refusal?: ProjectMoveRefusal
// src/contracts/server-protocol.ts   SessionMutation setProject gains confirmedRules?: string[];  'sessions.create' params gain confirm?: PlacementConfirm
// server/domain/index.ts  DomainDeps: projectMoveRefusal is replaced by
placementRefusal(sessionId: string | null, spaceId: string | null, confirm: PlacementConfirm): ProjectMoveRefusal | null;   // null session = a start; null space = No space
// guest-access.ts:  startGains(spaceId: string): MoveAccessGain[] | null (null: guest file unreadable)      policy-service.ts:  spaceRuleChanges(from: string | null, to: string | null): SpaceRuleChange[] | null (null: policy fails closed)
```
`sessions.create` keeps its success shape `{ sessionId, droppedRoots? }` and adds `{ refusal: ProjectMoveRefusal }` for placement refusals when the request includes `confirm`. A legacy caller without `confirm` receives an RPC error when placement cannot proceed. The MCP path inherits membership through its separate create call, and server-to-server calls also check for a refusal before starting.
`projects.deletePreview { id } → { rules: SpaceRuleChange[] }` (C2, and `project:deletePreview` with its result in `src/protocol.ts`) gives the delete dialog the rules that would stop. An absent `confirmedRules` from an older app counts as `[]`. A start made by an agent (`open_session`) inherits its caller's space as today and isn't asked about: the caller is already in that space.
### D3 — sync on the wire (link minor 14)
```ts
// src/contracts/link-protocol.ts
export const LINK_PROTOCOL = { major: 1, minor: 14 } as const;   export const SPACE_SYNC_MIN_MINOR = 14;
  | { t: 'space.sync'; first: boolean; records: SpaceRecord[] }          // lane 'either' in FRAME lanes (C4)
// src/space-sync.ts   (server/domain/index.ts: Domain gains `spaces: SpacePort`)
export interface SpacePort {
  frame(peer: string): SpaceSyncBody | null;   // null: projects.json can't be written
  apply(from: string, f: SpaceSyncBody): Promise<{ ok: true; changes: SpaceChange[]; refused: MergeResult['refused'] } | { ok: false }>;
  sharedOf(localId: string): { sharedId: string; name: string } | null;   localOf(sharedId: string): string | null;   onChange(cb: () => void): () => void;
}
// server/network/audit-log.ts   AuditKind gains 'space.sync' | 'space.refused' | 'agent.manage' | 'agent.refused'
// AuditEvent gains  target?: string;   // a space name, agent label or setting key; capped at 128, control characters removed
```
The parser's `space.sync` case is the frame's keys plus `isSpaceSyncBody` (limits in D1).
### D4 — managing an agent (link minor 14)
```ts
export const AGENT_MANAGE_MIN_MINOR = 14;
  | { t: 'agent.req'; id: string; op: AgentOp }                                                        // lane control
  | { t: 'agent.res'; id: string; ok: true; result: AgentOpResult }                                    // lane served
  | { t: 'agent.res'; id: string; ok: false; error: AgentOpError; message: string; confirm?: { guests: string[]; rules: SpaceRuleChange[]; guestIds: string[] } }
export type AgentOp =
  | { op: 'rename'; sessionId: string; name: string }
  | { op: 'move'; sessionId: string; space: string | null; confirm: PlacementConfirm }                 // space: a sharedId
  | { op: 'relaunch' | 'remove'; sessionId: string }                                                   // remove: a stopped session
  | { op: 'start'; agentId: string; folder: string; roots: string[]; name: string | null; space: string | null;
      brief: { kind: 'agent' } | { kind: 'none' } | { kind: 'text'; text: string }; confirm: PlacementConfirm }
  | { op: 'folders'; path: string | null };                                                            // null = the home folder
export type AgentOpResult = { op: 'rename' | 'move' | 'relaunch' | 'remove' } | { op: 'start'; sessionId: string; droppedRoots: string[] }
  | { op: 'folders'; path: string; parent: string | null; names: string[]; truncated: boolean };
export type AgentOpError = 'not_found' | 'invalid_value' | 'space_missing' | 'folder_missing' | 'unknown_agent' | 'launch_failed' | 'launch_unconfirmed'
  | 'still_running' | 'needs_confirmation' | 'links_unavailable' | 'capability_off' | 'unavailable';
// src/contracts/server-protocol.ts   ServerErrorKind gains 'invalid_value';  RemoteAgentReply mirrors agent.res without t and id
'remote.agent': { params: { machineId: string; requestId: string; op: AgentOp }; result: RemoteAgentReply };
// src/protocol.ts
  | { type: 'remote:manage'; requestId: number; attempt: string; machineId: string; op: AgentOp }      // webview → host
  | { type: 'remote:managed'; requestId: number; reply: RemoteAgentReply | { ok: false; error: 'peer_unreachable' | 'peer_incompatible' | 'peer_revoked' | 'no_answer'; message: string } }
export const AGENT_OP_MS = 15_000, AGENT_START_MS = 30_000, FOLDER_NAMES_MAX = 1000;
```
`confirm.guests` are names, `guestIds` the matching link ids to send back. A guest's name crosses only to the owner's own machine.
**What an older peer sees.** Below minor 14: no `space.sync`, no `agent.req`, and `MonitorSession.space` stays null. Its agents show under "No space"; the row menu has Open and Close (as in M1) and one disabled line "Update Conduit on {machine} to manage it here" with **Update**. It is left out of "New agent"'s machine list with the same words. When it updates, the first exchange runs then. An older *controller* sends no frames, and its drive frames work as before.
## Scenarios worked through
| Scenario | Result | Test |
|---|---|---|
| Both offline, both rename | Higher counter wins on both; a tie goes to the higher machine id. The losing name is in Activity. No prompt | 1.2 |
| Same name created on both at once, or both while apart | Both are `fresh`, so they match and become one space with both ids. A deleted space's name used again is a new space: a tombstone never matches by name | 1.2, 3.5 |
| A and B share "Work"; apart, A renames it "Old" and makes a new "Work"; C, with its own "Work", first-links to both at once | C finishes with one before it starts with the other. Every machine ends with one "Old" and one "Work". C's agents are in "Work" if A came first, in "Old" if B did, because B's "Work" is that space | 1.2, 3.3 |
| Second "Conduit" made on purpose while linked | The frame also holds the first one, matched by id, so the new one can't take it: it is added as its own space | 1.2 |
| Delete on A, agent added on B while apart | The delete wins. The agent becomes ungrouped on B and keeps running. If B also *renamed* the space later, the space stays and comes back on A, empty of A's agents | 1.2, 3.5 |
| Old offline delete on A, after newcomer C's space matched | A's tombstone doesn't know C's id, so the space, its agents and its guest share stay everywhere, and it returns on A | 1.2, 3.2 |
| A deletes [x] offline after B matches that space with C’s [y]; D still knows only [x] | If D receives the delete first, its sessions keep running in No space and its guest share ends. The later [x, y] record creates a new local space. If [x, y] arrives first, D keeps its original space, placement and share. Both orders end with the same shared records. | 1.2 |
| Incoming delete of a space that a deny or ask rule uses here | The space and its agents stay here, unshared, marked "Deleted on {machine}. Kept here because rules use it." Deleting it here asks, naming the rules | 3.2, 4.2 |
| Three machines (A–B, B–C) | B passes records on because its book changed. Any delivery order gives the same book (property test). A triangle converges and then goes silent, by digest | 1.2, 3.3 |
| Unlinking | Every machine keeps its spaces, ids, tombstones and `peers`. Remote rows go. Linking again matches by id; only `fresh` ones match by name | 3.3 |
| First link, existing user | `first` is true: every same-named pair matches in order; all others are added on both sides. Nothing is renamed but letter case or spacing of a matched pair, nothing is deleted, no agent moves, shares and rules are untouched | 1.2, 3.5 |
| Two spaces with one name on one machine | First in its order matches; the other is added. Matching differently on both sides ends in rule 2's split, never a lost agent | 1.2 |
| Older build rewrites `projects.json` | Ids are dropped; on the next update spaces get new ids and match by name again. A space deleted elsewhere meanwhile may return, empty. After a restored backup, equal `(n, by)` resolves by name order | 1.2, 1.3 |
| Linked machine's file can't be written | It applies nothing, records `space.refused`, and gets the full set again on its next connection or change | 3.2 |
| More than 500 spaces | The first 500 in order sync; the rest stay local and one warning is logged | 3.3 |
## Producer/consumer map
| Behavior changed | Produced by | Consumed by | Sides this plan touches |
|---|---|---|---|
| Space records | `projects.*` handlers (`server/domain/index.ts:1949-1992`), `apply` | `projects.json`, windows, `space-sync.ts` | All |
| Space deletion | `projects.delete`, incoming tombstone | sessions (`mgr.clearProject`), guest shares (`deps.projectDeleted`), selection (`webview/sidebar-tree-state.tsx:64-66`), rules | Both producers share one function. Rules keep a dead local id, as today. An incoming delete that would stop a deny or ask is held |
| `MonitorSession.space` | `monitorRows`, which strips `spaceId` at `server/network/monitor-publisher.ts:119` | `remoteNode`, `buildSpaceRows` | Both. `list_sessions` keeps its shape (guarded in M1 Task 2.2) |
| `projectId` on a remote node | `remoteNode` | space counts, filter by space, drag, `AgentNode` grouping | All |
| Space colour | `hueOf(p.id)` in `src/agent-tree.ts:367,410` | space rows and chips | Both: it hashes `sharedIds[0]` when present, else the local id as today. Only spaces another machine also has can change colour |
| Placement checks | `placementRefusal` | `setProject`, `sessions.create`, `agent-serve.ts` | All. Scheduled and agent-made starts are unaffected: they inherit the caller's space |
| Activity entries | audit sink | Activity page | Both: `target` is added and shown |
| Remote rename, close | `agent-serve.ts` | linked machine's own windows | They update from `sessions.changed`, as for a local change |
## File map
| Path | Action | Responsibility |
|---|---|---|
| `src/space-sync.ts`, `src/placement.ts` | create | Types, clock, wire check, merge, digest; types of the widening check |
| `src/project-store.ts`, `src/session-migration.ts`, `src/types.ts` | modify | Book on disk and in memory |
| `server/domain/index.ts` | modify | Book writes, `spaces` port, placement check, shared delete path |
| `server/network/guest-access.ts`, `src/conduit-mcp/policy-service.ts` | modify | Guest gains for a start; rule changes |
| `server/network/space-sync.ts` | create | When to send, trust, audit |
| `server/network/agent-serve.ts`, `server/network/remote-agents.ts`, `server/network/folder-list.ts` | create | Execute `agent.req` on the linked machine; send it, match answers, time out; folder names |
| `server/network/monitor-publisher.ts`, `server/network/audit-log.ts`, `server/mcp/activity-audit-sink.ts` | modify | Space on rows; audit target |
| `src/contracts/link-protocol.ts`, `src/network/link-channel.ts`, `src/contracts/server-protocol.ts`, `src/protocol.ts` | modify | D2, D3, D4 |
| `server/network/index.ts`, `server/network/c2.ts`, `server/services.ts`, `electron/main.ts` | modify | Wiring |
| `src/agent-tree.ts`, `webview/remote-sessions.ts` | modify | Remote agents in spaces; colour; space icon facts |
| `webview/remote-manage.ts`, `webview/placement-confirm.ts` | create | Pending overlay, failure toast, confirm flow; text of the one prompt for guests and rules |
| `webview/project-announcer.ts`, `webview/components/sidebar.tsx`, `webview/components/remote-session-row.tsx` | modify | Delete dialog, drag, menu, rename |
| `src/new-session-seed.ts`, `webview/new-session-state.ts`, `webview/components/new-session-modal.tsx`, `webview/components/new-session-folders.tsx` | modify | Machine choice, remote folders |
| `webview/components/new-session-machine.tsx`, `webview/components/remote-folder-picker.tsx` | create | Machine choice; folder browser |
| `webview/app.tsx`, `webview/styles.css`, `webview/sidebar-strings.ts`, `webview/machines-strings.ts` | modify | Wiring, styles, strings |
| `test/unit/space-sync.test.ts`, `space-book-store.test.ts`, `network-space-sync.test.ts`, `network-agent-serve.test.ts`, `network-remote-agents.test.ts`, `network-folder-list.test.ts`, `remote-manage.test.ts`, `placement-confirm.test.ts`, `remote-folder-picker.test.tsx` in `test/unit/` | create | Unit tests |
| `test/e2e/net-space-sync.e2e.mjs`, `test/e2e/net-remote-manage.e2e.mjs`, `test/e2e/net-remote-start.e2e.mjs` | create | E2E |
| `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`, existing unit tests named in tasks | modify | Scenes, notes, changed cases |
## Surfaces
Reference for every row: `no reference: the owner delegated design choices (LM-D6)`. The owner signs off the captured scenes before release.

| # | Surface and state | Layout and tokens | Scene | Reference |
|---|---|---|---|---|
| 1 | Space row, all agents elsewhere | M1's 12px link icon in `--text-dim` after the name; tooltip "Agents on {machine}" or "Agents on {n} machines" | `links-space-remote` | no reference: delegated (LM-D6) |
| 2 | Space row, mixed or empty | No icon; the count includes remote agents | `links-space-mixed` | no reference: delegated (LM-D6) |
| 2a | Space kept after a delete elsewhere | Existing row; a notice glyph in `--text-dim` after the name, the sentence as tooltip and in the accessible name | `links-space-held` | no reference: delegated (LM-D6) |
| 3 | Delete space dialog | Existing dialog; "Its {n} agents, on this computer and {machines}, move to No space and keep running." Then one line per rule that stops | `links-space-delete` | no reference: delegated (LM-D6) |
| 4 | Move or start would widen access | Existing confirm dialog; one line per guest, then one per rule that lets an agent do more | `links-placement-confirm` | no reference: delegated (LM-D6) |
| 5 | Remote row menu, full | Open, Rename, Move to space, Relaunch (stopped) or Close, New agent here | `links-agents-row-menu-full` | no reference: delegated (LM-D6) |
| 6 | Remote row menu, older machine | Open, Close, disabled line, **Update** | `links-agents-row-menu-old` | no reference: delegated (LM-D6) |
| 7 | Remote action failed | Value reverts; existing toast with cause and **Try again** | `links-manage-failed` | no reference: delegated (LM-D6) |
| 8 | New agent, machine choice | A chip beside the space chip; absent with no linked machine | `links-start-machine` | no reference: delegated (LM-D6) |
| 9 | New agent, remote folders: list, loading, missing | A list inside the dialog: path line, parent, folders; placeholders; message at the field | `links-start-folders`, `links-start-folder-missing` | no reference: delegated (LM-D6) |
## Slices
**What can start now:** T1.1, T1.2, T1.3, `src/placement.ts` with T2.2, and T5.4. Everything else waits until M1's alerts, two-way and width lanes are merged. No script is needed.
### Slice 1: The space book and its merge — all three tasks can start now
**Check:** `npx vitest run test/unit/space-sync.test.ts test/unit/project-store.test.ts test/unit/space-book-store.test.ts test/unit/session-migration.test.ts test/unit/project-delete-result.test.ts test/unit/server-compose-services.test.ts` passes and `npm run verify:quick` exits 0. No visible change.
**Parallel groups:** G1: T1.2 · Serial: T1.1 first, T1.3 last
**Claims (serial lane):** `src/types.ts`, `server/domain/index.ts`. One overlap: T1.3 must change the two `serializeProjects` calls in `test/unit/server-compose-services.test.ts` (:839, :942), a file `feat/shared-size` also edits in other places. Whoever merges second resolves it.
#### Task 1.1: Contract D1 (lead)
**Files:** Create `src/space-sync.ts`. Modify `src/types.ts`. Test `test/unit/space-sync.test.ts`.
- [ ] Everything in D1's `src/space-sync.ts` block but `mergeSpaces`, which T1.2 adds. 'the digest ignores order and fresh'. 'the clock counts tombstones'. 'recordsOf leaves out held spaces and the 501st'.
- [ ] **Wire tests on `isSpaceSyncBody`:** 'accepts every cap at once': 500 live and 1000 deleted, 16 ids of 64, a name of 80, `n` = `Number.MAX_SAFE_INTEGER`. 'refuses, one case each': 501 live; 1001 deleted; 0 ids; 17 ids; a repeated id; an id of 65 or ''; a name of 81; a live ''; a deleted record with a name or `fresh`; `n` of -1, 1.5, 2^53 or '1'; `by` '' or 65 long; a control character in each string; a missing and an extra key in body, record and stamp.
- [ ] 'a 120-character name on disk gives a record that parses, of 80 units'. 'a cut never leaves half an emoji' (79 letters, then one). 'a control character, only spaces, and an empty name all give a record that parses'. 'every recordsOf result passes isSpaceSyncBody', over generated books.
#### Task 1.2: Merge (G1)
**Files:** Modify `src/space-sync.ts`. Test `test/unit/space-sync.test.ts`.
- [ ] 'first link: same names match without case, the rest are added on both sides' — A {Conduit, Home}, B {conduit, Work}: both end with 3 spaces and equal digests; local ids and orders are unchanged. 'two offline renames settle on the higher stamp on both sides', and on the higher machine id when counters tie. 'two spaces created apart with one name become one'. 'a second space of the same name made while linked stays separate'.
- [ ] 'a newer tombstone deletes; a later rename beats it'. 'a tombstone never matches by name'. 'one record hitting two local spaces keeps both, the second with its own name and stamp and the same new id on both machines'. 'two records hitting one local space both go into it'. 'overlapping tombstones stay separate'. 'a deleted space is never joined to its replacement of the same name in one frame'. 'merging adds the sender to peers'. 'a stamp more than a million ahead is refused and the clock doesn't move'. 'a name of 81 characters or of spaces is refused'. '17 matched machines leave 16 ids, the same on every machine, and the result parses'.
- [ ] **'a first link doesn't join spaces kept apart'** — the A, B, C scenario in both orders, one exchange at a time: the live names on each machine are exactly ["Old", "Work"], the shared ids of the two differ, and digests are equal. 'a tombstone that doesn't know every id leaves the space', then the same in the other delivery order. 'mustKeep holds the space, keeps it out of recordsOf, and a later rename elsewhere brings it back'.
- [ ] 'any delivery order converges' — seeded generator, 3 machines, 40 random creates, renames and deletes, random delivery, 200 runs: equal digests, no live space without a covering tombstone disappears, and each live space has the highest-stamped name among its ids.
#### Task 1.3: Store and domain (serial)
**Files:** Modify `src/project-store.ts`, `src/session-migration.ts`, `server/domain/index.ts` (the id comes from `deps.identityMachineId`, :155, already passed at `server/services.ts:338`; read it when stamping, as :488 does). Create `test/unit/space-book-store.test.ts` for this task's own cases. Adapt `test/unit/project-store.test.ts`, `test/unit/session-migration.test.ts` (`ok` :29, `m.projects`), `test/unit/project-delete-result.test.ts`, `test/unit/server-compose-services.test.ts`. **Call sites of `serializeProjects`:** `server/domain/index.ts:410, 524, 1977`; `test/unit/server-compose-services.test.ts:839, 942`. `new ProjectStore`: `server/domain/index.ts:406`. `buildStartupModel`: `:392`. A blocked file is re-read at `:1862`, which must take the whole book through `bookOf` too.
- [ ] 'tombstones, peers and held survive a restart': today `buildStartupModel` returns only `projects` (`src/session-migration.ts:14-22`). 'new ids are written at once, so a second start reads the same ones': `writeProjects` is also true when `bookOf` filled anything and the file is writable.
- [ ] 'a version 1 file without the new keys loads, gets ids once, and keeps its names and order'. 'a bad sharedIds or stamp is replaced, not the space dropped'. 'create, rename and delete stamp; reorder doesn't'. 'a delete writes the tombstone in the same file write', and the existing rollback cases still give the `PROJECT_DELETE_ERRORS` texts with no tombstone left behind.
- [ ] Move the body of `projects.delete` into `removeSpaces(ids: string[], next: SpaceBook): Promise<void>`, with `projects.delete` as its first caller. 'sharedIds reach the window only once a space isn't fresh'.
### Slice 2: Ask before access widens
**Check:** `npx vitest run test/unit/guest-access.test.ts test/unit/policy-service.test.ts test/unit/placement-confirm.test.ts test/unit/project-announcer.test.ts test/unit/server-compose-services.test.ts test/unit/sidebar-project-menus.test.ts` passes, then `npm run e2e:remote -- net-guest-shares sidebar-projects`.
**Parallel groups:** G1: T2.2 · G2: T2.3 · Serial: T2.1 first, T2.4 last. **`src/placement.ts` (T2.1's first commit) and T2.2 can start now**; the rest waits.
**Claims (serial lane):** `src/protocol.ts` (M1 S1, S4), `src/contracts/server-protocol.ts` (M1 S1, S4), `server/domain/index.ts`, `server/services.ts` (M1 S1), `server/network/index.ts` (M1 S1, S4, S5), `electron/main.ts` (M1 S4), `webview/components/sidebar.tsx` (M1 S2, S3)
#### Task 2.1: Contract D2 (lead)
**Files:** First commit: create `src/placement.ts`. Second, once M1's lanes are merged: modify `src/protocol.ts`, `src/contracts/server-protocol.ts`, `server/network/guest-access.ts`.
- [ ] Types only; `projectMoveRefusal` returns `rules: []` until T2.4, so every caller type-checks.
#### Task 2.2: The two facts (G1)
**Files:** Modify `server/network/guest-access.ts`, `src/conduit-mcp/policy-service.ts`. Test `test/unit/guest-access.test.ts`, `test/unit/policy-service.test.ts`. **Produces:** `startGains` and `spaceRuleChanges`; T2.4 joins them into `placementRefusal`.
- [ ] 'starting in a space shared with a guest names that guest', 'nobody when the space isn't shared', 'null when the guest file can't be read', which T2.4 turns into `links-unavailable` with today's message.
- [ ] 'leaving a space whose deny or ask applied is limit_stops; entering one with an allow or a space grant is allow_starts'. 'a change that only gets stricter gives nothing'. 'leaving to No space (null) still reports limit_stops'. 'anywhere and folder rules never count'. It compares `effectiveRule` for each assignment before and after; a looser decision counts, and so does any difference in `when`, `reach` or `move`, which have no rank.
#### Task 2.3: The prompt (G2)
**Files:** Create `webview/placement-confirm.ts`. Modify `webview/project-announcer.ts` (`moveSession`). Test `test/unit/placement-confirm.test.ts`, `test/unit/project-announcer.test.ts`. **Produces:** `placementPrompt(refusal: Extract<ProjectMoveRefusal, { reason: 'needs_confirmation' }>, agent: string, space: string): { title: string; lines: string[]; confirm: PlacementConfirm }`.
- [ ] 'one guest', 'two guests', 'only rules', 'both' — the guest line keeps today's words "will be able to message it". 'if the facts change between prompt and confirm, it asks again', because the server compares the confirmed lists exactly.
#### Task 2.4: Wiring (lead, serial)
**Files:** Modify `server/domain/index.ts` (`setProject` :1838, `createFromApp` :1552), `server/services.ts` (:366), `server/network/index.ts` (:211, :1284), `server/domain/testing/fakes.ts` (:326), `electron/main.ts` (`openRepo` :1918, `session:setProject`), `webview/components/new-session-modal.tsx`, `webview/components/sidebar.tsx` (`confirmDelete` :379). `DomainDeps` also gains `spaceRuleChanges`, which Slice 3 reuses. Test `test/unit/server-compose-services.test.ts`, `test/unit/sidebar-project-menus.test.ts`.
- [ ] 'a local start in a shared space is refused until confirmed, and no session exists before that'. 'an unknown projectId still starts with no space', as today. 'moving to No space out of a deny is refused until confirmed': today the check runs only for a string id (`server/domain/index.ts:1845`), so `null` now passes through it too. 'the delete dialog names the rules that stop'. The dialog stays open behind the prompt; cancel returns focus to **Start** with every value kept. Scene `links-placement-confirm` with one guest and one rule.
### Slice 3: Spaces sync between my machines
**Check:** `npm run e2e:remote -- net-space-sync net-mutual-add net-guest-shares` passes.
**Parallel groups:** G1: T3.2 · G2: T3.3 · Serial: T3.1 first; T3.4, T3.5 last. Needs M1's alerts, two-way and width lanes merged.
**Claims (serial lane):** `src/contracts/link-protocol.ts` (M1 S1, S2, S5), `src/network/link-channel.ts` (M1 S5), `server/network/index.ts` (M1 S1, S4, S5), `server/network/monitor-publisher.ts` (M1 S2), `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`
#### Task 3.1: Contract D3 (lead)
**Files:** Modify `src/space-sync.ts` (`SpacePort`), `src/contracts/link-protocol.ts`, `src/network/link-channel.ts`, `server/network/audit-log.ts`, `server/mcp/activity-audit-sink.ts`. Test `test/unit/link-protocol.test.ts`, `test/unit/link-channel.test.ts`.
- [ ] 'space.sync parses a full body, and is null for a body isSpaceSyncBody refuses or an extra frame key'. 'its lane is either'. 'Activity shows the target and never the detail'; a target of 300 characters with control characters is cut and cleaned.
#### Task 3.2: Applying (G1)
**Files:** Modify `server/domain/index.ts`. Test `test/unit/server-compose-services.test.ts`. **Produces:** `Domain.spaces: SpacePort`.
- [ ] 'an incoming delete ungroups the agents, removes the guest space share, and leaves them running' through `removeSpaces`. 'a tombstone that doesn't cover a matched space leaves its guest share'. 'an incoming delete under a deny rule keeps the space, its agents' projectId and the rule's effect, and records space.refused with the space's name'. `mustKeep` is: at least one agent here and `spaceRuleChanges(id, null)` not empty. 'a match changes no session's projectId, no share and no rule' — serialize all three before and after. 'a corrupt, newer or unreadable file gives frame null and apply ok:false'. 'a failed write applies nothing, in memory too'.
- [ ] Before the first applied frame, `projects.json` is copied to `projects.pre-sync.bak.json`, never overwritten; if the copy fails nothing is applied. The merge runs after pending session writes settle and with no await between reading the book and writing it, so a local rename can't be lost in between.
- [ ] Deduplicate the capacity refusal in Activity per peer. D1 supplies at most one capacity refusal per frame.
#### Task 3.3: Sending (G2)
**Files:** Create `server/network/space-sync.ts`. Test `test/unit/network-space-sync.test.ts`.
**Produces:**
```ts
export function createSpaceSync(deps: { spaces: SpacePort; machineId(): string; now(): number; peers(): { machineId: string; own: boolean; ssh: boolean; minor: number | null; up: boolean }[];
  send(machineId: string, f: LinkFrame): boolean; audit: AuditSink; setTimer(cb: () => void, ms: number): () => void; warn(m: string): void }):
  { linkUp(machineId: string): void; frame(machineId: string, f: Extract<LinkFrame, { t: 'space.sync' }>): void; forget(machineId: string): void; close(): void };
export const SPACE_SEND_MS = 100;
```
Frames from one peer are applied one at a time, with only its newest pending full frame retained. First-exchange intent survives replacement and also applies when this machine has yet to merge that peer. A peer is sent to when its last digest differs from ours and we haven't already sent this one on this connection; a frame holding a `fresh` record is always answered, so `fresh` clears on both sides. **First exchange:** when this side's `first` is true, the machine with the lower id sends first; the other sends nothing until that frame arrives, and holds it while it has another first exchange open. **A frame with `first: true` is always answered**, even when the digests already agree. The side that sent first ends its exchange when the answer arrives; the answering side ends its own as soon as its answer is sent. Link down also ends it, and 30 s with a warning as a last resort; a frame that comes later waits its turn again. Waits only ever point to a higher id, so they can't form a circle. The receiver treats a frame as a first exchange if either side has yet to merge the other. A peer already in the receiver’s `peers` list can still send a first frame that waits its turn.
- [ ] 'link up sends once; a burst of five renames sends one frame'. 'a peer at minor 13 gets nothing'. 'A–B–C: a rename on A reaches C, then all are silent' and the same with a triangle; assert the number of frames is finite and the last round sends none.
- [ ] **'A{Home} and B{Home}: A sends, B answers, A matches and stays silent'**: both exchanges end with no timer fired, and B's waiting first link to C starts at once.
- [ ] 'two first links at once run one after the other', with three real `createSpaceSync` instances and both link-up orders: the names are ["Old", "Work"] everywhere. 'three machines first-linking in a triangle all finish'. 'a peer that never answers frees the next after 30 s'.
- [ ] 'a guest or a TLS peer is refused, audited as space.refused at most once a minute, and changes nothing'. 'unlink, rename on both, relink: matched by id, higher stamp wins'. 'each applied change is one space.sync entry with the space's name'.
#### Task 3.4: Wiring and row spaces (lead, serial)
**Files:** Modify `server/network/index.ts` (routing :447, `onLinksChanged` :300, `reconnected` and `connectionReplaced`), `server/network/monitor-publisher.ts`, `server/services.ts`. Test `test/unit/network-monitor-publisher.test.ts`, `test/unit/network-service.test.ts`.
- [ ] 'a row to an own peer at 14 carries sharedId and name; at 13 it is null; the local id never leaves'. 'renaming a space re-sends the snapshot'. Both up-channels of a mutual pair send one sync, not two.
#### Task 3.5: E2E (lead, serial)
**Files:** Create `test/e2e/net-space-sync.e2e.mjs`. Modify `CHANGELOG.md`.
- [ ] 'two profiles with Conduit in both show one each; a rename in A's sidebar by keyboard shows in B within 2 s'. 'stop B, delete in A, start B: the space is gone there and its agent still echoes'. 'stop B, create the same name on both, start B: one space'. 'three servers in a line'. 'remove the machine: both keep every space; add it back: no duplicate'. 'a guest link never carries space.sync', from a scripted peer's log.
### Slice 4: Remote agents in their spaces
**Check:** `npm run e2e:remote -- net-space-sync sidebar-projects net-remote-agents` passes.
**Parallel groups:** none. Serial: T4.1, T4.2, because the new `remoteNode` argument is passed in T4.2's files.
**Claims (serial lane):** `webview/app.tsx`, `webview/styles.css`, `webview/components/sidebar.tsx`, `webview/sidebar-strings.ts` (M1 S2, S3), `src/agent-tree.ts`, `webview/remote-sessions.ts` (M1 S2), `test/e2e/visual/shoot.mjs`
#### Task 4.1: Facts (serial)
**Files:** Modify `webview/remote-sessions.ts`, `src/agent-tree.ts`. Test `test/unit/remote-sessions.test.ts`, `test/unit/agent-tree.test.ts`. **Produces:** `remoteNode(row: RemoteSessionRow, spaces: readonly Project[]): AgentNode`; `SpaceRow` gains `machines: string[]` (names, locale order; empty when mixed, empty or local only).
- [ ] 'a row finds its space by any shared id'; an unknown one or null is "No space". T4.2 passes `spaces` at its callers in `sidebar.tsx` and `app.tsx`; the two tasks are committed together. 'counts include remote agents; an offline one isn't counted as working'. 'one shared space has one colour on both machines; a space no other machine has keeps today's colour'.
- [ ] Once a server-to-server start can send a space, assert that `createAndStart` propagates placement refusal without starting a session.
#### Task 4.2: Space rows and delete dialog (serial)
**Files:** Modify `webview/components/sidebar.tsx` (:379, :1244), `webview/project-announcer.ts`, `webview/app.tsx`, `webview/styles.css`, `webview/sidebar-strings.ts`, `test/e2e/net-space-sync.e2e.mjs`, `test/e2e/visual/shoot.mjs`. Test `test/unit/sidebar-project-menus.test.ts`.
- [ ] 'icon only when every agent is elsewhere; the row's accessible name includes the tooltip text; no machine name in the row's text'. 'the delete dialog counts remote agents and names the machines, and says an offline machine follows when it is back'. 'a held space shows its mark and sentence, can be renamed here only, and deleting it asks with the rules'. 'deleting a space elsewhere while it is selected returns the selection to All', by the existing rule. 'a rename arriving while I type a new name keeps my text'; committing it wins by stamp. E2E asserts the icon's box and the tooltip on hover and keyboard focus. Scenes 1 to 3 and `links-space-held`.
### Slice 5: Managing an agent over the link
**Check:** `npx vitest run test/unit/network-agent-serve.test.ts test/unit/network-remote-agents.test.ts test/unit/network-folder-list.test.ts test/unit/link-protocol.test.ts` passes, and `npm run verify:quick` exits 0.
**Parallel groups:** G1: T5.2 · G2: T5.3 · Serial: T5.4 and T5.1 first, T5.5 last. **T5.4 can start now** (one new file); the rest waits.
**Claims (serial lane):** `src/contracts/link-protocol.ts`, `src/contracts/server-protocol.ts`, `src/protocol.ts`, `src/network/link-channel.ts`, `server/network/index.ts`, `server/network/c2.ts` (M1 S1, S4, S5), `server/services.ts`, `server/domain/index.ts`, `electron/main.ts`
#### Task 5.1: Contract D4 (lead)
**Files:** the four contract files above. Test `test/unit/link-protocol.test.ts`, `test/unit/link-channel.test.ts`.
- [ ] 'each op parses; an extra key, a relative folder, 33 roots, a brief over `BRIEF_MAX_BYTES` or a file brief gives null'. 'agent.req is control, agent.res is served'.
#### Task 5.2: Serving (G1)
**Files:** Create `server/network/agent-serve.ts`. Test `test/unit/network-agent-serve.test.ts`. **Produces:** `createAgentServe(deps: { controller(machineId: string): boolean; drive(machineId: string): boolean; domain: AgentOpsPort; spaces: Pick<SpacePort, 'localOf'>; folders(path: string | null): Promise<FolderListing | null>; send; audit; now }): { request(machineId: string, f: Extract<LinkFrame, { t: 'agent.req' }>): Promise<void> }`, where `AgentOpsPort` holds `rename`, `setProject`, `relaunch` (background), `create`, `start` and `close` with the domain's own signatures (`createFromApp`, `start` and `closeSession`, `server/domain/index.ts:1550, 1115, 1647`).
- [ ] 'refused and audited for a guest, a TLS peer, a machine I dialed, or with drive off'. 'a move or start in a guest-shared space answers needs_confirmation and changes nothing; with the exact lists it goes ahead'.
- [ ] **A start is two steps**, as `openSession` does it (:1620): `createFromApp` only makes the record, with `placement.focus: false` so no window on that machine is taken over, then `start`. 'a refused or failed start closes the new record and answers launch_failed with the cause', so **Try again** leaves no dead rows. 'an unconfirmed launch keeps its record, since it may be running, and answers launch_unconfirmed'. 'success means the process started'. 'an unknown sharedId is space_missing, never a start without a space'. 'remove on a running session is still_running'. 'a missing folder is folder_missing, and no record is made'.
- [ ] 'the same id joins work in progress, and for 5 minutes returns a success' (256 kept). 'the same id after a refusal runs again': needs_confirmation, then confirmed, then started. launch_unconfirmed counts as a success here, so it can't start a second agent. 'each change is one agent.manage entry: operation, agent name, controller'. The brief's text is never recorded.
#### Task 5.3: Sending (G2)
**Files:** Create `server/network/remote-agents.ts`. Test `test/unit/network-remote-agents.test.ts`. **Produces:** `createRemoteAgents(deps): { request(machineId: string, id: string, op: AgentOp): Promise<RemoteAgentReply>; result(machineId: string, f): void; linkDown(machineId: string): void }`.
- [ ] 'peer below 14 is peer_incompatible and nothing is sent'. 'link down is peer_unreachable, and a pending request ends at once'. 'no answer in 15 s (start 30 s) is no_answer'. 'an answer from another machine or for an unknown id is dropped'.
#### Task 5.4: Folder names (first)
**Files:** Create `server/network/folder-list.ts`. Test `test/unit/network-folder-list.test.ts`. **Produces:** `listFolders(path: string | null, io: { home: string; realpath; readdir; stat }): Promise<FolderListing | null>` (null: missing, not a folder, denied or unreadable) and `interface FolderListing { path: string; parent: string | null; names: string[]; truncated: boolean }`.
- [ ] 'folders only, sorted, at most 1000, truncated says so'. 'a denied folder (`isDenied`, `src/network/fs-deny.ts`) is neither listed nor opened, also through a link'. 'a file, a missing path and no permission are null'. 'null opens home; a Windows drive root has parent null'.
#### Task 5.5: Wiring (lead, serial)
**Files:** the claimed wiring files. Test `test/unit/network-service.test.ts`, `test/unit/conduit-mcp-machine-tools.test.ts`.
- [ ] `Domain` gains `agents: AgentOpsPort`: `createFromApp` (:1550), `start` (:1115), `closeSession` (:1647), `relaunch` (:1738) and the `setProject` case (:1837) are private to `server/domain/index.ts` today. The window's handlers and the port call the same functions.
- [ ] 'remote.agent reaches the peer and back'. Guard: 'no MCP tool or routed call can produce agent.req' — the only caller of `RemoteAgents.request` is the C2 handler, checked by running every tool in `ROUTED_TOOLS` against a recording sender.
### Slice 6: Row actions and starting on a machine
**Check:** `npm run e2e:remote -- net-remote-manage net-remote-start net-remote-agents new-session-folders-start` passes.
**Parallel groups:** G1: T6.1 · G2: T6.2 · Serial: T6.3, T6.4
**Claims (serial lane):** `webview/app.tsx`, `webview/styles.css`, `webview/components/sidebar.tsx`, `webview/components/remote-session-row.tsx` (all M1 S3), `webview/machines-strings.ts`, `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`
#### Task 6.1: The overlay (G1)
**Files:** Create `webview/remote-manage.ts`. Test `test/unit/remote-manage.test.ts`. **Produces:** `createRemoteManage(o: { post; request; confirm; toast }): { run(key: RemoteKey, op: AgentOp): Promise<boolean>; overlay(row: RemoteSessionRow): RemoteSessionRow; startOn(machineId: string, op: Extract<AgentOp, { op: 'start' }>): Promise<RemoteAgentReply> }`.
- [ ] 'the new name shows at once and stays until the snapshot has it'. 'a refusal reverts and offers Try again with the same attempt id'. 'needs_confirmation prompts, then sends the confirmed lists'. 'cancel reverts with no toast'. 'Try again after a refusal sends the same id and succeeds', against the real `createAgentServe`.
#### Task 6.2: The start dialog (G2)
**Files:** Create `webview/components/new-session-machine.tsx`, `webview/components/remote-folder-picker.tsx`. Modify `src/new-session-seed.ts`, `webview/new-session-state.ts`, `webview/components/new-session-modal.tsx`, `webview/components/new-session-folders.tsx`. Test `test/unit/remote-folder-picker.test.tsx`, `test/unit/new-session-state.test.ts`. `NewSessionState` gains `machineId: string | null`, action `{ type: 'setMachine'; machineId: string | null }`; `NewSessionPrefill` gains `machineId?: string`; the modal gains `startOn`, with T6.1's signature, which T6.3 passes.
- [ ] 'no linked machine: no choice'. 'changing the machine clears folders and agent, and keeps name, space and role'. Agents come from that machine's `snapshot.agents`. 'a missing folder is shown at the field; a failed launch above the buttons; both keep every value'. 'launch_unconfirmed says "{name} may have started on {machine}. Check its row." with no Try again'. 'a role file picked here is read here and sent as text'.
- [ ] 'a new space typed in the dialog is created here, synced, then used'; if the machine doesn't have it within 5 s the error is "That space hasn't reached {machine} yet. Try again." The browser is a `listbox`: arrows, Enter opens, Backspace goes up, Esc closes it and not the dialog.
#### Task 6.3: Rows (serial)
**Files:** Modify `webview/components/sidebar.tsx` (`spaceDrop` :486), `webview/components/remote-session-row.tsx`, `webview/app.tsx`, `webview/styles.css`, `webview/machines-strings.ts`. Test `test/unit/sidebar-tree-ui.test.ts`.
- [ ] 'menu items per state: online, stopped, offline (Open only), older machine'. 'F2 renames'. 'dropping a remote row on a space moves it; on No space clears it'; pin, split and window items are absent.
#### Task 6.4: E2E and scenes (lead, serial)
**Files:** Create `test/e2e/net-remote-manage.e2e.mjs`, `test/e2e/net-remote-start.e2e.mjs`. Modify `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`.
- [ ] 'rename by F2, move by menu and by drag, relaunch, close when stopped' each show in B's own window. 'start on B: choose machine, browse by keyboard, start; the agent echoes and B's Activity names A'. 'a guest-shared space asks first; cancel starts nothing'. 'cut the link during a start, reconnect, Try again: one agent'. Scenes 5 to 9.
## Verification
- **Per task:** the named failing test first, then passing: `npx vitest run <file>; echo "exit=$?"`. **Per lane:** `verify:quick` under the lock. **Per slice:** `npm run verify` on the merged tree, then the **Check**. **Before release:** a clean `npm run e2e:remote -- --full` with no retry-passes on the merge SHA, the scene ledger in three themes, the owner's sign-off, and spec §7 "The same space on two machines" between the owner's two computers.
- **Spec §7 covered:** rename within 2 s (3.5); delete while offline (3.5); confirmation before a guest gains access (2.4, 5.2, 6.4); refusal by direction, audited (3.3, 5.2); older machine gets no unsupported message (3.3, 5.3); no tool produces a control message (5.5). The rest is M1 or M3.
## Deviation rule
If a task's assumption turns out wrong, that task **stops**, and fixing the misaligned piece becomes the work. Never a shim, second copy, special case, widened type, fallback, or an override patched in place of its source. A contract changes only by a lead commit that every open lane then rebases on. No gate is weakened, skipped or narrowed to get green.
## Risks
- **A wrong merge spreads to every machine and can't be undone centrally (biggest).** Held by full-set frames, tombstones as the only delete, the property test in 1.2, and one backup `projects.pre-sync.bak.json` written before the first applied frame and never overwritten (Task 3.2).
- First exchanges run one at a time per machine, not across all of them. If two separate pairs in a chain first-link at the same moment, rule 2's split applies: no agent is lost, but two spaces may end up with one name.
- A rename that crosses a frame in flight can leave an extra empty space: linked B and C both create "Work", and C renames it "Home" before B's frame lands. All machines agree, but B's agents end up in "Home".
- A delete that covers a machine’s known ids can end local placement and guest sharing before a record with more ids arrives. The shared space can then return with a new local id.
- Past 16 ids on one space, which takes 17 machines or reinstalls, rare histories may not settle to the same book on every machine.
- "Newest" is by counter, not time: a machine with more edits can beat a later rename made elsewhere. Spec §4 accepts counters; the losing name is in Activity.
- A compromised own machine can rename or delete spaces on all of them (accepted in spec §3). A tombstone dropped after 1000 deletes could let a long-absent machine bring a space back, empty. The folder browser shows folder names outside any session to a controller. It is an SSH login with shell access already; deny-listed folders stay hidden and file contents are never read.
## Decisions Needed
- [high] **Same name created on two linked machines before they have synced.** Spec §2.2(8) can be read either way. Default: they become one space, because neither had been shared yet.
- [normal] **Deleting a space while another machine adds an agent to it.** Default: the delete wins and the agent keeps running under "No space", except where a deny or ask rule uses the space: there it stays, marked.
- [normal] **Starting an agent locally in a guest-shared space now asks first too**, which is new for local use. Default: yes, as §2.1(9) says "moving or starting".
