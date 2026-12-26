---
status: superseded
date: 2026-12-20
superseded-by: 2026-12-22-network-core.md
---

# Conduit Network

**Tier:** FULL · **Feature type:** UI

**Request:** “Build the Conduit network — Server, Library, Client.”

Device enrollment, session control and Library review each have independent interactions, permissions and failure states.

## 1. Problem frame

The owner moves between Windows, Linux and macOS machines running Claude Code and Codex. A responsive Client gives the owner one place to see their machines, pick up an existing session, start work and inspect what knowledge is active. The Engine on each enrolled machine owns its sessions. A lead session can delegate to a worker on another enrolled machine and receive its report. The owner alone approves Library revisions.

| Requirement | Observable outcome |
| --- | --- |
| R1 · Consistent knowledge | Both harnesses read the same verified Library revision when in sync. The machine identifies its verified and applied revisions, and locally supported instructions, playbooks, rules, hooks, permissions, MCP registrations and memory converge, including removals. |
| R2 · Remote control | The owner can sign in, find and control every eligible session on enrolled machines from a desktop or phone browser. A borrowed computer needs only a browser and a control delegation. |
| R3 · Delegation | A lead can select another machine and harness, launch a worker with a brief, exchange messages and receive one report with durable delivery. The Client shows the relationship and can attach to either session. |
| R4 · Owner approval | An agent can propose a patch. The owner can inspect, reject, or sign and approve the exact revision. Engines verify the history before using it. Friction entries stay separate from approved instructions. |

Design for one owner, three to five machines, tens of sessions and a few hundred small notes. Offline operation as a working mode, other owners, multi-tenant hosting, automatic failover, secrets distribution, code and artifact synchronization, direct device links, composing per-task instructions and per-collection grants are outside this release.

## 2. Behavior and states

### Devices and sign-in

- The Client is distributed independently of the Server that relays traffic and stores the Library. Bootstrap each durable installation with the owner-pinned offline root, a current owner-signed device roster and the latest trusted Library checkpoint from a trusted source. The owner names each device and chooses the roles it needs. A device proves possession of its key against a fresh, single-use challenge. Sign-in opens the network only after current authorization succeeds.
- The roster distinguishes Engine, control and approval roles. Each enrollment has explicit expiry. Device detail shows role, enrollment status, expiry and last contact. Engine detail also shows OS, configured harnesses, offered projects and Library sync state. Existing Engine permissions still apply inside an enrolled machine. Client control and Engine orchestration are separate capabilities.
- For a borrowed browser, a trusted owner device authorizes an expiring control delegation bound to the borrowed browser's ephemeral key. The borrowed browser shows “Request temporary control,” then a one-time request reference and Cancel. The trusted device opens Devices › Temporary requests, matches the reference, reviews the control scope and 15-minute expiry, then approves or denies. The requesting browser shows pending, denied, canceled or expired, and can start a fresh request from any terminal state. After approval it displays remaining time and signs out on expiry or reload. Cancel or reload invalidates the local request and discards the ephemeral key. Device approval signing is available in a supported durable desktop or phone browser with an enrolled approval role and encrypted key store. Keys and credentials stay in memory, along with any visible session data. It can browse the session directory and control sessions within its delegation. Library, approval and enrollment controls require a durable device with the corresponding access. Sign-out or revocation ends control and clears sensitive in-memory views.
- A lost device is removed with an updated owner-signed roster. Peers enforce the update on receipt, terminate its active access and reject further operations. Show local import as the immediate recovery option on a peer if the Server can withhold updates. A new root-signed checkpoint is required for verifying history after approval-signer revocation. Trust expiry pauses remote operations and new verified updates until recovery. The last verified Library remains available locally. Explain this availability cost in Devices. The owner opens the device record, confirms removal, imports the new root-signed roster into a trusted installation and checks the version shown by each peer. After approval-signer revocation, Devices offers “Import recovery checkpoint” and shows which peers still need it. A rejected or older import preserves trust state and shows the required version or checkpoint.

### Sessions

