---
status: superseded
date: 2026-12-16
superseded-by: 2026-12-22-network-core.md
---

# Feature Spec: My linked machines work as one

**Tier:** FULL   **Feature type:** UI (with protocol and server work)

**One-line request:** "When I connect using Conduit to another machine with SSH, I should be able to
see those sessions … under agents within my own environment. I should be able to see the spaces and
the agents that are on that machine … if we don't have full control then what's the point?"

**Terms.** *Controller*: the machine whose Conduit added another over SSH. *Linked machine*: the
machine it added. A machine can have more than one controller. *Own machine*: either one; both belong to the same person. *Guest*: a link to
someone else. Guests are unchanged by this spec.

## 1. Problem frame

- **Job:** work with every agent I run, on any of my machines, from whichever one I'm sitting at.
- **Actor:** one person who owns all the machines. Agents are not actors for any control added here.
- **Success outcomes:**
  - Adding a machine makes its agents and spaces appear in the sidebar with no further step.
  - Opening a remote agent takes the same one click as a local one.
  - The same session open in two windows has the same columns, rows and line breaks in both.
  - Every setting that belongs to a machine can be changed from the controller.
- **Non-goals:** guest access changes; installing agent CLIs unattended; copying logins or secrets;
  control of the controller from a linked machine, unless that machine adds the controller itself.

### Owner decisions (2026-12-16)

| ID | Decision | Source |
|---|---|---|
| LM-D1 | Spaces belong to the person, not the machine. Same-named spaces on my machines are one space, and renames stay in sync. | "They should be merged and renaming it should keep it synced because those spaces are the same." |
| LM-D2 | A remote marker is an icon only. The machine's name appears in a tooltip, never as text in the row. | "we should only add the icon and not the text. The text could be displayed as a tooltip" |
| LM-D3 | Settings gets a machine picker, shown only when another machine is linked. | "it should only be displayed if we have different machines connected" |
| LM-D4 | Remote agents alert like local ones: notifications and tray count. | Chosen option |
| LM-D5 | An SSH link gives full control of the linked machine's settings, configuration and permissions. | "I should have full control, right?" |
| LM-D6 | Build without design check-ins. Release still needs the owner's OK. | Chosen option "Build everything" |

**Reversed by these:** UX.md (2026-11-17, CON-25), which limits a session's permission edits to its
own window, by LM-D5 for own machines; `archive/connections-ux.md` ("those now live on the machine page") by the
owner's request; `2026-11-14-conduit-network.md` ("the same project on two machines shows as
per-machine groups now; linked spaces are vision") by LM-D1.

## 2. Behavior & states

### 2.1 Agents list

1. Every session on a linked machine is a row in Agents, beside local ones.
2. It carries the link icon (LM-D2). Tooltip: "On {machine}". Offline: "On {machine}, offline".
3. It sorts, searches, filters and groups like a local row. Search also matches the machine name.
4. A session opened by an agent stays nested under that agent, on any machine, except when grouping by
   machine: then each session sits under its own machine, at the top level if its lead is elsewhere.
5. The view menu gains **Group by: Machine** and **Filter: Machine** (one or more). Both appear only
   when another machine is linked. If the last machine is removed, a saved machine group or filter has
   no effect and the list shows everything.
6. Clicking a row opens its live terminal. No visit to the machine's page.
7. Actions available on a remote row: open, rename, move to space, close, relaunch (when stopped), new
   agent here. Close also works on a stopped session. Split, pin and move to window stay local-only in
   v1 and are absent from the menu, not greyed out.
8. New agent: the start dialog gains a machine choice, shown only when another machine is linked. It
   defaults to this computer, or to the machine of the row or group it was started from. Choosing a
   machine lists that machine's agents, and folders are picked by browsing that machine. Name, space
   and role work as they do locally. A missing folder or failed launch is reported in the dialog,
   which stays open with its values.
9. Moving or starting an agent in a space shared with a guest on the machine where the agent runs asks
   first, naming the guests who would gain access, as a local move does today. The same prompt says if
   a space-scoped permission rule would change what the agent may do.

### 2.2 Spaces

