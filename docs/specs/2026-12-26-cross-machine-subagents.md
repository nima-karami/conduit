---
status: active
date: 2026-12-26
---

# Feature Spec: Subagents across machines

**Tier:** FULL   **Feature type:** UI, with engine work
**One-line request:** "I want to make sure that agents can lead other agents across machines … if I invoke one agent from
one machine, it doesn't show up in the agents list as agents being under each other … I need to also be able to drag and
drop agents that are working across different machines and assign them to different leads."
**Builds on:** [Network core](2026-12-22-network-core.md) §2.6 (tasks, `leads` connections) and
[Spaces and agent tree](archive/2026-11-02-sidebar-agent-tree.md) §5 (hierarchy).

## 1. Problem frame

- **Job:** "I opened this session. Now I want to give it to another agent, as that agent's subagent." On any machine. The
  drop is that handover. It is not a way to arrange or order the list; order comes from Sort.
- **Actors:** the person; the moved agent (the *subagent*), its *old parent* and its *new parent*.
- **Terms:** an agent's **opener** is whoever started it and never changes. Its **parent** is the agent that directs it now,
  and it is that agent's **subagent**. The parent starts as the opener and changes only when a person moves the agent. An
  agent has one parent or none. These words name the relationship only; **Lead** and **Worker** are permission roles.
  Stored names (`openedBy`, the `leads` connection) stay, so older versions keep working.
- **Success:**
  1. An agent opened from another machine is under its parent in the Editor sidebar and the Dashboard, on every machine.
  2. Dropping an agent on another agent makes that agent its real parent, wherever the two run.
  3. The tree, `list_sessions`, message framing and local `opened` reach always name the same parent.
- **Non-goals:** moving a running agent to another machine; several parents for one agent; agents reassigning parents by tool;
  handing an active task and its report to another parent; new permission rules. Who may use whose agents is
  decided by the existing shares, roles, profiles and rules, never by this feature.

## 2. Behavior and states

### 2.1 Showing the tree
1. A row's parent is its current parent, looked up by machine and session together.
2. An agent stays under its parent whether or not its terminal is open in this window.
3. A row whose machine differs from this one keeps its machine mark. Nesting doesn't remove it.
4. When a parent is filtered out, its subagent nests under the next parent up that is shown, else at top level. A parent
   that is closed or not visible to me leaves it at top level, with today's note "Parent closed or unavailable".
5. **Group by machine** keeps splitting a subagent from a parent on another machine, as it does now, because the group is the
   machine. Every other grouping in the sidebar, and the Dashboard's grouping by parent (called "Lead" today), nests across machines.

### 2.2 Moving an agent
A move starts by dropping one or more rows on an agent, dropping them on the top level, or **Move under…** in the row menu.

| The moved agent | Result |
|---|---|
| Has no parent | Moves at once, even while it works |
| Has a parent and is not mid-task | Moves at once |
| Has a parent and is mid-task | Dialog (§2.3) |
| Already has that parent | Nothing happens |

**Mid-task** means it has an active task from its current parent, or its state is working, starting or needs you. The state
counts because a parent can give work in a plain message, which creates no task record (observed: §2.5).

A subagent keeps its parent through relaunch, restart and app updates.

Moving to the top level removes the parent. The agent then answers to the person only.

### 2.3 The mid-task dialog
> **{agent} is working for {old parent}**
> Move it to {new parent} now, or when it finishes?
>
> **Move when finished** (default) · **Move now** · **Cancel**

- **Move when finished** waits until the agent is no longer mid-task. The row stays under its old parent and shows
  "Moves to {new parent} when finished", with **Move now** and **Cancel move** in its menu.
- **Move now** changes the parent at once. The agent is not interrupted. A report for an active task still goes to the parent
  that gave the task; everything after that belongs to the new parent.