- The tree shows machines and their sessions with machine label, harness, status, and parent/child relationship across machines. Keep stable identities when labels coincide. An offline machine retains its last known entries labeled with last contact. No selection opens a prompt to pick a session or start one. On a phone the tree and terminal are separate views with a clear return to the tree.
- Start a session by choosing an online machine, supported harness and offered project or workspace. The Engine validates current local policy before launch. Display Starting until the Engine reports the outcome, then reveal the created session with the terminal ready for the owner to give the lead its first task. If outcome is uncertain, keep the attempt visible and offer “Check launch status” using the same request ID. The owner can leave the view while it resolves. Stop becomes available only after the Engine identifies the created session. Launch remains a single operation across retry.
- Opening a session attaches to its current terminal view and then live output. The Client supports terminal input, resize, scrollback and answering prompts. Multiple views observe the same session and geometry. Follow the Engine's active attach size and input ownership. Show observer state and the explicit action to take control where authorized. The Engine serializes takeovers. Only the latest granted controller sends input or owns resize. The previous controller receives “Viewing only” immediately and can request control again. Local policy can deny takeover, with the viewer remaining attached as an observer. Closing a tab detaches. An explicit stop action identifies the machine and session and asks for confirmation.
- If attachment drops, keep the selected session and mark the last visible output disconnected. Pause input and resize. Reconnecting obtains a fresh snapshot and live output from that session, with no replay of user keystrokes. Rechecking permissions and session existence precedes each new attach. A relay outage leaves local sessions running and pauses remote session control.

### Delegation and reports

- A lead lists enrolled machines and supported harnesses through its per-session MCP tools. It requests an eligible target with a request ID, harness, workspace and brief. The target Engine checks current enrollment, caller capability and its local policy and starts a worker under the lead's identity in the session tree. The brief can name a project Git remote and ref. The worker uses the project's own access and verifies the ref is available before doing the requested work.
- A target records the outcome for each requester and request ID across restarts. Retrying an identical launch returns the same attempt and eventual session. A reused ID with a different request fails. Unknown launch outcome stays visible as pending reconciliation. A disconnected target cannot accept a new launch.
- Lead and worker exchange encrypted messages. Reports enter the worker Engine's durable outbox if the Server is unreachable. Once received, the Server holds the encrypted report until the receiving Engine records it and acknowledges delivery to the requester's inbox. A temporarily offline requester keeps its destination. An ended or deleted requester routes the report to an authorized owner inbox, reachable from Sessions › Reports on a durable Client with the owner’s control role. Each report shows the worker, originating request and delivery state. The inbox records receipt before acknowledging it. “Waiting for delivery” and “Recipient key changed” distinguish normal delay from a need to re-encrypt, and “Retry delivery” reuses the existing report ID when a currently authorized destination is available. Only the owner can open this inbox. If the recipient key was removed or rotated, report delivery remains unresolved until the sender can resend to a currently authorized recipient. Preserve visibility of the unresolved attempt.

### Library and friction

- The Server holds one authoritative Git history of approved content. Browse the verified revision as a flat collection of folders and files with indexed descriptions, search and a safe text or Markdown view. Include playbooks, memory, project notes, references, settings and unsorted notes. Show revision and whether the view is current or last verified. Raw workspace and credential paths are outside the Library.
- On a durable Client, the owner can draft additions, edits or deletions against the verified current revision. Agents submit patches through their Engine against their mirrored revision. The review queue shows author, base, changed files and status. For additions, deletions, renames and settings alike, the reviewer can see the complete change and the exact parent and candidate under review. Render content as data, including Markdown links, diff text and settings values. Owner edits go through the same explicit review and signing step.
- Approval needs an enrolled approval device, fresh trust and explicit unlock of the encrypted local signing key after review. Sign the immutable candidate shown in the diff. Only promote it if its parent is still the current head. A changed base yields Stale and requires a newly prepared candidate and fresh review. Rejection records a decision without updating the revision. An approval retry retrieves or completes the same decision. On navigation, closing a draft with unsaved edits offers “Keep editing” or “Discard draft.” Failed save retains the draft in the current Client. A completed save moves focus to its review item. Closing a review leaves the approved head intact.
- Append-only Friction appears in its own Library view ordered by time. An agent records an incident through MCP and sees queued or recorded status. Deduplicate deliveries by entry identity. Friction is human-readable evidence and remains outside proposals, approved revisions, indexes used for agent instructions and materialization. Proposals, friction and reports retain their outbox state through restart.
- The signed Library becomes the sole writable source after explicit migration. Import the approved snapshot through the same signed approval path, retire previous writes as part of cutover, and switch agent instructions from editing a local clone to submitting proposals. Treat legacy sources as separate until cutover. Use disposable profiles and a fixture Library for development and acceptance.