1. On first link, spaces are matched by normalized name (trimmed, whitespace collapsed, compared
   without case). Matches become one space. Others are added to both machines.
2. After that they are tied by a shared identity, so a rename on any machine applies to all.
3. Creating, renaming or deleting a space applies to every own machine, at once if online, otherwise
   on reconnect. Order is per machine, because it is a view preference.
4. Deleting a space ungroups its agents, as today, on every machine. The confirmation says how many
   agents are affected and names the machines.
5. A space carries the link icon when it has at least one agent and none of them is on this computer.
   Tooltip: "Agents on {machine}" or "Agents on {n} machines". A mixed or empty space has no icon.
6. Counts and states in a space row include remote agents.
7. Removing a machine leaves every machine with its own copy of the spaces. Nothing is deleted. The
   shared identity is kept, so linking again reconnects the same spaces; only new ones match by name.
8. A rename to a name another space already has is allowed, as today. Two synced spaces never merge
   after the first link; only first-time matching merges.
9. With two controllers for one machine, each syncs with it, so a change reaches all of them through it.

### 2.3 One session in several windows

1. A session has one size. The window that last **typed or pasted** into it owns that size.
2. Every other window showing it adopts that grid exactly, so wrapping is the same everywhere.
3. A window larger than the grid shows it at normal size with empty space around it. A smaller one
   scales the text down, to no less than 70% of the chosen font size, then scrolls sideways.
4. A non-owning window shows a small hint: "Sized for {machine}" with the button **Use this size**.
   This one does use text, because it explains a visible change rather than labelling a row.
5. Only a person's typing or paste counts. Focus, clicks, scrolling, the terminal's own mouse and focus
   reports, agent-sent input, scheduled messages and auto-resume never take the size.
6. Resizing a non-owning window changes only how it displays the grid. The PTY is untouched.
7. If the owning window closes or disconnects, the size stays until another window types or claims it.
8. A new session is owned by the window that started it. One started without a window takes the size
   of the first window to show it.
9. Frames already garbled in scrollback before the fix stay garbled.

### 2.4 Settings for any machine

1. A picker at the top of Settings lists "This computer" and each linked machine, with its state.
   With no linked machine there is no picker and Settings is as it is today.
2. Choosing a machine shows the same pages, reading and writing that machine's values. Only pages
   with machine-level values are listed:

| Belongs to the machine (follows the picker) | Belongs to this window (always this computer) |
|---|---|
| General: auto-resume, relaunch, restore, scrollback, folder tracking, machine name | Theme, fonts, density, layout, background |
| MCP: master switch, setup state, roles, assignments, one session's permissions, grants, activity | Shortcuts, editor preferences |
| Agents and launchers, default agent | Notifications, per-machine mute |
| Library collections and role access | Links |
| Usage-limit rules | File manager and "open with" choices |

3. `agents.json` and usage-limit rules have no editor today. v1 opens each as a file for a linked
   machine, through its own checked read and write for those two files only. General remote file access
   is not widened. `agents.json` names commands to run, so it is validated before saving and each
   change is recorded. A form-based editor is out of scope.
4. A change applies on the linked machine, which validates, stores and records it in its Activity.
5. The default agent is a per-window preference today. It moves to the machine, keeping its current value.
6. Settings pages name the machine being edited in the page heading while it isn't this computer.

### 2.5 Permissions, simplified

1. **One place.** The rules now under Settings › Links ("What crosses this link", default role,
   revoke) move to MCP with the picker set to that machine. The machine page keeps status and a link there.