- For several rows there is one dialog: "**{n} agents are still working** · Move them to {new parent} now, or when each
  finishes?", then a list of "{agent}, working for {old parent}". The answer applies to those; the rest move at once.
- For a move to the top level the question is "Remove it from {old parent} now, or when it finishes?".

### 2.4 What a change of parent changes
1. The new parent's messages reach the agent as its parent's. The old parent's arrive as another agent's, except about a task it
   gave that is still open: it may follow up on or cancel that task until it closes. Those say "the parent that gave this
   task", not "your parent".
2. On the subagent's own machine, permission reach `opened`, and closing a parent together with its subagents, follow the new parent
   and end for the old one. The person's profiles and rules still decide what that reach allows.
3. **Across machines a move does not change reach.** An agent on another of my machines can already use any session I can
   reach, parent or not (network core §2.6.1). So an old parent on another machine keeps that general access. Closing as
   the lead (§2.6) does follow the move.
4. `list_sessions` keeps `opened_by` for compatibility and gives it the current parent.
5. Notices that a subagent's machine went offline or came back follow the open task, as now, and also go to the current parent.
   A parent that is both gets one.
6. All three agents get one short message from Conduit: the agent learns its new parent's address and that the old one no
   longer directs it; the new parent learns the agent's address, title and machine; the old parent learns who took over. Those
   on an offline machine get it when the machine returns. A move that changes nothing sends nothing.
7. After a relaunch or restart, the agent's start note names the current parent by its full address, machine included.
   Subagents of a moved agent stay with it.

### 2.5 Current behavior
Measured on v0.83.1 (`a06bc2e7`) with a throwaway test that ran the shipped functions on a parent on machine A and its subagent
on B, unless noted.

| Claim about today | How measured | Status |
|---|---|---|
| On B, the subagent's own row has no parent, though A's parent is listed there | `sessionTreeParent` gave `null`; `directoryAgents` listed the parent | Measured |
| On A, the subagent's directory row has the right parent | `directoryAgents` gave the parent's local id | Measured |
| On A, once B's own session state replaces the directory row, the parent is lost | `mapFields` then `sessionTreeParent` gave `null` | Measured |
| On a third machine the two nest | `directoryAgents` gave the parent's qualified id | Measured |
| A session can't be placed under one on another machine | `SessionManager.reparent` gave `missing_session` | Measured |
| `list_sessions` on B already names the remote parent | Called live on this Mac: `opened_by` held the full address | Measured |
| Work can arrive from a remote parent without a task | The live message from the Linux parent had kind `inform`, no task | Measured |
| The start note names a remote parent without its machine | Seen in this session's start context | Measured |
| A local drag changes only the row's place, not message framing or reach | Source, twice: both read `openedBy`, the drag writes `treeParentId` | Read, not run (§13) |
| A manual placement isn't in the directory, but is in the session state sent to a device that opened the session | Source: `heartbeat.ts`, `shown-state.ts` | Read, not run (§13) |
| An agent on another machine is admitted to any session, not only ones it opened | Source: `runForAgent` sets `granted`, `reachAdmits` admits it | Read, not run (§13) |

### 2.6 A lead closes what it leads
1. An agent may close every session below it, on any machine of the same owner, whoever opened it. The built-in rule for
   `close_session` (ask, and only while on screen) doesn't apply to those sessions.
2. What a person chose stays: Ask, Never, "only while on screen", "own session only", or a profile of their own. An Ask at the
   default point that equals the built-in value is stored the same way, so it counts as built-in. Unsaved files still refuse.
3. Each machine checks only what it records itself. The caller's machine finds the way in the directory, and sends the
   request to the machine of the first session on it that is elsewhere, as the agent that leads that session. That machine
   checks its record and closes the session, or passes the rest of the way on. A claim by the caller decides nothing. The
   record is read again right before the close.
   The request also names the agents it already crossed. Each machine on the way judges it by the strictest of its rules for
   all of them, so a way through more machines never allows more than the direct one.