### Engine sync and effective settings

- On connect and on revision notice, an Engine verifies new history from its pinned checkpoint and accepts only authorized, linear history. Local MCP reads use the last verified mirror without a round trip. The mirror is read-only to agents. An invalid or stale update leaves the last verified content intact and exposes why the update was refused.
- Materialize to configured local harness profiles and roots only. Map machine-specific paths locally, and skip harnesses absent from that profile. A shared revision defines the same policy and content while local paths and installed harnesses vary. Show configured, skipped, applying, applied, conflicting and stale states by machine and harness.
- Manage instruction blocks and explicitly tracked values and files. When a revision removes a block, key, list entry, managed file or registration, remove its previously managed contribution. Preserve unrelated local values and detect concurrent edits or a changed managed value before overwriting it. Surface the target and recovery action, such as resolving the conflict locally and retrying. Guard replacement on each platform, including Windows sharing errors, and resume or recover interrupted writes. Report an applied revision only when all applicable targets are current.
- Record each session's start revision. Show last materialized revision and distinguish settings the harness may live-reload from instructions or settings that take effect at next launch. Show unknown effective state where the harness cannot confirm reload or local precedence. New network launches during an incomplete write wait for recovery or fail with the sync reason. An offline machine with a complete last applied revision can continue its existing local work.

The specification defines forward behavior. Compatibility proof will exercise the existing Engine entry points and local terminal lifecycle. No runtime baseline is asserted here.

## 3. Data and interface contract

| Data / state | Producer | Consumer | Both in scope? |
| --- | --- | --- | --- |
| Owner root pin, versioned roster, trusted checkpoint and expiry | Offline owner enrollment and recovery workflow | Server, Client, Engines | Yes |
| Challenge, device proof and temporary delegation | Server, device, authorizing owner device | Server admission and enrolled peers | Yes |
| Heartbeat and machine, project, harness and session metadata | Engine | Server directory, Client tree, lead MCP | Yes |
| Attach, resize and terminal input | Authorized Client | Target Engine and existing session runtime | Yes |
| Initial terminal snapshot and ordered output | Target Engine and existing session runtime | Authorized Client | Yes |
| Launch ID, brief, parent relation, start outcome and agent messages | Client or authorized lead; target Engine | Server as router and metadata registry, Engines and Client | Yes |
| Report, routing outcome and delivery acknowledgment | Worker Engine, Server mailbox, recipient Engine or owner Client | Requester inbox, owner inbox and sender status | Yes |
| Code and artifacts referenced in a brief | Project Git or artifact system | Worker in its configured workspace | No. Existing project access and availability are prerequisites. Conduit transports the reference in the brief and reports a missing ref or unavailable workspace. |
| Proposal patch, base, author and decision state | Agent Engine or owner Client; approval workflow | Server queue and owner review | Yes |
| Draft and exact candidate preview | Owner Client editor and verifier | Owner review and approval signer | Yes |
| Exact candidate, approval signature, immutable commit and changed notice | Approval Client and Server store | Server promotion, Client reads and Engine verifier | Yes |
| Verified mirror | Engine verifier | MCP reads and materializer | Yes |
| Managed settings and files | Engine materializer | Local Claude Code and Codex profiles | Yes |
| Applied revision and conflict status | Engine materializer | Device detail and session metadata | Yes |
| Friction entry and acknowledgment | Engine outbox and append-only Server store | Friction view and submitting agent's status | Yes |

