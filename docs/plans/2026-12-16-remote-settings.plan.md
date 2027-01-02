# Settings and permissions for any machine — implementation plan (M3)

> The [approved Settings plan](2026-12-29-settings.plan.md#decided-on-2027-01-01) sets the current app and machine preferences, including which values Reset all changes.
**Spec:** docs/specs/2026-12-16-linked-machines-as-one.md (§2.4, §2.5, §3, §4)  **Tier:** FULL
**Builds on:** M1 (docs/plans/2026-12-16-linked-machines-as-one.plan.md, contracts C1 to C4) and M2 (evidence/m2-shared-spaces.plan.md: audit `target`, `SpacePort`), both taken as written.
## Where the spec is wrong or thin about the code
Line numbers were read on `feat/linked-machines` at ee3ad859 to 8e62c271; the symbol names are the anchor.
- **§2.4 lists "Library collections and role access" as following the picker. On a linked machine that would edit something nobody reads.** While a machine has a controller, its agents' library calls are forwarded to that controller (`server/services.ts:619-667`, `server/network/library-link.ts:104`); its own collections are unused, even when the controller is offline. Safest reading taken: with a linked machine picked, Library is a read-only note. See Decisions Needed.
- **§3 "writes carry the revision they were based on"**: server settings have no revision. `serverSettings.patch` is last-writer-wins, and a bad value silently becomes a default (`server/domain/server-settings.ts`, `patch` and `coerceSettings`). This plan adds a content hash as the revision and a strict check, for remote writes.
- **§2.4(2) lists settings "Settings" doesn't show.** General has no control for scrollback persistence, machine name, or the auto-resume delay, attempts and message. Scrollback and machine name get one. The auto-resume delay, attempts and message, and the internal `autoResumeVerifyMs`, have no control anywhere, so they don't cross the link: narrower than §3's "every machine-level key".
- **§3 "records every change"**: Activity never says what changed (`server/mcp/activity-audit-sink.ts`). M2 Task 3.1 adds `target`; this plan fills it with the setting's key.
- **§3 names `needs_confirmation` as new.** It exists (`ServerErrorKind`, `src/contracts/server-protocol.ts:828`). `invalid_value` arrives with M2.
- **§2.4(3)**: `agents.json` is re-read only when an app connects (`server/services.ts:943`), so a saved file must trigger the reload itself. `limit-rules.json` is already watched.
- **§2.5(4) is larger than the one refusal §2.8 names.** Three refusals exist in `src/conduit-mcp/request-service.ts`: local permissions (726-729), another controller's routed permission (730-733), and message or scheduler requests (734-737). A local permission also needs an answering window (`src/conduit-mcp/host.ts:1396-1401`, `src/conduit-mcp/call-flow.ts:749-752`). The second refusal stays: §2.5(4) doesn't list it.
- **§2.5(4) "the same choices as there" isn't safe with what the link carries.** A mirrored permission holds only the tool, the reason and whether it can be granted; targets and arguments are left out on purpose (`mirrorOfRecord`, `src/conduit-mcp/request-service.ts:134-162`). A person would approve something they can't see. E2 adds a bounded description, and Allow depends on it.
- **The controller's own window check is missing today.** `mcp:requestAnswer` for a mirrored request calls `answerRemote` without the sender (`src/conduit-mcp/host.ts:5617-5623`, `:4077-4091`), unlike `mcp:remoteEdit` (`:5418-5436`). Task 2.2 adds it.
- **§2.5(2)** is already possible: the `peer` assignment exists and crosses the link inside `policy.push`. Only its place and words change.
## Goal
From Settings on one computer I can pick a linked machine, change its settings, files and permissions, and answer anything its agents ask, while that machine stays the only writer of its own state.
## Architecture
One request and answer pair carries a closed list of operations. The linked machine checks who is asking, the base revision, the value and any consequence, then calls the same stores its own window uses, records the change and tells its controllers. Rules keep the link path they have today. In the window, Settings pages read and write through one "target" object, either this computer or a machine, so there is one set of pages. Answers to requests reuse `request.answer` with an owner path beside the window path.
## Data flow
```
SETTINGS  page ─ useSettingsTarget() ─ remote:config ─► C2 remote.config ─► config-client.ts ─ config.req (control) ─► linked machine
          config-serve.ts: who? ─► baseRev? ─► value? ─► consequence? ─► ServerSettingsStore / config-files / policy / launchers / setup
          page ◄─ remote:configResult ◄─ config.res (served)        audit config.set ─► Activity (key, controller)
          local change on that machine ─► config.changed {revs} (served) ─► controllers ─► page re-reads
RULES     roles, default, cli, peer ─► existing policy.push / policy.changed (unchanged)
ANSWERS   ready window ─► request.answer {grantChoice?, scope?} ─► applyRemoteAnswer ─► call flow / message reply / scheduler
          first answer wins ─► request.mirror ─► every window: "Answered on {machine}"
```
## Settled decisions — do not re-litigate
- LM-D3, LM-D5, LM-D6. "Connected" means linked, so the picker stays while a machine is offline (spec §12).
- The picker changes only machine-level pages. Page-level choice of tabs is in the table below; nothing about the window ever follows it.
- A revision is the SHA-256 of the canonical JSON of what the caller was shown. It needs no storage, survives an older build rewriting the file, and equal content is never stale.
- The controller may use an operation only over an inbound own SSH connection, on the accepted channel (`isController`, `frameLane` control). Nothing else is ever trusted, including an own TLS pair.
- Rule drafts keep today's behaviour offline. Every other write fails at once when the link is down and is never queued or re-sent.
- Values, file text and answers are never written to a log or to Activity. Keys, file names and agent names are.
- From minor 15 a controller offers an Allow only with the whole description, and the linked machine refuses one for a permission it has no complete description for. A controller below 15 can't show a description: the linked machine refuses its lasting grant ("Allow…") and keeps its "Allow once", which covers only calls from that controller's own agents, as today.
- One set of words, one control, for rules and settings alike: "Changed on {machine}" with **Apply mine** and **Use {machine}'s**; "Not saved" with **Try again**; an offline rule draft says "Waiting for {machine}".
- Only two changes ask first: turning the master switch off, and a rule that turns on a native launch mode. The owner already has a shell there, so editing `agents.json` or relaunch isn't asked about; it is checked and recorded.
- The owner channel doesn't depend on the master switch. Turning it off stops agents, not the owner.
- Link minor **15** for everything here, released together.
## Who owns which setting
| Setting | Owner | Over the link |
|---|---|---|
| `conduitMcp`, `autoResume`, `autoRelaunchStale`, `restoreSessions`, `scrollbackPersistence`, `trackCwd`, `networkSelfName`, `defaultAgentId` | Machine | Read and write |
| Roles, default, per-CLI and per-controller rules, grants, one session's rules, Activity | Machine | Read and write; Activity read only |
| `agents.json`, `limit-rules.json`, custom launchers, MCP setup | Machine | Read and write, checked |
| `autoResumeMarginMs`, `autoResumeMaxAttempts`, `autoResumeMessage`, `autoResumeVerifyMs` (no control), `networkBindHost`, `networkPort` (would cut the link), `mcpGateMigrated`, `mcpToolPolicy`, `mcpToolPolicyByCli` (old projections) | Machine | **Never** readable or writable |
| The drive grant, links, keys, tokens, logs | Machine | **Never** |
| Spaces | Person | M2 |
| Theme, fonts, layout, shortcuts, editor, notifications, mute, link list, "open with", `mcpInstallSuggest`, logging | Window or app | Never; the picker doesn't list them |
| Library collections | The controller, for a machine that has one | Never; see Decisions Needed |
## Global constraints
- Read `CLAUDE.md` in full: WHY-only comments; no `as any`, `@ts-ignore`, `!important`, swallowed errors; any overlay over `.topbar` needs `-webkit-app-region: no-drag`; `.btn` is for labels; every new or redesigned screen gets a visual scene; unit tests never depend on `path`, `\` or `process.platform`.
- Executors are Codex sessions, one per group, own git worktree, no model override, named ticket code plus a one- or two-word tag. Lanes launch no agents; if the lead launches any it passes an explicit non-Fable model.
- Lanes run only `flock /tmp/claude-1000/conduit-gate.lock npm run verify:quick` and named `npx vitest run <file>` (no lock). The lead runs `npm run verify` on the merged tree. Read exit codes directly, never through a pipe.
- E2E only with `npm run e2e:remote -- <names>` from a committed SHA; one `--full` at a time. No lane starts the app, a browser or any GUI; apps tested here stay hidden (`--ozone-platform=headless`). Never kill a process by name; stop only what you started. Never touch a file outside the task's **Files**.
- Strings live in `webview/machines-strings.ts` and `webview/conduit-mcp-strings.ts`; muted words use `--text-dim`. Every UI change has an e2e with real mouse and keyboard that asserts visibility and position, and scenes in aero, aero-dark and neon. Only the lead edits `CHANGELOG.md`.
## Out of scope
Guests. Form editors for agents and limit rules. Installing agent CLIs. Logins, secrets, keys. General file access. Network address and port. Library editing on a linked machine. Any MCP tool that changes settings or rules.
## Contracts
The lead commits each block before that slice's lanes open: E1 is Task 1.1, E2 is Task 2.1, E3 is Task 3.1, E4 is Task 4.1.
### E1 — checked stores
```ts
// src/contracts/server-protocol.ts   SERVER_SETTINGS_KEYS gains 'defaultAgentId'
// src/contracts/machine-config.ts  (new)
export const REMOTE_SETTINGS_KEYS = ['conduitMcp', 'autoResume', 'autoRelaunchStale',
  'restoreSessions', 'scrollbackPersistence', 'trackCwd', 'networkSelfName', 'defaultAgentId'] as const satisfies readonly (keyof ServerSettings)[];
export type RemoteSettings = Pick<ServerSettings, (typeof REMOTE_SETTINGS_KEYS)[number]>;
export type ConfigFile = 'agents' | 'limits';                       // agents.json, limit-rules.json; nothing else can be named
export const CONFIG_FILE_MAX_BYTES = 256 * 1024;
export type Consequence = 'agents_lose_access' | 'native_launch';
// server/domain/server-settings.ts   ServerSettingsStore gains
remoteView(): { rev: string; values: RemoteSettings } | { error: 'unavailable' };
// The store's known-agent predicate comes from the live registry; '' selects no default.
setChecked(baseRev: string, patch: unknown): { ok: true; rev: string } | { ok: false; error: 'stale' | 'unavailable' } | { ok: false; error: 'invalid_value'; key: string };
// server/domain/config-files.ts  (new)
export interface ConfigFiles {
  read(file: ConfigFile): { ok: true; rev: string; text: string } | { ok: false; error: 'unavailable' | 'too_large' };   // missing file: text '' and rev 'absent'
  write(file: ConfigFile, baseRev: string, text: string): { ok: true; rev: string } | { ok: false; error: 'stale' | 'unavailable' | 'too_large' } | { ok: false; error: 'invalid_value'; message: string };
}
```
### E2 — the owner's answer (link minor 15)
```ts
// src/contracts/link-protocol.ts
export const LINK_PROTOCOL = { major: 1, minor: 15 } as const;   export const OWNER_ANSWER_MIN_MINOR = 15;
// RequestMirror.permission gains  detail?: string; choices?: GrantChoice[]; canDenySession?: boolean       (own controllers only; stripped below 15)
// RequestMirror gains             sessionId?: string     (one of its own sessions, and only while a ready Conduit window there shows it; stripped below 15)
// RequestMirror.answer gains      by?: 'you' | 'machine' | 'default'; byMachineId?: string; byName?: string     (stripped below 15)
// RequestAnswerBody gains         grantChoice?: GrantChoice; scope?: 'session'            (sent only to 15 and above)
// src/conduit-mcp/ask-detail.ts  (new)
export const ASK_DETAIL_MAX_BYTES = 4096;
/** What the call would do: target, then every argument as `name: value`. Null when it doesn't fit whole. Control, bidi and zero-width characters show as \u escapes. */
export function askDetail(tool: ToolName, args: unknown, targets: readonly PolicyTarget[], nameOf: (sessionId: string) => string | null): string | null;
// src/conduit-mcp/call-flow.ts
export type AnswerFrom = { kind: 'window'; windowId: number } | { kind: 'owner-link'; machineId: string };
answerPermission(askId: string, answer: PermissionAnswer, from: AnswerFrom): Promise<PermissionAnswerResult>;
// src/conduit-mcp/request-service.ts, src/conduit-mcp/remote-routing.ts
applyRemoteAnswer(requestId: string, answer: RequestAnswerBody, answerId: string, machineId: string, minor: number | null): Promise<RemoteAnswerResult>;   // minor: the controller's; null counts as below 15
```
The controller resolves an answering machine's display name from its own link records using `byMachineId`. It ignores any name received in `byName`.

`detail` is never cut: a partial one would hide what is allowed, so it is left out. It is kept in memory beside the open request, never written to `requests.json`, and gone once the request ends. `mirrorOf()` sends at most 1 MiB of descriptions, oldest request first; one that doesn't fit counts as having none, so the request service always knows what can be allowed. **Allow once** and **Always allow** show only when it is present; `grantChoice` must be one of `choices`. Without it there is **Deny**, and with a `sessionId` also **Open on {machine}**, which opens that agent's terminal here, under "The full request is only in Conduit on {machine}. Answer it there." Without a `sessionId` (no Conduit window there, a lead's routed call, or an older machine) there is only **Deny**, under "The full request can't be shown here, and no Conduit window on {machine} shows it. Open Conduit there to read and answer it." For an older machine the line is "Update Conduit on {machine} to allow this from here."
### E3 — configuration on the wire (link minor 15)
```ts
export const CONFIG_MIN_MINOR = 15;
  | { t: 'config.req'; id: string; op: ConfigOp }                                                                          // lane control
  | { t: 'config.res'; id: string; ok: true; result: ConfigResult }                                                        // lane served
  | { t: 'config.res'; id: string; ok: false; error: ConfigError; message: string; key?: string; consequences?: Consequence[]; current?: ConfigResult }
  | { t: 'config.changed'; revs: Partial<Record<ConfigArea, string>> }   // lane served
// src/contracts/machine-config.ts
export type ConfigArea = 'settings' | 'agents' | 'limits' | 'launchers' | 'setup' | 'sessionRules';
export type ConfigOp =
  | { op: 'settings.get' } | { op: 'settings.set'; baseRev: string; patch: Partial<RemoteSettings>; confirmed: Consequence[] }
  | { op: 'file.get'; file: ConfigFile } | { op: 'file.set'; file: ConfigFile; baseRev: string; text: string }
  | { op: 'launchers.get' } | { op: 'launchers.rescan' } | { op: 'launchers.remove'; id: string }
  | { op: 'launchers.add'; commandLine: string; label: string | null }
  | { op: 'setup.get' } | { op: 'setup.plan'; request: SetupRequest } | { op: 'setup.apply'; planId: string }
  | { op: 'sessionRules.get' } | { op: 'sessionRules.set'; baseRev: string; sessionId: string; assignment: Assignment | null; confirmed: Consequence[] }
  | { op: 'activity.get'; query: ActivityQuery };
export type ConfigResult =
  | { op: 'settings'; rev: string; values: RemoteSettings } | { op: 'file'; file: ConfigFile; rev: string; text: string }
  | { op: 'launchers'; rev: string; launchers: LauncherDTO[]; agents: { id: string; label: string }[] }
  | { op: 'setup'; rev: string; status: SetupStatus } | { op: 'setupPlan'; plan: SetupPlan } | { op: 'setupApplied'; results: SetupResult[] }
  | { op: 'sessionRules'; rev: string; rows: { sessionId: string; assignment: Assignment | null; inheritedPoint: AssignmentPoint; inheritedProfileId: ProfileId }[];
      spaces: { projectId: string; name: string }[]; controllers: { machineId: string; name: string }[] }
  | { op: 'activity'; page: ActivityPage };
export type ConfigError = 'stale' | 'invalid_value' | 'needs_confirmation' | 'unavailable' | 'too_large' | 'not_found' | 'refused';
// src/contracts/server-protocol.ts ; src/protocol.ts ('remote:config' / 'remote:configResult' / 'remote:configChanged' carry the same fields plus requestId)
export type ConfigReply = { ok: true; result: ConfigResult } | { ok: false; error: ConfigError | 'peer_unreachable' | 'peer_incompatible' | 'peer_revoked' | 'no_answer';
  message: string; key?: string; consequences?: Consequence[]; current?: ConfigResult };
'remote.config': { params: { machineId: string; op: ConfigOp }; result: ConfigReply };
'remote.configChanged': { machineId: string; revs: Extract<LinkFrame, { t: 'config.changed' }>['revs'] };                  // event
export const CONFIG_OP_MS = 15_000;                                       // setup.apply: 60_000
```
Every set answers with the new result of its `get`. The parser takes exact keys, known ops and keys only, at most `CONFIG_FILE_MAX_BYTES` of text and 100 Activity rows.
### E4 — the settings target
```ts
// webview/settings-target.tsx  (new)
export interface MachineRef { machineId: string; name: string; state: MachineState }
export type TargetState = { kind: 'ready' } | { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'readonly'; reason: string } | { kind: 'old' };
export interface SettingsTarget {
  machine: MachineRef | null;                                              // null: this computer
  values: RemoteSettings; state: TargetState;
  status(key: keyof RemoteSettings): 'idle' | 'saving' | 'stale' | 'failed';
  set<K extends keyof RemoteSettings>(key: K, value: RemoteSettings[K]): void;
  applyMine(key: keyof RemoteSettings): void; useTheirs(key: keyof RemoteSettings): void; retry(key: keyof RemoteSettings): void; reload(): void;
  config(op: ConfigOp): Promise<ConfigReply>;                              // machine only; null machine answers 'refused'
  mcp: ConduitMcpApi;                                                      // the same API the MCP pages take today
}
export function SettingsTargetProvider(props: { machineId: string | null; children: ReactNode }): JSX.Element;
export function useSettingsTarget(): SettingsTarget;
```
**What an older peer sees.** Below minor 15: no `config.req`, no new keys in mirrors or answers. Choosing that machine shows "Update Conduit on {machine} to manage it here" with **Update** in place of each page; MCP still shows roles and rules, which use minor 5. Every permission from it, also one a lead here caused, has no description and no session: only **Deny**, where it accepts one. An older *controller* keeps its rules and answers, "Allow once" for its own routed calls included, but is sent `grantable: false`, so it offers no "Allow…", and one sent anyway is refused; it never gets `config.changed`.
## Scenarios worked through
| Scenario | Result | Test |
|---|---|---|
| Two controllers change the same key | The first lands. The second gets `stale` with the current values: "Changed on {machine}", the current value, **Apply mine** and **Use {machine}'s** | 1.2, 3.2, 4.2 |
| Two controllers change different keys | The second is `stale`; since its own key is unchanged between base and current, the page re-sends once with the new revision and shows nothing | 4.2 |
| That machine's own window changes the key I'm editing | `config.changed` refreshes the page. A local change is never refused: the machine's own window always shows live values | 3.2, 4.2 |
| Master switch off on a linked machine | Asks first (`agents_lose_access`). Afterwards `config.req`, files, terminals and turning it back on still work | 3.2, 5.6 |
| A setting that would cut the link | Address, port and the drive grant have no operation, so no message can name them | 3.1 |
| Weakening the other machine's safety | `agents.json` and a custom launcher name commands: checked whole, previous file kept, recorded. A native launch mode is confirmed | 1.3, 3.2 |
| A permission too long to show whole, or from an older machine | No Allow here; **Deny**, or **Open on {machine}** when a Conduit window there shows it. An Allow from minor 15 sent anyway is refused there | 2.2, 2.3 |
| This app is newer than its own running server | Keys the server didn't send keep the app's value, so the default agent isn't lost. Its control is disabled with the reason, since a change wouldn't be saved | 1.1, 4.1 |
| I remove all rights from "agents from this computer" | Only this computer's *agents* lose them. The owner's pages keep working, because they don't pass through the rules | 5.6 |
| An agent tries to change settings | No tool or routed call produces these frames. An agent with a shell already runs as the owner (accepted in spec §3) | 3.4 |
| A guest, a TLS peer or a machine I dialed sends one | Refused and recorded as `config.refused`, at most once a minute per peer | 3.2 |
| Link drops during a save | "Not saved" with **Try again**; the page re-reads first, so a change that did land shows as landed | 3.3, 4.2 |
| Settings file there is corrupt or newer | `unavailable`; the page says "{machine} can't save settings" and is read-only. Startup still backs up and recovers a corrupt file locally; remote reads and writes stay unavailable until a restart reads a good file. A newer or unreadable file stays untouched | 1.2 |
| Two windows answer one request | First wins. The other gets `already_ended` and shows "Answered on {machine}" | 2.2, 2.3, 2.4 |
| Machine offline | Last-known values, disabled, with **Reconnect**. After a restart here nothing is known yet: "Reconnect to see {machine}'s settings" | 4.2 |
## Producer/consumer map
| Behavior changed | Produced by | Consumed by | Sides this plan touches |
|---|---|---|---|
| Server settings | `serverSettings.patch`, `setChecked` | domain, scheduler, both windows through `serverSettings.changed` | Both; the local path stays last-writer-wins |
| `defaultAgentId` | Settings, General | `webview/app.tsx:1759,6446`, `empty-state.tsx:69`, `electron/main.ts:5733`, `settings-page.tsx:1270` | Producer moves; consumers still read the mirrored `settings` object, so they don't change |
| `agents.json` | a person, `ConfigFiles.write` | `reloadAgents` (`server/domain/index.ts:571`), launchers, `list_agents` | Both: a write calls `reloadAgents` |
| `limit-rules.json` | a person, `ConfigFiles.write` | watched by `server/domain/limit-rules-file.ts` | Producer only; the watcher picks it up |
| A permission's answer | window, owner link | call flow, grants, request queue, mirrors | All |
| What a permission would do | `openPermission` (`src/conduit-mcp/host.ts:2467`) for local calls, `askOwner` (:3385) for routed ones | mirror, the controller's Needs you | Both. Guests get no mirror |
| A message question's answer | window, owner link | `replyToQuestion` (`src/conduit-mcp/host.ts`), the store's read mark | Both use the one answering function |
| Own-link messaging and monitor | link record, capability switch | `monitor-publisher`, `messaging`, `view-relay` | Producer fixed to on; consumers unchanged |
| Rules | existing policy path | `PermissionsAssignments`, `PermissionsRoles`, `OwnMachinePermissions` | UI only; the last is deleted |
## File map
| Path | Action | Responsibility |
|---|---|---|
| `src/contracts/machine-config.ts` | create | Keys, operations, results, consequences |
| `server/domain/server-settings.ts`, `server/domain/index.ts` | modify | Checked write, revision, moving the default agent; ports |
| `server/domain/config-files.ts`, `src/config.ts`, `src/settings-mirror.ts` | create, modify, modify | The two files; a strict agents check; keys an older server doesn't send |
| `src/conduit-mcp/ask-detail.ts` | create | What a call would do, whole or not at all |
| `src/conduit-mcp/request-service.ts`, `src/conduit-mcp/call-flow.ts`, `src/conduit-mcp/host.ts`, `src/conduit-mcp/remote-routing.ts`, `src/conduit-mcp/remote-requests.ts`, `server/network/requests.ts` | modify | Owner answers; choices in the mirror |
| `server/network/config-serve.ts`, `server/network/config-client.ts` | create | Serve and send operations |
| `src/contracts/link-protocol.ts`, `src/network/link-channel.ts`, `src/contracts/server-protocol.ts`, `src/protocol.ts` | modify | E1 to E3 |
| `server/network/index.ts`, `server/network/c2.ts`, `server/network/audit-log.ts`, `server/services.ts`, `electron/main.ts`, `electron/server-events.ts` | modify | Wiring; audit kinds `config.set`, `config.refused` |
| `src/network/link-file.ts`, `server/network/link-manager.ts` | modify | Own machines always share messages and status |
| `webview/settings-target.tsx`, `webview/machine-mcp-api.ts` | create | Target; the MCP pages' API for a machine |
| `webview/components/settings-machine-picker.tsx`, `webview/components/settings-machine-state.tsx`, `webview/components/config-file-editor.tsx`, `webview/components/conflict-line.tsx` | create | Picker; loading, failed, read-only and old states; file editor; the one conflict control |
| `webview/components/settings-page.tsx`, `webview/components/mcp-section.tsx`, `webview/components/permissions-assignments.tsx`, `webview/components/agent-setup-group.tsx`, `webview/components/library-settings.tsx`, `webview/components/link-page.tsx`, `webview/components/add-machine-dialog.tsx` | modify | Pages read the target; links to the one place; approval text |
| `webview/components/permissions-request-body.tsx`, `webview/components/request-template.tsx`, `webview/components/needs-you-pane.tsx` | modify | Full choices; "Answered on {machine}" |
| `webview/components/own-machine-permissions.tsx`, `webview/link-capabilities.ts` | delete or trim | Replaced by the MCP pages; keep only what guests use |
| `webview/app.tsx`, `webview/styles.css`, `webview/machines-strings.ts`, `webview/conduit-mcp-strings.ts` | modify | Wiring, styles, strings |
| `test/unit/config-files.test.ts`, `ask-detail.test.ts`, `conflict-line.test.tsx`, `network-config-serve.test.ts`, `network-config-client.test.ts`, `settings-target.test.tsx`, `settings-machine-picker.test.tsx`, `machine-mcp-api.test.ts` in `test/unit/`; `test/e2e/net-remote-settings.e2e.mjs`, `test/e2e/net-remote-permissions.e2e.mjs` | create | Tests |
| `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`, existing tests named in tasks | modify | Scenes, notes, changed cases |
## Surfaces
`delegated` means `no reference: the owner delegated design choices (LM-D6)`. The owner signs off the captured scenes before release.
| # | Surface and state | Layout and tokens | Scene | Reference |
|---|---|---|---|---|
| 1 | Picker, closed and open | Top of the Settings nav, full width, existing select geometry; each option has the name and its state in words in `--text-dim`; long names truncate, full name in the tooltip | `settings-picker`, `settings-picker-open` | no reference: delegated |
| 2 | General, linked machine | Heading "General on {machine}"; machine-level groups only, plus machine name and scrollback | `settings-machine-general` | no reference: delegated |
| 3 | Loading, failed, offline, older machine | Page frame with placeholders; message with **Try again**; values disabled with **Reconnect**; update line with **Update** | `settings-machine-loading`, `-failed`, `-offline`, `-old` | no reference: delegated |
| 4 | A control, stale or not saved | `ConflictLine` under the control: "Changed on {machine}: {current}" with **Apply mine** and **Use {machine}'s**, or "Not saved" with **Try again** | `settings-machine-stale`, `settings-machine-unsaved` | no reference: delegated |
| 5 | Agents and limits as files | Editor filling the page; **Save**; error under it naming the entry | `settings-machine-agents-file` | no reference: delegated |
| 6 | Confirm a consequence | Existing confirm dialog: agents from this computer lose access, or a native launch mode turns on | `settings-machine-confirm` | no reference: delegated |
| 7 | MCP, Agents: the two questions | Two headed groups: "What agents on {machine} may do there", "What agents from {controller} may do on {machine}" | `settings-mcp-two-questions` | no reference: delegated |
| 8 | MCP, Roles, with a machine picked | Today's page, heading names the machine | `settings-mcp-roles-machine` | `design/reference/library/settings-mcp-roles-library.png` (layout of the page) |
| 9 | Library, linked machine | One paragraph and **Show this computer's library** | `settings-library-machine` | no reference: delegated. `design/reference/library/settings-library.png` stays the reference for this computer |
| 10 | Links tab and machine page | No switches or rules; one line "Permissions" that opens MCP on that machine | `settings-links-plain`, `links-machine-permissions` | no reference: delegated |
| 11 | Remote permission request, full choices; answered elsewhere | As the local request, with the description in a code block above the buttons; without one, **Deny**, the reason, and **Open on {machine}** if it can be answered there; ended row "Answered on {machine}" | `links-request-remote-choices`, `links-request-no-detail`, `links-request-answered` | no reference: delegated |
| 12 | Add a machine, approval text | Added sentence: "This shares your spaces and gives this computer full control of {machine}." | `links-add-full-control` | no reference: delegated |
## Slices
**What can start now:** Task 1.3, once the first commit of Task 1.1 (`ConfigFile`) is in. Everything else waits until M1's alerts, two-way and width lanes are merged. No script is needed.
### Slice 1: Stores that can refuse
**Check:** `npx vitest run test/unit/server-settings-migration.test.ts test/unit/config-files.test.ts test/unit/limit-rules-file.test.ts test/unit/settings-mirror.test.ts test/unit/contracts.test.ts` passes and `npm run verify:quick` exits 0. The default agent keeps its value; nothing else is visible.
**Parallel groups:** G1: T1.2 · G2: T1.3 · Serial: T1.1 first
**Claims (serial lane):** `src/contracts/server-protocol.ts` (M1 S1, S4). No other file here is in an M1 slice.
#### Task 1.1: Contract E1 (lead)
**Files:** First commit, now: create `src/contracts/machine-config.ts` with `ConfigFile` and `CONFIG_FILE_MAX_BYTES`. Second, after M1's lanes: its other E1 parts, `src/contracts/server-protocol.ts`, `src/settings-mirror.ts`. Test `test/unit/contracts.test.ts`, `test/unit/settings-mirror.test.ts`.
- [ ] 'the remote keys leave out the network address, port, and old policy keys' — an exact list, so a new server key must be decided on. `defaultAgentId` joins the server keys. 'a key the server didn't send keeps the app's value': `mirrorServerKeys` copies `server[k]` even when it is undefined (`src/settings-mirror.ts:10`), so an older server would wipe the default agent. It now skips keys the server's object doesn't own; a key sent as `''` still lands.
#### Task 1.2: Settings (G1)
**Files:** Modify `server/domain/server-settings.ts` and wire its known-agent predicate to the live registry where the store is built in `server/domain/index.ts`. Test `test/unit/server-settings-migration.test.ts`.
- [ ] 'an existing server file without defaultAgentId takes it once from settings.json'; a later change to `settings.json` doesn't win; with neither file it is `''`.
- [ ] 'setChecked refuses an old rev and changes nothing'. 'a value coercion would alter is invalid_value with its key': an unknown `autoResume` mode, a machine name `printableName` rejects, a number for a boolean. 'a key outside the remote list, `autoResumeMessage` too, is invalid_value'. 'a file that can't be written is unavailable, and memory keeps the old value'. `setChecked` accepts only a known agent id or `''` for `defaultAgentId`; `patch` keeps its behaviour for the local window.
#### Task 1.3: The two files (G2)
**Files:** Create `server/domain/config-files.ts`. Modify `src/config.ts` (export `checkAgentsText(text: string): { ok: true; defs: AgentDefinition[] } | { ok: false; message: string }`, built on `parseEntry`). Test `test/unit/config-files.test.ts`.
- [ ] 'one bad agent entry refuses the whole file and names it', as do a duplicate id, more than `MAX_AGENTS`, and text that isn't an array; the loader at start stays forgiving.
- [ ] 'limit rules: corrupt, newer version or any invalid rule is refused with its id' through `parseLimitRulesFile`.
- [ ] 'a write keeps the previous text in `agents.previous.json`, is atomic, and is refused when the file changed since the base'. 'a link in place of the file is unavailable'.
### Slice 2: Answer anything from the controller
**Check:** `npx vitest run test/unit/ask-detail.test.ts test/unit/request-service.test.ts test/unit/request-remote.test.ts test/unit/remote-requests.test.ts test/unit/network-requests.test.ts test/unit/conduit-mcp-host.test.ts` passes and `npm run verify:quick` exits 0, then `npm run e2e:remote -- net-requests permissions-requests permissions-request-ui`. A security review of the slice passes before it merges.
**Parallel groups:** G1: T2.2 · G2: T2.3 · Serial: T2.1 first, T2.4 last
**Claims (serial lane):** `src/contracts/link-protocol.ts` (M1 S1, S2, S5), `server/network/requests.ts` (M1 S5), `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`. T2.2 alone owns `server/services.ts` (M1 S1), and changes one line of `server/network/requests.ts` (:258) before T2.4 opens it.
#### Task 2.1: Contract E2 and the description (lead)
**Files:** Create `src/conduit-mcp/ask-detail.ts`. Modify `src/contracts/link-protocol.ts`, `src/conduit-mcp/request-types.ts` (`RemoteRequestFacts` gains the same keys). Test `test/unit/link-protocol.test.ts`, `test/unit/ask-detail.test.ts`.
- [ ] 'the new answer and mirror keys parse; a bad grant choice or a detail over the cap gives null'. The minor moves to 15 here; Slice 3 adds its frames to the same minor, so no build is released between the two.
- [ ] 'every argument appears, in a fixed order, with the target session's name or the path'. 'send_input shows its text with Enter and escape characters visible'. 'a newline, a bidi mark or a zero-width character can't fake a second line or hide text'. 'one byte over the cap gives null, never a cut text'.
#### Task 2.2: The owner's answer, end to end in one process (G1)
**Files:** Modify `src/conduit-mcp/request-service.ts` (`mirrorOfRecord` :134, `applyRemote` :713, the local answer :907, `applyRemoteAnswer` :1034), `src/conduit-mcp/call-flow.ts` (`answerPermission` :749), `src/conduit-mcp/host.ts` (`onPermissionAnswer` :1380, `openPermission` :2467, `askOwner` :3385 and its pending record :3482, `answerRemote` :4077, `mcp:requestAnswer` :5617, the port :5787), `src/conduit-mcp/remote-routing.ts` (:270), `server/services.ts` (:505, which must await), `server/network/requests.ts` (:258 passes `peerMinor`), `server/mcp/presence.ts`, `server/mcp/index.ts` (:176). Test `test/unit/request-service.test.ts`, `test/unit/request-remote.test.ts`, `test/unit/conduit-mcp-host.test.ts`, `test/unit/server-mcp-presence.test.ts`; port stubs in `test/unit/network-service.test.ts:569`, `network-link-manager.test.ts:846`, `network-messaging.test.ts:83`, `network-messaging-ids.test.ts:104`.
One task, because the return type changes through all of these at once. Three commits, each green: (a) the promise, with no change in behaviour; (b) who may answer; (c) the other kinds. It is longer than 10 minutes and isn't split across lanes.
- [ ] (a) 'the same answerId twice is applied once, also while the first is still saving': the dedupe map holds the promise.
- [ ] (b) **Proof for "the controller can't answer a permission raised by a linked machine's own agent" (ASSUMED):** 'an owner's link answer resumes the waiting call' — FAILS today with "answer it on …". **If it passes**, stop: the spec's premise is wrong.
- [ ] (b) 'the mirror carries the detail and choices; `requests.json` never does'. 'an Allow for a permission whose detail didn't fit its own cap or the 1 MiB total is refused and nothing runs; a Deny works'. 'an owner-link answer works with no window open'. 'another window still can't answer a permission it doesn't show'.
- [ ] (b) **'a lead's routed call carries its description too'**: `askOwner` gets only targets today, so `PendingRemotePermission` gains `args`, filled from `rawArgs` in `callAsRemote`. Without this, Allow would disappear for the one kind that can be allowed remotely now.
- [ ] (b) 'the mirror names the session only while a ready window shows it, and is sent again when that changes': the presence mirror calls a new `onReadyChange()` when a window becomes ready, resets, disconnects or changes its sessions.
- [ ] (b) **'an answer to a mirrored request needs a known, ready window'** — sender 0, `NO_OWNER_WINDOW`, an unknown window and one that isn't ready each get `not_answerable`, and nothing is sent. The check is the one `mcp:remoteEdit` has.
- [ ] (b) 'Always allow stores the chosen grant here, with the same targets as a local answer'; a choice not in `choices` is `invalid_args`. **'a controller below minor 15: a lasting grant is refused and stores nothing, Allow once on its own routed call still runs it'**, also with minor null; the request stays open after the refusal. The constant `REMOTE_GRANT` goes.
- [ ] (c) 'a message question answered over the link sends the reply once and marks it read'. 'a scheduler ask runs its action once'. Both use the function the window uses, now taking `by: AnsweredBy`. 'two answers at once: one lands, one is already_ended'. 'another controller's routed permission is still refused'.
- [ ] **Guard: 'no MCP tool can answer a request'** — with one permission and one question open, call every tool in `TOOL_NAMES`, locally and routed, with that request's id in each string argument: both stay open, and no `request.answer` is sent.
#### Task 2.3: What the controller shows (G2)
**Files:** Modify `src/conduit-mcp/remote-requests.ts` (`checkRemoteAnswer` :200), `webview/components/permissions-request-body.tsx`, `webview/components/request-template.tsx`, `webview/components/needs-you-pane.tsx`. Test `test/unit/remote-requests.test.ts`, `test/unit/status-bar-requests.test.tsx`.
- [ ] 'with a detail: it is shown whole, scrolls in its own box, and the choices are the local ones'. 'without one: Deny, the right sentence for each of the three cases, and Open on {machine} only with a sessionId', and `checkRemoteAnswer` refuses an Allow too. The detail is plain text, never markup. 'ended rows say Answered on {machine}; an offline machine's rows are listed with the buttons disabled and the reason'.
#### Task 2.4: Wiring and e2e (lead, serial)
**Files:** Modify `server/network/requests.ts` (below 15, strip the new keys and send `grantable: false`), `test/unit/network-requests.test.ts`, `test/e2e/net-requests.e2e.mjs`, `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`.
- [ ] 'a peer at minor 14 gets none of the new keys, gets grantable false, and isn't sent any new answer key'. '200 requests with full details still fit one frame'.
- [ ] 'read the command on A, approve with the keyboard; B's agent continues and B's row says Answered on A'. 'Always allow on A: the next call on B doesn't ask'. 'both answer together'. Scenes for surface 11.
### Slice 3: Configuration over the link
**Check:** `npx vitest run test/unit/network-config-serve.test.ts test/unit/network-config-client.test.ts test/unit/link-protocol.test.ts test/unit/link-channel.test.ts test/unit/network-service.test.ts` passes and `npm run verify:quick` exits 0.
**Parallel groups:** G1: T3.2 · G2: T3.3 · Serial: T3.1 first, T3.4 last. Needs M1's lanes and M2 Slice 3 merged.
**Claims (serial lane):** `src/contracts/link-protocol.ts`, `src/network/link-channel.ts`, `server/network/c2.ts`, `server/network/index.ts` (M1 S1, S4, S5), `src/contracts/server-protocol.ts`, `src/protocol.ts`, `electron/server-events.ts`, `electron/main.ts` (M1 S1, S4), `server/services.ts` (M1 S1), `server/domain/index.ts`
#### Task 3.1: Contract E3 and the proof (lead)
**Files:** the four contract files, `src/contracts/machine-config.ts`, `server/network/audit-log.ts`. Test `test/unit/link-protocol.test.ts`, `test/unit/link-channel.test.ts`.
- [ ] **Proof for "no link message carries server settings, launchers, limit rules or library" (ASSUMED):** list every `t` in the lane table and check no frame before this commit has a settings key. Library *calls* do exist (`library.call`, minor 11): the spec row is corrected to "library configuration".
- [ ] 'each op parses; an unknown op, key or file gives null'; `networkPort` in a patch gives null. Lanes: control, served, served.
#### Task 3.2: Serving (G1)
**Files:** Create `server/network/config-serve.ts`. Test `test/unit/network-config-serve.test.ts`.
**Produces:** `createConfigServe(deps: { controller(machineId: string): { name: string } | null; controllers(): string[]; settings: Pick<ServerSettingsStore, 'remoteView' | 'setChecked'>; files: ConfigFiles; reloadAgents(): void; launchers: LaunchersPort; setup: SetupPort; rules: SessionRulesPort; activity(query: ActivityQuery): ActivityPage; send; audit; setTimer }): { request(machineId: string, f): Promise<void>; changed(area: ConfigArea): void }`; the three ports are declared and exported here and hold the methods that `launchers.*`, `mcp.setup*` and `PolicyService.saveAssignment` have today.
- [ ] 'a guest, a TLS peer, a machine I dialed and a revoked link are refused, audited, and no store is touched', for every op in the list.
- [ ] 'turning the master switch off and turning on a native launch mode each need their own confirmation; nothing else does'. 'with the master switch off every op still works'.
- [ ] 'stale carries the current value'. 'a saved agents.json is live at once'. 'sessionRules.set is limited to a session on this machine, and refuses a rule for another point'.
- [ ] 'each change is one config.set with the key or file name and the controller's name; the value, the file text and the message text appear in no log line'. 'a local change sends config.changed to every controller, at most every 250 ms, and to none below 15'.
- [ ] 'the domain's checked settings port refuses a made-up default agent id and accepts an id from the live registry'.
#### Task 3.3: Sending (G2)
**Files:** Create `server/network/config-client.ts`. Test `test/unit/network-config-client.test.ts`.
**Produces:** `createConfigClient(deps): { request(machineId: string, op: ConfigOp): Promise<ConfigReply>; result(machineId: string, f): void; changed(machineId: string, f): void; linkDown(machineId: string): void }`.
- [ ] 'older peer: peer_incompatible, nothing sent'. 'link down: peer_unreachable, and pending requests end at once'. 'no answer in 15 s is no_answer, and nothing is re-sent'. 'an answer from another machine is dropped'.
#### Task 3.4: Wiring and the agent guard (lead, serial)
**Files:** the claimed wiring files. Test `test/unit/network-service.test.ts`, `test/unit/conduit-mcp-machine-tools.test.ts`.
- [ ] 'remote.config reaches the peer and back'; Electron forwards it only from a window that is ready. Guard: 'no MCP tool or routed call produces config.req, policy.push or request.answer', by running every tool against a recording sender; the tool list has no name that writes settings or rules. Task 2.2 has the matching guard for answers.
### Slice 4: The picker and the machine's pages
**Check:** `npm run e2e:remote -- net-remote-settings settings-fit settings-library` passes.
**Parallel groups:** G1: T4.2 · G2: T4.3 · Serial: T4.1 first; T4.4, T4.5 last
**Claims (serial lane):** `webview/app.tsx`, `webview/styles.css`, `webview/machines-strings.ts` (M1 S1, S3 to S5), `webview/components/settings-page.tsx` (in no M1 slice), `src/protocol.ts` (M1 S1, S4), `electron/main.ts` (M1 S4), `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`
#### Task 4.1: Contract E4 (lead)
**Files:** Create `webview/settings-target.tsx` with this computer's target only. Modify `webview/components/settings-page.tsx` (General's machine controls :1270-1363 and McpTab's master switch read it), `src/protocol.ts` (`state` :539), `electron/main.ts` (:1603, :2516), `webview/app.tsx`. Test `test/unit/settings-page-shell.test.tsx`.
- [ ] 'with no linked machine Settings is unchanged', against the existing cases. `mcp` is `useConduitMcp()`.
- [ ] 'default agent is disabled with "Conduit's background server is older. Restart it to change this." while that server doesn't send the key': `onServerSettings` (`electron/main.ts:2516`) records which server keys are missing and `state` carries them as `missingServerKeys?: (keyof ServerSettings)[]`. 'enabled again once a newer server connects'.
#### Task 4.2: A machine's target (G1)
**Files:** Modify `webview/settings-target.tsx`. Test `test/unit/settings-target.test.tsx`.
- [ ] 'saving, then the new value'. 'stale on my key shows the conflict line; Apply mine re-sends on the new revision, Use {machine}'s keeps theirs; stale on another key re-sends once'. 'a failure shows Not saved with the cause and Try again in the same line'. 'needs_confirmation opens the dialog; cancel reverts'. 'offline is read-only with the last values; unknown after a restart'. 'switching machines drops answers for the old one'. 'config.changed re-reads, but not over a value being saved'.
#### Task 4.3: Picker, states, file editor (G2)
**Files:** Create `webview/components/settings-machine-picker.tsx`, `webview/components/settings-machine-state.tsx`, `webview/components/config-file-editor.tsx`, `webview/components/conflict-line.tsx`. Test `test/unit/settings-machine-picker.test.tsx`, `test/unit/conflict-line.test.tsx`.
**Produces:** `SettingsMachinePicker(props: { machines: readonly MachineRef[]; value: string | null; onChange(machineId: string | null): void })`; `ConfigFileEditor(props: { file: ConfigFile; target: SettingsTarget })`; `ConflictLine(props: { machine: string; state: { kind: 'stale'; current: string | null; onApplyMine(): void; onUseTheirs(): void } | { kind: 'unsaved'; message: string; onTryAgain(): void } })`, the only line for a change that didn't land, used by settings, the file editor and rules.
- [ ] 'combobox with listbox: arrows, Enter, Esc, Home, End, type-ahead; focus stays on it; "Settings for {machine}" is announced politely once'. 'absent with no machine; a machine that only controls me isn't listed'.
- [ ] 'leaving an edited file asks first'. 'the error names the bad entry and keeps my text'. The editor is a plain text area with the code font, not Monaco, so no new global styles.
#### Task 4.4: Pages (lead, serial)
**Files:** Modify `webview/components/settings-page.tsx`, `webview/components/library-settings.tsx`, `webview/app.tsx`, `webview/styles.css`, `webview/machines-strings.ts`. Test `test/unit/settings-page-shell.test.tsx`, `test/unit/library-settings.test.tsx`.
- [ ] 'a machine picked: only General, Agents and launchers (new tab id `agents`), Usage limits (`limits`), Library, and MCP once Slice 5 adds it'; on a tab that isn't listed, General opens. 'the heading names the machine'. 'window settings, reset and shortcuts never appear'.
- [ ] 'removing the picked machine returns to This computer'. 'closing Settings forgets the pick', so the next visit can't change the wrong machine. Custom launchers add, remove and rescan there.
#### Task 4.5: E2E and scenes (lead, serial)
**Files:** Create `test/e2e/net-remote-settings.e2e.mjs`. Modify `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`.
- [ ] 'turn auto-resume off on B by keyboard: B's own Settings shows it, B's Activity names the key and A'. 'change it on B first: A shows "Changed on B"; Apply mine and Use B's each work'. 'turn the master switch off: it asks first'.
- [ ] 'add an agent to B's agents.json: save, then it is in B's start list'. 'stop B: values disabled; start B: live again'. 'a server at minor 14 shows Update and logs no refused frame'. Scenes 1 to 6 and 9.
### Slice 5: Permissions in one place
**Check:** `npm run e2e:remote -- net-remote-permissions net-policy permissions-remote-ui permissions-session net-agent-setup net-machines-ui` passes.
**Parallel groups:** G1: T5.1 · G2: T5.2 · Serial: T5.3, T5.4, T5.5, T5.6
**Claims (serial lane):** `webview/components/settings-page.tsx`, `webview/app.tsx`, `webview/styles.css`, `webview/components/link-page.tsx` (M1 S4), `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`. T5.1 alone owns `src/network/link-file.ts`, `server/network/link-manager.ts` and `server/network/c2.ts` (M1 S4, S5)
#### Task 5.1: Own machines always share (G1)
**Files:** Modify `src/network/link-file.ts`, `server/network/link-manager.ts` (`setCapability` :1187), `server/network/c2.ts` (:277). Test `test/unit/network-link-file.test.ts`, `test/unit/network-link-manager.test.ts`.
- [ ] 'a stored off for messaging or monitor on an own link is turned on at load, recorded once, and sent on the next connection'. 'a guest's values are untouched'. 'switching either off for an own machine is refused'. 'an own machine on an older build that still has it off works as today'.
#### Task 5.2: The MCP API for a machine (G2)
**Files:** Create `webview/machine-mcp-api.ts`. Test `test/unit/machine-mcp-api.test.ts`.
**Produces:** `machineMcpApi(base: ConduitMcpApi, machine: MachineRef, config: SettingsTarget['config']): ConduitMcpApi`.
- [ ] 'roles, default, cli and peer edits go to remoteEdit; one session's to sessionRules.set; grants to revokeGrant with the machine; activity to activity.get'. 'a rule's space shows its name from `spaces`, or "a space on {machine}"'.
- [ ] 'preview, replay and activity lookup answer null for a machine' and the remote adapter omits Allow once. Hide these controls because they need that machine's own window.
#### Task 5.3: The two questions (serial)
**Files:** Modify `webview/components/permissions-assignments.tsx`, `webview/components/mcp-section.tsx`, `webview/components/agent-setup-group.tsx`, `webview/settings-target.tsx`, `webview/conduit-mcp-strings.ts`. Test `test/unit/settings-mcp-tab.test.tsx`.
- [ ] 'two groups with the machine's names; one row per controller; on This computer too'. 'a rule conflict shows ConflictLine', in place of the old panel's two buttons and words. 'offline: a drafted rule says Waiting for {machine}, and nothing else offline can be edited'.
- [ ] 'setup shows that machine's CLIs and applies there'; a plan is asked for again if its id is refused.
#### Task 5.4: Remove the old place (serial)
**Files:** Delete `webview/components/own-machine-permissions.tsx`. Modify `webview/link-capabilities.ts`, `webview/components/settings-page.tsx` (`LinksTab` :389), `webview/components/link-page.tsx` (:359), `webview/app.tsx` (:6015). Test `test/unit/settings-page-shell.test.tsx`.
- [ ] 'Links lists connections only'. 'Permissions on a machine's page opens MCP, Agents, with that machine picked'. For a machine that only controls this one, it opens This computer at that controller's row.
#### Task 5.5: Say it when adding (serial)
**Files:** Modify `webview/components/add-machine-dialog.tsx`, `webview/machines-strings.ts`, `src/conduit-mcp/host.ts` (the `connect_machine` ask, :3784). Test `test/unit/conduit-mcp-machine-tools.test.ts`.
- [ ] 'the dialog and the agent's ask both say it shares spaces and gives full control'; the ask's text comes from Conduit, never from the agent.
#### Task 5.6: E2E and scenes (lead, serial)
**Files:** Create `test/e2e/net-remote-permissions.e2e.mjs`. Modify `test/e2e/permissions-remote-ui.e2e.mjs`, `test/e2e/net-policy.e2e.mjs`, `test/e2e/visual/shoot.mjs`, `CHANGELOG.md`.
- [ ] 'change B's default role from A with the mouse, then the keyboard; B shows it and records A'. 'deny everything to agents from A, turn B's master switch off, then turn both back from A'. 'a stored off becomes on after the update'. Scenes 7, 8, 10 and 12. The CHANGELOG says messaging and monitoring between your own machines are now always on.
## Verification
- **Per task:** the named failing test, then passing: `npx vitest run <file>; echo "exit=$?"`. **Per lane:** `verify:quick` under the lock. **Per slice:** `npm run verify` on the merged tree, then the **Check**. **Before release:** a clean `npm run e2e:remote -- --full` with no retry-passes on the merge SHA, the scene ledger in three themes, the owner's sign-off, and spec §7 "Full control" and "Answering for a linked machine's own agent" between the owner's two computers.
- **Spec §7 covered:** no picker with no machine (4.3); offline read-only (4.2, 4.5); stale refused unchanged (1.2, 3.2); refusal by direction, audited (3.2); no tool writes settings, rules or answers (2.2, 3.4); older machine (4.5); picker by keyboard with announcement (4.3, 4.5). The rest is M1 or M2.
## Deviation rule
If a task's assumption turns out wrong, that task **stops**, and fixing the misaligned piece becomes the work. Never a shim, second copy, special case, widened type, fallback, or an override patched in place of its source. A contract changes only by a lead commit that every open lane then rebases on. No gate is weakened, skipped or narrowed to get green.
## Risks
- **Permission answers without a window (biggest).** Today's window check is what proves a person answered. The linked machine can't check the controller's window, so the controller must: Task 2.2 requires a known, ready one, and the link accepts answers only over an inbound own SSH connection. Slice 2 needs its own security review before merge.
- **An agent with shell access on a machine counts as that machine's owner**, as spec §3 accepts. Such an agent on the controller could reach Conduit's own pipe or the SSH login and so answer or change anything on the linked machine. Nothing here prevents that. What is guaranteed, and tested in 2.2 and 3.4, is narrower: no MCP tool can answer a request or change a setting.
- `agents.json` and a permission's description can hold a token in an argument. Both cross only to the owner's other machine and are never logged or written there.
- Pages shared by both targets can write to the wrong machine. Held by the heading, forgetting the pick on close, and dropping late answers.
- `src/conduit-mcp/host.ts` is about 5,800 lines and other features edit it. Slice 2 goes in one lane and lands quickly.
## Decisions Needed
- [high] **Library on a linked machine.** The spec lets the picker edit it, but that machine's agents use the controller's library. Default: a read-only note that says so, with a button to this computer's library. The alternative is to change whose library they use.
- [normal] **A linked machine with two controllers: may one answer the other's agent's request?** Default: no, as today; the person answers it on the machine that asked.
- [normal] **Rules can still be drafted while a machine is offline**, though its other settings are read-only. Default: yes, as spec §4 says drafts keep today's behaviour.
- [normal] **Editing `agents.json` can contain secrets in arguments.** Default: shown as it is, since the same person owns both machines.