4. A way has at most as many steps as a task chain. A loop, or a machine of another person, ends it.
   The session controls allow 60 actions per agent and 120 across agents per minute. They allow 60 view requests per
   agent per minute. Starting a session or terminal counts as an action and also uses a shared start limit of 20 per
   agent and 40 across agents per minute. These closes do not count toward the action limit.
5. A parent that another person chose gives no right to close. The session keeps that mark until its owner moves it.
6. A list closes the deepest session first and answers in the order asked. `children: true` means direct subagents only. A
   result names the sessions below that stay open. Machines are asked side by side. A session waits for the answers about
   the ones below it in the list, and stays open when one of those never came. The whole call ends within the caller's time.
   Each session on another machine gets its own verdict: a rule that allows one session says nothing about the next.
7. When a machine doesn't confirm the lead, or is too old to know the request, a single close goes on under the normal rules.
   In a list that entry fails. An offline machine, or one that doesn't answer, is named, and nothing is tried another way.
   A session on the caller's own machine that the normal rules already allow closes without asking the machine in between.
8. For sessions the caller doesn't lead, nothing changes.
9. Each machine logs who asked, for which session and with what result.

## 3. Data and interface contract

- **Record.** The subagent's machine owns its parent and is the only writer. A session keeps `openedBy` as history and gains
  one current parent: a local session, a `{machine, session}` address, or none. Missing means the opener. It is saved with
  the session. A waiting move is saved beside it. An opener that came over an old SSH link has no session address; it stays
  as history, and that agent sits at the top level. Beside it, the session and a waiting move keep whether another person
  chose that parent. Only the owner's clients get this mark.
- **Published twice.** The directory's `openedBy` carries the current parent in its present shape, so an older Cloud keeps
  working. The session state sent to a window or device gains the current parent (with its machine) and the waiting move,
  filtered to what the viewer may see. The tree reads these first. An older client nests from the directory only, and may
  show the opener for a session it has open.
- **Move request.** Set: sessions, new parent or none, and `now`, `when finished` or no choice yet. Cancel: sessions. Both go
  to the subagent's own machine, whose engine decides; the renderer's checks are only for the drop cue. An older Conduit
  can't find a parent on another machine; the person is then told to update that machine.
- **Close as a lead.** `close_session` between machines gains `led: true`, `path`, the sessions below `session` down to the
  one to close, and `via`, the agents it crossed, the first caller first. An older Conduit refuses the call as `invalid_args` before it does anything.
  Only an agent of the same owner can pass these. From anyone else they are unknown arguments, and no rule of a named
  machine is looked up.
- **Who may move.** Whoever the permission system lets. The person needs Control of the subagent and must be able to message
  the new parent. When the two agents belong to different people, the new parent's person must have access to the subagent that includes their agents (the share's "agents too"
  setting), or the parent could not direct it. Anyone's agent can be the parent of anyone's agent when the shares allow it, in both
  directions. This feature adds no limit of its own. A refusal says which access is missing.
- **Reply per request:** done, or `busy` with the sessions that are mid-task when no choice was sent, so the client opens the
  dialog. Or a refusal: `invalid_selection`, `agent_ended`, `parent_ended`, `cycle`, `no_access`. The client itself knows an
  offline machine.
- **Invariants:** one parent at most; never its own ancestor, checked across machines against the directory; the same request
  id applied twice changes nothing and sends no second message; one waiting move per agent, and a later move replaces it.
- **Tasks are untouched.** A move never edits a task's chain or a `leads` connection.