- Stable identities scope devices, machines, sessions and operations to the network. Client and MCP callers receive explicit states for unavailable, unauthorized, invalid, conflict, stale, expired and pending. Include a retry or recovery affordance where the result permits one. Invalid paths, oversized payloads and unavailable harness or workspace targets fail before execution. Status and error details disclose only what the caller is authorized to see.
- The signed approval binds the network, parent, exact commit, complete canonical content and roster version. Verify the complete new chain from a pinned checkpoint. Persist highest seen trust versions and expiration. Recheck enrollment for each operation. Approval signing keys stay on authorized devices, and root signing stays offline.
- The relay can route and store ciphertext but cannot read terminal bytes, input, briefs, agent messages or reports. Endpoint authentication and encryption bind sender, recipient and purpose and reject replay. The directory and logs carry only necessary operational metadata. Retain Library content on the Server in its approved Git store and keep friction in its separate append-only store.

## 4. Edge cases and failure modes

| Condition | Expected behavior and recovery |
| --- | --- |
| Server unreachable | Directory marks stale, remote actions pause and local sessions continue. Engine shows last verified and applied revisions. Proposals, friction and reports wait durably for delivery. New remote launches fail with retry when connected. |
| Machine reconnects or a session exits while disconnected | Refresh directory from Engine, restore selected session if present, or show Session ended/unavailable with return to tree. |
| Duplicate launch, report, proposal, friction entry or approval | Same operation ID returns the existing result. A conflicting payload for the same ID fails. An unacknowledged result remains pending until reconciled. |
| Stale proposal or simultaneous owner approval | One candidate advances the head. The others require a fresh review against the new parent, including edits to different files. |
| Tampered, rolled back or unverifiable Library history | Keep the last verified revision, expose the verification problem and offer current trust material import or retry as appropriate. |
| Invalid or exhausted enrollment, expired browser delegation | Block new work, end the active remote connection and reauthorize on a trusted device. |
| Zero machines, zero sessions, many sessions | Give the enrollment or start action in the empty case. Keep origin labels visible and provide machine, harness and session filters when populated. |
| Oversized request, bounded mailbox or outbox capacity reached | Show the enforced limit and corrective action. Keep already accepted records visible, reject new records that cannot be stored, and expose a retry path. |
| Partial materialization or local settings conflict | Keep the last complete applied revision visible and identify partial progress. Recover or retry with the same update after the user resolves any local conflict. |
| Engine restart during launch or report delivery | Recover the existing attempt from durable state. A pending record with unknown result stays unresolved until reconciliation, with no second launch on that ID. |

## 5. Defaults and settings

| Decision | Default | Configurable? | Rationale |
| --- | --- | --- | --- |
| Joining the network | Explicit enrollment with minimal role | Yes, via signed roster | Limit control and approval to designated devices. |
| Borrowed browser | 15-minute control delegation in memory | No | A shared browser needs a temporary control surface. |
| Durable roster | Expires within 30 days of signing | Owner can shorten within the bound | Bound the time a peer can keep trusting a withheld roster. |
| Machine availability | Heartbeat every 15 seconds, offline after 45 seconds without contact | Deployment setting | Distinguish a transient delay from an unreachable Engine. |
| Undelivered reports | Retain until durable acknowledgment | No | Prevent loss during a prolonged outage. |
| Launch | Explicit target machine, harness and workspace | Yes, per launch | Prevent accidental work on the wrong machine. |
| Library view | Verified head with applied revision shown per Engine | Browse prior verified revisions where needed for review | A pending update or proposal should never look applied. |
| Stale patch | Fresh review and signature | No | Preserve the exact meaning of approval. |
| Settings scope | Locally configured harnesses and roots | Yes, on each Engine | Platform paths and available profiles differ. |
| Terminal | Show output without opening the mobile keyboard until input is requested | Input activation within each attach | Preserve room for reading and a deliberate transition to typing. |

## 6. Scope and delivery