2. **Two plain questions per machine**, replacing the overlapping switches and roles:
   - "What agents on {machine} may do there" (that machine's own roles and assignments).
   - "What agents from {controller} may do on {machine}" (today's hidden `peer` assignment).
   With several controllers, there is one such row for each.
3. Messaging and monitoring for own machines are always on and lose their switches. A stored "off" is
   turned on when the machine updates, and What's New says so. They remain for guests.
4. **Any open request on a linked machine can be answered from the controller**: agent questions,
   permission requests from that machine's own agents, message questions and scheduler asks, with the
   same choices as there, including "Always allow", which is stored on that machine. The first answer
   wins; the other window shows "Answered on {machine}". While offline, its requests stay listed but
   can't be answered.
5. Adding a machine, including when an agent asks to connect one, says that approval shares spaces and
   gives full control of that machine.
6. The owner has full control. Agents don't gain any: see the invariants in §3.

### 2.6 Alerts

1. A remote agent that needs you or finishes raises the same notification and tray state as a local
   one, with the machine's name in the notification body. Clicking it opens that session.
2. Both computers may alert if both are running. Viewing the session on one clears its mark there only.
3. Each machine has a **Mute alerts** switch on its page. Muting leaves the row's state visible.
4. The first snapshot after a connect or restart sets the baseline. It never raises alerts for
   agents that finished earlier, but a request still open does count in the tray.

### 2.7 Connection states

| State | Rows and spaces | Opening and settings |
|---|---|---|
| Connecting, first time | Not shown yet; the Links row shows progress | Unavailable |
| Online | Live | All actions |
| Slow (degraded) | Live, no extra mark | All actions |
| Offline | Kept, dimmed, state words replaced by "Offline"; excluded from counts of working agents | Open shows last-known info and **Reconnect**; settings read-only, last-known |
| After local restart, before the first snapshot | Previously shown rows stay visible as offline until the first snapshot | Unavailable |
| Older Conduit on that machine | Agents shown, no space (listed under "No space") | "Update Conduit on {machine} to manage it here", with **Update** |
| Incompatible | Not shown; the Links row says so | Unavailable |

### 2.8 Current behavior

| Claim about today's behavior | How it was checked | Status |
|---|---|---|
| A remote session with no local lead is missing from Agents | Owner's report on the Mac; rule at `webview/remote-sessions.ts:62-67` | Measured |
| All remote sessions already reach the window | Code read: `server/network/monitor-publisher.ts:40-72`, `webview/app.tsx:2546` | ASSUMED (DN-1) |
| Space information is removed before sending | Code read: `monitor-publisher.ts:119` | ASSUMED (DN-1) |
| One PTY size, last resize wins; the owning machine's window isn't told and typing there doesn't fix it | Reproduced with real hc 0.1.23, headless xterm and two simulated viewers at 80 and 120 columns | Measured on Linux; GUI, SSH path and Windows not measured |
| The controller can't answer a permission raised by a linked machine's own agent | Code read: `src/conduit-mcp/request-service.ts:726-729` | ASSUMED (DN-1) |
| No link message carries server settings, launchers, limit rules or library | Code read: `src/contracts/link-protocol.ts:231-364` | ASSUMED (DN-1) |
| A machine can't add back one that already added it; the second add is refused as an identity conflict | Code read: `server/network/link-manager.ts:560-561`. Adding at the same moment is unchecked | ASSUMED (DN-2) |

## 3. Data / interface contract

- **Session snapshot** gains: shared space identity, created and last-active times, status text, icon.
- **Space record** gains a shared identity and a change stamp, beside its existing local id. Conflicts
  resolve per space by newest stamp, with machine id as the tie-break. Deletes leave a tombstone.
- **Space sync** is its own message, accepted in both directions on own SSH links. It carries only
  identity, name, stamp and tombstone. The receiver checks names, caps the number and size of records,
  refuses a stamp that jumps implausibly far, and records every change in Activity.
- **Size ownership** is held by the session's own server: which window or link, and which view. A claim
  is an explicit message. A plain resize from a non-owner is ignored, including re-sends on reconnect.
- **New controller requests:** read and write machine settings, launchers, limit rules, library and
  MCP setup; rename, move and open a session; answer any open request.
- **Writes carry the revision they were based on.** A stale write is refused with the current value.
- **Errors** reuse the existing names for unreachable, incompatible and conflicting peers. New ones:
  `needs_confirmation` (with the guests or rules affected) and `invalid_value`.
- **Remote settings allowlist:** every machine-level key in §2.4. Network address, port and internal
  migration markers are never readable or writable over the link.
- **Versions:** new fields and messages are sent only to peers whose minor version supports them.
  The current parser drops a whole snapshot that has one unknown key.

**Invariants**

1. Full control is accepted only over an inbound own-machine SSH link. Never from a guest, a TLS peer
   or a machine this one dialed. Space sync is the one message accepted from a dialed machine.
2. No MCP tool or routed agent call can produce a settings, rule or answer message. The controller's
   server sends them only for actions made in its window. The linked machine can't verify this itself,
   and an agent with shell access already runs as the owner; neither limit is new.
3. The linked machine is the sole writer of its own state. It validates and records every change.
4. Identity keys, session tokens, server secrets and CLI logins never cross the link. Settings use an
   allowlist of keys.
5. Merging spaces never widens access by itself. Rules and guest shares keep pointing at local ids and
   cover only that machine's sessions. A move or start that would widen it needs the owner's confirmation.
6. Remote sessions are never written to this computer's session file.
7. Link traffic isn't relayed. Space records are the one exception: any own machine passes them on to
   its other own machines, because they are the owner's own data.
8. Every window showing a session converges on the PTY's size within 500 ms of a change.

**Accepted risk:** a compromised own machine can rename or delete spaces on all of them. It can't reach
sessions, rules or settings that way.

| Data / state | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| Agent placement in a space | Local or remote move and start | Guest shares, space-scoped rules, rows | Yes; widening needs confirmation |
| Remote session rows | Linked machine's snapshot publisher | Agents tree, spaces, palette, next/previous session | Yes |
| Space records | Any own machine's space store | Space list, session rows, start dialog, guest shares, rules | Yes; shares and rules keep local ids |
| PTY size | The owning window, through the session's server | Every window showing it; scrollback ring; server reconnect, which re-sends a size today | Yes; reconnect may send only if it is the owner |
| Remote attention and completions | Linked machine's attention facts | Row marks, notifications, tray | Yes; requests mirrored today must not be counted twice |
| Machine settings | Picker pages on the controller; that machine's own window | That machine's server; both windows | Yes |
| Request answers | Either window | The asking agent; both queues | Yes |
| MCP `list_sessions` | Server | Agents | No: it already lists remote sessions and keeps its shape, so agents see nothing new |
| Scheduled messages | Scheduler | Local sessions | No: scheduling onto a remote session stays unavailable and isn't offered on those rows |

## 4. Edge cases & failure modes

| Condition | Expected behavior / recovery |
|---|---|
| Two windows type at once | The size follows the latest input, at most twice a second, so they don't fight |
| Same space renamed differently while apart | Newest change wins on reconnect; no prompt |
| A space deleted on one machine, changed on another while apart | The delete wins if newer; otherwise the space stays |
| A space deleted, then another made with the same name | A new space; the tombstone never matches by name |
| One machine already has two spaces with the same name | The first in its order is matched; the other is added as its own space |
| Clocks differ between machines | Stamps are counters that advance past any seen value, not clock times |
| Both machines add each other | Allowed. Control works both ways, and each message is judged by the direction of the connection it arrived on |
| Older linked machine, shared size | It applies every resize. The newer window still follows and claims by typing; the older machine's own window stays wrong until updated |
| Older controller, shared size | Its resize on typing is treated as a claim |
| Three or more machines | The controller syncs spaces between them; agents are listed only from machines this one added |
| Setting changed in both places | The later save is refused as stale and shows the current value with **Apply mine** |
| Link drops during a save | Shown as not saved, with **Try again**. Nothing is queued, except rule drafts, which keep today's behavior |
| Master switch turned off on a linked machine | Confirm: agents from this computer lose access there; the owner keeps control |
| A change that would cut the link itself (network address or port) | Not editable remotely |
| 100+ remote agents | Groups collapse; only visible terminals stream |
| Row removed while its terminal is open | The pane says the session ended, as for a local one |
| Reconnect or sleep | Rows return in place; selection and focus are kept |

## 5. Defaults vs. settings

| Decision | Default | Configurable? | Rationale |
|---|---|---|---|
| Show linked agents in Agents | On | Through the machine filter | The request |
| Group by machine | Off | Yes | Spaces stay the main grouping |
| Remote alerts | On | Mute per machine | LM-D4 |
| Who sets terminal size | Last to type | No; **Use this size** per session | Matches intent without a mode |
| Smallest mirror text | 70% | No | Below that, scrolling reads better |
| Space sync | On for own machines | No | LM-D1 |

## 6. Scope slicing

- **MVP (M1):** linked agents in Agents with icon, group, filter, search, palette and alerts; one-click
  open; the shared-size fix; adding each other both ways. Works with an older linked machine where data exists.
- **v1 (M2):** synced spaces; rename, move and start on a linked machine.
- **v1 (M3):** machine picker, remote settings, the permissions simplification, answering any request.
- **Vision:** pin, split and schedule remote agents; one board per synced space; form editors for
  agents and limit rules.
- **Out of scope:** guests; mobile; moving a running session between machines.

## 7. Acceptance criteria

**EARS**

- When a link reaches Online, the Agents list shall show its sessions within 2 seconds.
- The sidebar shall show a machine's name only in tooltips, accessible names and the machine group headings.
- While no other machine is linked, Conduit shall show no machine picker, group, filter or start choice.
- When input is sent from a window, that window's size shall become the session's size, and every other
  window shall show the same columns and rows within 500 ms.
- While a window doesn't own the size, resizing it shall not change the PTY size.
- When a space is renamed on one own machine, every online own machine shall show the new name within 2 seconds.
- If a linked machine is offline, then its rows shall be dimmed and say "Offline", and its settings shall be read-only.
- If a settings write is based on an old revision, then the linked machine shall refuse it unchanged.
- If a control message arrives from a guest, a TLS peer or a dialed machine, then Conduit shall refuse
  it and record it in Activity.
- The MCP tool list shall contain no tool that writes settings or rules or answers a request, and no
  routed agent call shall be able to produce such a message.
- When only focus, mouse reports or agent-sent input reach a session, its size shall not change.
- If moving or starting an agent would give a guest access, then Conduit shall do nothing until the owner confirms.
- When a remote agent finishes or needs the owner, one notification shall appear, unless that machine is
  muted; the first snapshot after connecting shall raise none.
- When a space is deleted while a machine is offline, it shall be gone there after reconnecting, and
  its agents shall still be running.
- While a grid is wider than its window, the text shall scale to no less than 70%, then scroll sideways
  by pointer and keyboard.
- Where a linked machine runs an older Conduit, its agents shall appear and no unsupported message shall be sent.
- The machine picker shall work by keyboard alone and announce the machine chosen.

**Gherkin**

```gherkin
Feature: Linked machines as one
  Scenario: Agents appear without opening anything
    Given Awby runs three sessions that no Mac agent opened
    When I add Awby on the Mac
    Then all three appear in Agents, each with a link icon
    And clicking one shows its live terminal

  Scenario: The same space on two machines
    Given both machines have a space named "Conduit"
    When they are linked
    Then each shows one "Conduit" space with agents from both
    And renaming it on the Mac renames it on Awby

  Scenario: Same session, two widths
    Given a session is open at 80 columns on Awby and 120 on the Mac
    When I type on the Mac
    Then both show 120 columns with identical line breaks
    When I type on Awby
    Then both show 80 columns

  Scenario: Full control
    Given the picker is set to Awby
    When I change the default role and turn off auto-resume
    Then Awby's own Settings shows both changes
    And Awby's Activity records them as made from the Mac

  Scenario: Answering for a linked machine's own agent
    Given an agent started on Awby asks for permission
    When I approve it on the Mac
    Then the agent continues and Awby shows it as answered
```

**Verification on real machines:** the Gherkin flows are run between the owner's Mac and Awby, with
windows hidden on Awby, plus automated two-profile e2e on Linux and Windows runners.

## 8. State catalog (UI)

| Component | State | What the user sees | Action / CTA |
|---|---|---|---|
| Agent row, remote | Populated | As local, plus link icon | Open |
| | Offline | Dimmed, "Offline" | Open shows **Reconnect** |
| | Stopped | As a stopped local agent | **Relaunch** |
| | Action failed | Change reverts; toast with the cause | **Try again** |
| Agents list | Only remote agents | The list, not the first-run message | — |
| | Filter matches nothing | "No agents match" | **Clear filters** |
| Space row | All remote / mixed / empty | Icon / no icon / no icon | Select |
| Move or start | Would widen access | Prompt naming guests or rules | Confirm or cancel |
| Start dialog, remote | Loading / folder missing / launch failed | Placeholder / message at the field / cause | **Try again** |
| Terminal | Owner | Normal | — |
| | Mirror | Same grid, hint | **Use this size** |
| | Link lost | Last screen, "Awby is offline" | **Reconnect** |
| Picker | No linked machine | Absent | — |
| | Online / offline / older | State in words beside the name | Choose |
| Settings page, remote | Loading | Page frame with placeholders | — |
| | Load failed | "Couldn't read Awby's settings" and cause | **Try again** |
| | Read-only (offline) | Last-known values, disabled, with a reason | **Reconnect** |
| | Saving / stale / failed | Control busy / current value shown / value reverts | **Apply mine** / **Try again** |
| Request | Answered elsewhere | "Answered on {machine}" | — |

## 9. Interaction inventory (UI)

| Component | Actions | Pointer | Keyboard | Touch | Context menu | ARIA |
|---|---|---|---|---|---|---|
| Remote agent row | Open, rename, move, close | Click; drag onto a space | Arrows, Enter, F2, existing tree keys | Tap | Same order as local, without local-only items | `treeitem`; name includes "on {machine}" and "offline" |
| Space row | Select, rename, delete | Click | Existing keys | Tap | As today | Name includes the tooltip text |
| Link icon | Tooltip | Hover | Shown when the row has focus | — | — | Hidden; the row's name carries it |
| Machine filter and group | Toggle | Click | Menu keys | Tap | — | `menuitemcheckbox`, `menuitemradio` |
| Size hint | Claim the size | Click | Tab, Enter; also a command in the palette | Tap | — | `button` |
| Machine picker | Choose a machine | Click | Arrows, Enter, Esc, type-ahead | Tap | — | `combobox` with `listbox` |

Moving to a space by drag always has a "Move to space" menu path.

## 10. Accessibility & i18n (UI)

- Remote and offline states are never shown by colour or dimming alone; icon, words or the row's name carry them.
- Dimmed text keeps 4.5:1 contrast. Icon targets follow the row, at least 24×24.
- Changing the picker moves focus nowhere and announces "Settings for {machine}" politely. Size
  changes are announced only for the window the user is in. Offline and reconnect are announced once per machine.
- If a focused row disappears, focus goes to the next row. After **Use this size**, focus goes to the terminal.
- Scaled mirror text respects the user's terminal font size as its 100%. Reduced motion: no transition on scaling.
- Strings follow the project's current pattern; the app has one language. Counts use plural-aware
  wording. Long machine names truncate in the picker, with the full name in the tooltip.
- Machine and space names sort with locale-aware comparison. Right-to-left layout isn't supported by
  the app today and isn't added here.

## 11. Design tokens (UI)

- Existing roles only: muted text for the icon, faint for offline, surface and line for the letterbox,
  accent for selection. No new colour for "remote".
- Checked in Aero Dark, Aero and Neon, at both densities, and in forced colours.

## 12. Assumptions

- "Connected" in LM-D3 is read as "linked", so the picker doesn't vanish when a machine goes offline.
- The terminal hint may name the machine in text; LM-D2 is about sidebar rows.
- Group headings name the machine when grouping by machine, because a heading needs a name.
- Matching names ignores case.
- An SSH link is already equal to shell access as the same user, so full control adds convenience, not reach.

## 13. Decisions Needed

- [normal] DN-1: the rows marked ASSUMED were read from code, not run. Default taken: the first build
  task for each writes a failing test that proves it, and the spec is corrected if one is wrong.
- [high] DN-2: adding each other both ways appears to be refused today, though the SSH design promised
  it. Default taken: prove it with a test first, then keep one record per machine with separate grants
  for each direction. Links on disk are migrated, never dropped.
- [normal] DN-3: deleting a space applies on all machines. It only ungroups agents, so it is
  recoverable by hand. Default taken: confirm, naming the machines.
- [normal] DN-4: older linked machines. Default taken: agents appear, and the rest asks for an update.