| Data | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| Current parent | Subagent's engine | Sidebar and Dashboard trees, subagent selection, Move under… targets (all listed agents, not only open ones), `list_sessions`, message framing, local reach, close with subagents, offline notices, start note, request stamps | Yes |
| Session state to windows and devices | Subagent's engine | Rows of open sessions, on this and other machines | Yes |
| Directory `openedBy` | Heartbeat of the subagent's engine | Cloud view filter, every client | Yes. The Cloud filter is unchanged: it hides a parent the viewer can't see, which is still right |
| Waiting move | Subagent's engine | Rows on every client with Control | Yes. It travels in session state, not the heartbeat, so a client that hasn't opened the session sees the note only after it does |
| Mid-task state | Task store, agent activity | Move request | Yes, read only |

### 3.1 Systems to reuse
Found by reading the source on v0.83.1. Build on these; don't add a second one.

| Need | Already there | What it lacks |
|---|---|---|
| Moving a row | `session:reparent` with drag, multi-select, Move under…, drop cue, focus and announcements in the sidebar | A parent on another machine; the Dashboard |
| Changing a session on another machine | The same message is routed to that machine and checked as `session.edit`. `remote-session-edits.e2e` moves a remote session under another on its own machine | A parent that isn't on the subagent's machine |
| Who may do it | `access-check.ts`: levels, and `agentsToo` for a person's agents | Nothing |
| Work and reports between parents and subagents | Tasks: `parentTask`, `submit_worker_report`, `cancel_task`. An open task lets a subagent answer its parent even without a share back | Nothing. A move doesn't touch them |
| Is it mid-task | `task-store` active tasks, and the attention service's working and finished signals | One place that combines them |
| Telling the three agents | Durable notices of `createWorkerPresence` (`attention.ts`), which survive restarts and wait for offline machines | A second kind of notice |
| The dialog | `ConfirmDialog`: three buttons and a list | A list of agents; it lists only files now |
| Showing a parent on another machine | `list_sessions` and the directory's `openedBy` | Reading the current parent |

### 3.2 Conflicts to settle in this work

| Today | Change |
|---|---|
| Two parents exist: `openedBy` drives messages and reach, `treeParentId` drives only the row's place | One current parent. A saved `treeParentId` becomes it on update (§5) |
| Network core §2.4.8 says a session sits "under the agent that opened it" | It sits under its parent; that line now says so |
| Desktop refuses a move when the subagent and the parent are in different windows (`main.ts`, `session:reparent`), though the engine allows it | The engine decides. The Dashboard lists every window's agents, so such a drop is normal there |
| In the Dashboard only the owner can drag a row, because a drag there changes the space, which is the owner's to decide | Anyone with Control can drag; a drop on a space stays owner only, a drop on an agent follows §3 |
| When a parent is filtered out, the Dashboard nests under the next parent up; the sidebar puts the subagent at top level | Both nest under the next parent up that is shown |
| Agents are told that a parent is "the agent that opened this session", and `children: true` closes "every session you opened" (tool texts, `conduit-guide.md`) | Reworded to the current parent and its subagents |
| The same relationship is called "parent", "lead", "sub-agent", "helper" and "worker", in the app and in what agents are told | **Parent** and **subagent**, everywhere it is shown: sidebar, Dashboard (its "Lead" grouping becomes "Parent"), the "Lead group" question filter, start note, message framing, tool texts and `conduit-guide.md` |
| **Lead** and **Worker** are permission roles in Settings, so using them for the relationship mixes up the two | They mean only the role. A move never changes an agent's role, and a role never decides who is whose parent |
| Questions are stamped with a parent for the "Lead group" filter, found only on this machine | New questions use the current parent, when it is on this machine. Old ones keep their stamp |

## 4. Edge cases and failure modes