- MVP demonstration establishes enrollment and a two-Engine relay path, one signed Library revision and one parent/worker/report round trip with disposable data.
- Release scope includes all R1–R4 behavior, with both real harnesses, ownership-aware removal, durable delivery, revocation, friction and responsive Client coverage. The demonstration is an intermediate result.
- Future scope includes composition, per-collection authorization, multiple owners, direct links, native Client packaging and offline mode. Desktop and phone access in this release use the responsive Client.

## 7. Acceptance criteria

- **R1.** When both Engines consume an approved revision, each shall expose its verified and applied revision and both harnesses shall read the expected instructions and settings in a newly started session. When a managed item is removed, each configured profile shall remove that contribution and preserve unrelated edits.
- **R2.** When the owner enrolls and signs in through a qualified browser, the Client shall show both machines and their sessions. When the owner attaches and types, the target Engine shall accept input and the Client shall show the resulting terminal output. If the relay disconnects, the Client shall indicate degraded control and restore the same session without replaying input.
- **R3.** When a lead submits an eligible cross-machine launch and retries after an unknown outcome, the target shall create at most one worker. When a report arrives, it shall remain durable until recipient acknowledgment. If the requester has ended, the owner shall be able to retrieve the report from the owner inbox.
- **R4.** When the owner approves an exact candidate against its current parent from an authorized Client, the Server shall promote that signed commit and Engines shall independently verify it. If the proposal is stale, the Server shall preserve the current revision and the Client shall require fresh review. While a browser has borrowed control delegation, it shall be unable to approve or enroll devices.
- **Access and review.** When a temporary browser is authorized, it shall gain only session control and shall clear credentials and sensitive views on expiry, sign-out or reload. When two attached Clients contend, the Engine shall grant one controller and show the other as observing. When the owner rejects a proposal or an agent logs friction, the approved revision shall stay unchanged. A role denial shall show the owner how to use an enrolled device with that capability.
- **Trust.** If trust expires, a roster is revoked, or history cannot be verified, peers shall reject affected operations and keep the last verified Library available locally. Friction shall never change the instruction revision or trigger materialization.

```gherkin
Feature: Conduit network
  Scenario: Approve one exact revision and remove a managed value
    Given two Engines have applied the same verified revision
    And an agent has proposed removing a managed setting
    When the owner reviews and signs the current candidate on an approval device
    Then both Engines verify and apply the approved commit
    And new Claude Code and Codex sessions see the change in their configured profiles
    And unrelated local settings remain intact

  Scenario: Approval loses a race
    Given two candidates were prepared against the same verified revision
    When one candidate is approved before the other is submitted
    Then the second candidate is shown as stale
    And approval requires review and signing of a newly prepared candidate

  Scenario: A worker report survives disconnection
    Given the owner sees the lead session on machine A in the Client
    When the lead launches a worker on machine B and retries the same request
    Then one worker appears under the lead and the owner can attach to it
    When the worker reports while machine A is offline and the Server restarts
    Then the report is delivered on reconnect and acknowledged after durable receipt

  Scenario: A requester ends before delivery
    Given a worker has produced a report for a requester that has ended
    When the authorized owner opens Sessions Reports
    Then the report is available in the owner inbox and is acknowledged after durable receipt
```

### Required runtime evidence

- Run a real Server, two Engines on **two distinct machines** and a Client through the production relay path, with disposable profiles and a synthetic Library. Record sanitized version, platform, revision and run identifiers. Same-host process tests exercise the gate and cannot substitute for the two-machine run.
- Show both Claude Code and Codex consuming the verified Library, materializing an approved update and removal, launching a worker with a project ref and returning a report. Drive the desktop and phone browser flows. Verify iOS Safari and Android Chrome terminal scroll, soft keyboard, composition, modifiers, input, resize and reattach before claiming phone support.
- Exercise restart and reconnect, unknown launch outcomes, report routing and acknowledgment, concurrent review, invalid signatures, stale and revoked trust, removal conflicts and unrelated setting preservation. Inspect sanitized relay observations to confirm session payloads remain encrypted. Capture success and recovery states for all primary views. Complete the repository and component gates and independent review.

## 8. UI state catalog