| Condition | Expected behavior |
|---|---|
| Subagent's machine offline | Not movable. The drop is refused with "{machine} is offline" |
| New parent's machine offline | Allowed. The row nests under the offline parent, whose message waits |
| Subagent's machine runs an older Conduit | Refused: "Update Conduit on {machine} to move its agents" |
| Two people or windows move the same agent | The subagent's engine applies them in order; the last one wins on every client |
| Two moves on different machines together form a loop | Both can pass. Trees cut the loop at the same row everywhere, as today, and the next move can repair it |
| Several rows, some fail | Those that can move do. One message names how many failed and why |
| New parent ends before a waiting move applies | The wait is dropped and the old parent stays. The row's status line says "{parent} ended. Not moved" until the person moves it again or dismisses it |
| Old parent ends during a wait | The agent no longer has a parent, so the move applies at once |
| Agent ends during a wait | The move applies, so the row and its history sit under the new parent |
| Subagent's engine restarts during a wait | The wait survives and is checked again |
| Connection lost after the drop | The row returns to its place with an error. A retry uses the same request id |
| Agent finishes while the dialog is open | Either answer moves it at once |
| Access between a parent and its subagent is taken away later | The parent stays recorded, but can no longer direct the subagent. Whoever may not see one of them sees the other at top level |
| Parent's session is duplicated | The copy has no subagents, as today |

## 5. Defaults vs. settings

No new settings.

| Decision | Default | Rationale |
|---|---|---|
| Choice in the dialog | Move when finished | Doesn't change direction in the middle of work |
| Who is told | Agent, new parent, old parent | Owner's decision, 2026-12-26 |
| Same rule on one machine | Yes | One meaning for the tree; two kinds of parent is what made it misleading |
| Agents already placed under another by hand | Kept on update, and that agent becomes their real parent | The person already said who the parent is. Permissions still decide what the parent may do |
| Agents already moved to the top level by hand | Kept, with no parent | Same |

## 6. Scope slicing

- **Slice 1, the tree is right:** §2.1. Fixes the reported bug on its own and can ship first.
- **Slice 2, one real parent:** the current-parent record and §2.4, for moves within one machine.
- **Slice 3, moves across machines:** §2.2 in the sidebar and Dashboard, routed to the subagent's machine.
- **Slice 4, mid-task dialog and waiting moves:** §2.3. Slices 3 and 4 release together, so a mid-task agent is never moved
  without the question.
- **Later:** task handover to the new parent; a tool for agents to hand over a subagent, under the same permission profiles as other tools.

## 7. Acceptance criteria

- When an agent opens another on any machine, every client that can see both shall nest the subagent under its parent.
- While a remote subagent's terminal is open in the window, the sidebar shall keep it under its parent.
- When a person drops an agent that has no parent, or is not mid-task, on another agent, the system shall change its parent
  without asking.
- If the agent has a parent and is mid-task, then the system shall not change its parent until the person chooses.
- While a move waits, the row shall stay under the old parent and name the new one.
- When a parent changes, an old parent on the subagent's machine shall lose `opened` reach before the move is reported as done.
- When shares give a person's agents access to a subagent on someone else's machine, that person's agent can become its parent.
- If a share needed for a move is missing, then the engine shall refuse it and name the missing access.
- When Conduit is updated, every agent shall keep the parent and the place it had.
- When a parent changes, each of the three agents shall get exactly one message.
- If a move is refused or lost, then the row shall return to its place and the reason shall be shown and announced.

```gherkin
Feature: Parents across machines
  Background:
    Given parent L1 on Linux opened subagent H on the Mac
    And parent L2 runs on the Mac

  Scenario: The same tree everywhere
    Then H is under L1 on Linux, on the Mac and in the browser

  Scenario: Move an idle subagent
    Given H is idle
    When I drop H on L2
    Then H is under L2 on every machine
    And L2's messages reach H as its parent's
    And L1's messages reach H as another agent's

  Scenario: Local reach follows the parent
    Given H2 on the Mac was opened by L2, and rules limit agents to sessions they opened
    When I drop H2 on L3, also on the Mac
    Then L3 can read H2's screen
    And L2 is refused

  Scenario: Move when finished
    Given H is working for L1
    When I drop H on L2 and choose "Move when finished"
    Then H stays under L1 until it finishes
    And L1 gets the report
    And then H is under L2

  Scenario: Move now
    Given H has an active task from L1
    When I drop H on L2 and choose "Move now"
    Then H is under L2 and keeps working
    And the report of that task goes to L1

  Scenario: Another person's agent works for mine
    Given Sam shared agent P with me at Control, agents too
    When I drop P on L1
    Then P is under L1 for everyone who can see both
    And L1's messages reach P as its parent's

  Scenario: No parent yet
    Given agent S was opened by me and is working
    When I drop S on L1
    Then S is under L1 without a dialog
```