Chrome and primary navigation appear immediately. Use in-place skeletons and preserve loaded content while refreshing. Show full-page recovery only when the current view cannot function. Inline failures state the cause and next action.

| Surface | State | What the owner sees and can do |
| --- | --- | --- |
| Devices | First run / signed out / loading | “Sign in” for an enrolled device, “Enroll device” for a new one. Show enrollment and compatibility requirements while loading. |
| Devices | Populated / partial / empty filtered | List roles and expiry, sync by machine and harness, and last seen. Mark details still loading. Clear filters for no matches. |
| Devices | Permission, expired, revoked, missing or connection error | “Device enrollment expired”, “Device revoked”, “Device unavailable” or “Server unreachable” with local import, sign-in, return to list or retry as applicable. |
| Devices | Temporary request / active delegation / expired | Show the request reference with Cancel while pending. Show the countdown and Sign out while active. Offer a fresh request after denial, cancellation, expiry or reload. |
| Devices | Applying / sync conflict | Identify the harness, last applied revision and affected target. Show “Retry sync” after local resolution and expose the reason while recovery is blocked. |
| Devices | Enrollment or import pending / failed | Show operation status with duplicate submit disabled. Preserve non-sensitive form entries on failure. |
| Sessions | First run / empty after action / loading | “Enroll a machine” if none exist. “Start session” for an online machine with none running. “No matching sessions” offers Clear filters. Keep navigation available while loading. |
| Sessions | Populated / partial / offline | Show live tree and terminal when available. Label last known rows offline, and show known rows while refreshing. Show “Reconnecting” with input paused. |
| Sessions | Observer / controlling | “Viewing only” with Take control when allowed. Show “You have control” and a live input indicator after grant. |
| Sessions | Stop awaiting response / failed | Keep terminal and tree visible with “Stopping session.” After failure show the current session state and Retry stop if it still exists. |
| Sessions | Launching / stopping / error / denied / missing | Show progress until the Engine responds. On timeout show pending reconciliation. Give a target-specific failure, retry where valid, and a tree link for missing or ended sessions. |
| Library | First run / populated / partial / loading | “Create note” for an authorized owner on an empty Library, and a read-only empty explanation otherwise. List known files and the revision while previews load. |
| Library | No results / stale / file missing / denied / unavailable | Offer Clear search, verify current revision, return to collection or use an authorized device. On retrieval failure show Retry and keep any verified content clearly marked. |
| Library | Drafting / saving / failed save | Keep the draft while saving. Show saved or failed status without implying promotion. Preserve the draft after failure with retry or discard. |
| Review | Empty / pending / signing / rejected / approved | “No proposals” when the queue is empty. Pending shows exact diff and actions. During signing show progress and guard duplicate submission. Approved shows promoted revision. Rejected shows the recorded outcome. |
| Review | Unlock failed / approval failed | On unlock failure focus the labeled key unlock error and allow retry. On submission failure keep the exact diff and offer retry against the same candidate if current. |
| Review | Stale / denied / invalid / failed / missing | Show a reason and recovery, such as “Review updated changes”, “Use an approval device”, “Unlock signing key”, “Retry” or return to queue. Preserve review context when retry is possible. |
| Reports | Pending / received / recipient key changed | Show route status alongside the report. Offer Retry delivery only if eligible. Show when a new recipient key is required. |
| Friction and inbox | Empty / loading / populated / delayed / failed | “No friction entries” or “No reports”. Show visible records while loading more, clear delivery state where available, and retry on failure. |
| Any surface | Limit reached | Use text to identify the enforced limit and what can be shortened or retried. Keep accepted records and drafts visible. |

## 9. Interaction inventory

All actions have visible controls on touch and keyboard. Pointer hover adds feedback without revealing exclusive actions. No action requires a drag or context menu. Show distinct default, hover, focus, selected and disabled states.