## 8. State catalog

| Component | State | What the user sees | Action |
|---|---|---|---|
| Agent row | Nested, other machine | Under its parent, with its machine mark | Drag, menu |
| Agent row | Move in progress | Stays in place, dimmed, until the engine answers | None |
| Agent row | Waiting move | "Moves to {parent} when finished" as its status line | Move now, Cancel move |
| Agent row | Parent unavailable | Top level with the existing note | Move under… |
| Agent row | Offline, no Control, or older Conduit | Not draggable; the menu item is disabled with the reason | None |
| Drop target | Valid | Existing drop cue on the row | Drop |
| Drop target | Itself, a descendant, or an agent the shares don't allow | No cue, "not allowed" cursor | None |
| Dialog | Open | §2.3 | Three buttons |
| Dialog | Failed | Closes; error toast with the reason | Drag again |
| **Move under…** | No possible parent | Lists only Top level | None |
| Whole list | Signed out, Cloud unreachable | This machine's agents still move among themselves. Others follow the offline rows above | None |

Loading, first run and empty lists are unchanged.

## 9. Interaction inventory

| Component | Actions | Pointer | Keyboard | Touch | Context menu | ARIA |
|---|---|---|---|---|---|---|
| Sidebar row | Move under a parent | Drag; Ctrl/Shift click selects several | Menu key, then Move under… | Long press, then Move under… | Move under…, Move to top level, Move now, Cancel move | `treeitem`, `aria-level` |
| Dashboard row | Same. Dropping on a space header still changes its space | Drag | Same | Same | Same | Same |
| Move under… list | Pick a parent | Click | Arrows, type to find, Enter, Esc | Tap | – | `menu`; each item gives title and machine |
| Mid-task dialog | Choose | Click | Tab, Enter on the default, Esc cancels | Tap | – | `alertdialog`, labelled by its title |

## 10. Accessibility and i18n

- Every drag has the menu path above, in both lists.
- The live region announces "Moved {agent} under {parent} on {machine}" or "Moved {n} agents under {parent}", "{n} agents will
  move when finished", "{n} of {total} agents could not move: {reason}", and a waiting move's completion.
- Focus goes to the moved row in its new place; after Cancel, back to the row it started from.
- The waiting state is text, never colour alone. Motion follows the existing reduced-motion rule.
- Copy lives in the existing string modules. Counts use plural forms. Titles and machine names truncate with the full text in
  the tooltip and accessible name; the dialog wraps them instead. Indents use logical properties, so RTL mirrors.

## 11. Design tokens

Existing drop cue, status text, tree indent and dialog styles. No new tokens. Stories and a visual scene are needed for the
dialog and the waiting row, in every theme.

## 12. Assumptions

- "Agents list" means both the Editor sidebar and the Dashboard list.
- Turning today's hand-made placements into real parents on update is what the owner meant by "an upgrade shouldn't break that".
- Dropping on an agent changes the parent only, not the space. If parent and subagent are in different spaces, each space's list
  shows its own agent at top level, as today.

## 13. Open questions

None. Decided by the owner on 2026-12-26: a move makes a real parent, on one machine or across; a mid-task agent asks first;
all three agents are told; permissions decide who may direct whom; an update never undoes a handover.

**Not done yet:** an end-to-end scenario for a move between two machines, and a check on two real machines.