| Component | Pointer and touch | Keyboard | Semantics and focus |
| --- | --- | --- | --- |
| Main navigation and back | Select destination or back | Tab, Enter | Named navigation, current location announced, focus the destination heading on navigation. |
| Sign-in, enrollment, temporary delegation, import and sign-out | Press named actions, enter or select details, confirm role or revocation | Tab through labeled fields, Enter/Space activate, Esc cancel dialog | Forms and dialogs with clear error association, restore focus to invoking control on cancel. |
| Device, project and session lists and filters | Tap row or expander, type or pick filters | Tab into lists, arrows to browse tree, Enter to open, keyboard-operable filter controls | Tree roles with expansion and selection, named filters and Clear filters, announce result count. |
| Start, stop, retry and take control | Tap explicitly labeled action | Tab and activate, Esc cancel confirmation | Announce outcomes, restore focus after cancel, move focus to new session after successful start. |
| Terminal | Scroll, tap Enable input, use touch modifiers, tap Close keyboard to return to reading | Tab to Enable input and press Enter, press Ctrl+Shift+Escape to leave terminal interaction and return focus to Enable input | Named terminal region and input state, accessible terminal reading and subdued status announcements separate from output. |
| Library files, search and editor | Tap navigation or results, edit text, save or discard | Tab, arrows, Enter, documented escape from editor, no keyboard trap | Named search, editor, revision and dirty state. Restore focus after save or cancel. |
| Review queue, diff, approve and reject | Select proposal, navigate changed files, use explicit review, unlock and decision controls | Tab, Enter, accessible diff navigation, Esc cancels unlock | Named review pane and diff, explicit confirmation for decisions, move focus to outcome or next recovery control. |
| Friction and reports | Select row and return to history | Tab, Enter, keyboard back control | Named history lists and detail region, announce changes without stealing focus. |

## 10. Accessibility and internationalization

- Provide visible focus across all themes and forced colors, accessible labels on icon-only controls, text and state icons alongside color, and text contrast of at least 4.5:1. Respect reduced motion. Order focus in reading order. Keep dialog focus inside while open, and restore it on dismissal.
- Use polite announcements for routing, loading, save, approval and reconnect outcomes. Critical feedback remains visible. Terminal output is available via the terminal's accessible reading mode and is excluded from general-purpose live announcements. Additions and deletions in diffs have explicit indicators available to assistive technology.
- At phone widths stack panes and use touch-sized controls. Allow scrolling for long diffs and path values with their full text available. Avoid implying that touch users must hover or use an external keyboard. Verify keyboard navigation, a narrow phone viewport, 200% browser zoom, expanded text and RTL through each primary flow.
- English ships first. Externalize all user-visible and assistive strings, including errors, notifications and accessible names. Use plural-aware counts and locale-aware dates, numbers, countdowns and sorting, and store timestamps as UTC. Use logical directions and test roughly 30% label expansion. Mirror navigation and layout in RTL, while keeping code, terminal text, paths and revisions in their own text direction and preserving old/new order in diffs.

## 11. Design tokens

Reuse Conduit surfaces, text roles, controls, focus conventions and terminal palette. Use semantic roles for primary and muted text, surface and border, interactive focus and selection, success, warning, error, neutral status and diff additions and removals. Support light, dark and forced-colors modes. Status text, explicit diff markers and focus outlines must remain distinguishable without theme colors. Keep wide layouts navigable with panes and reflow to a single pane on phones.

## 12. Assumptions

- Network browsing and control run in a separately distributed responsive Client. Native packaging can follow separately.
- Operational service limits and retention are deployment bounds. Show effective expiry and limit in the corresponding status or failure. Give unresolved durable operations explicit terminal states.
- Library read access on a durable Client follows current enrollment. The borrowed role is confined to session control. Settings adapters use local profile configuration and report uncertain harness-effective values.
- When the worker report cannot yet be encrypted to an authorized orphan inbox recipient, keep its delivery pending with a visible reason until a route is available.
- Use existing project and harness permissions and authorized test profiles. The real-machines acceptance evidence is a build deliverable.

## 13. Decisions Needed

None.

## Self-audit

Coverage checked against the FULL UI template for behavior and roles, producer and consumer scope, failure states, defaults, demo and release proof, state catalog, interaction inventory, accessibility, localization and theme tokens. No present-day runtime claims require measurement. The external project code producer stays outside scope for the reason stated in the contract.
