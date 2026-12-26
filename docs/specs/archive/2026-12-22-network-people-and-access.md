---
status: implemented
date: 2026-12-22
---

# Feature Spec: People and access (invites, roles, sharing)

**Tier:** FULL   **Feature type:** UI, with engine and cloud work
**Architecture and terms:** [ADR 0008](../../adr/0008-one-conduit-network.md)
**Ships together with:** [Network core](2026-12-22-network-core.md) · [Library](2026-12-22-network-library.md).

**Request (owner, 2026-12-22):** "Think of it as social media for agents or companies for agents … we can
invite people, associate, and give specific permissions and roles to them."

## 1. Problem frame

- **Job:** bring someone into my network, give them exactly what they need, and take it back at once.
- **Actors:** network owner; members, each with a role; the owner of each machine; agents, each acting for
  one person.
- **Success outcomes:**
  1. An invited person joins with one link and one sign-in, and sees only what was shared.
  2. I can answer "who can reach this machine or session, and how?" on one screen.
  3. Removing someone ends everything they had within 5 seconds. One exception: a Library copy on a machine that is
     offline (Library §2.4).
- **Non-goals:** public profiles or finding strangers; billing by seat; company single sign-on; sharing
  model subscriptions.

### Owner decisions (2026-12-22)

| ID | Decision |
|---|---|
| P-D1 | Ready-made roles and custom roles. |
| P-D2 | New people see only what is shared with them. |
| P-D3 | Members bring their own machines, and those stay theirs. |
| P-D4 | Other people's machines always need their owner's permission. Not even the network owner gets in without it. |
| P-D5 | Control is full control: whatever I can do in that session, including reaching my other machines and agents. Conduit warns before I give it and adds no limit. |
| P-D6 | A space is a grouping a person defines. Agents and Library items are assigned to it, whichever person, machine or harness they belong to. |
| P-D7 | People in a shared space can view its agents and Library items. Control of an agent still comes only from its owner. |

## 2. Behavior & states

### 2.1 Two separate things: role and access
- A **role** is what a person may do in the network: invite, manage roles, bring machines, change the
  Library.
- **Access** is what a person may reach: one session, a space or a machine, at one level.
- A role never opens a machine or a session. Access never lets someone manage people.
- Conduit already has **agent roles** (Observer, Worker, Lead) in Settings › MCP. They limit an agent's tools
  and are unchanged. The interface calls those "Agent roles" and these "Roles".

| Role permission | Owner | Admin | Member | Guest |
|---|---|---|---|---|
| See people in the network | all | all | all | those who share with them |
| Bring their own machines | yes | yes | yes | no |
| Propose Library changes | yes | yes | yes | no |
| Approve Library changes | yes | yes | no | no |
| Invite and remove people, assign roles below their own | yes | yes | no | no |
| Create and edit custom roles | yes | yes | no | no |
| Create Library collections and choose who reads them | yes | yes | no | no |
| See the network's activity | yes | yes | no | no |
| Rename, hand over or delete the network; erase a file from Library history | yes | no | no | no |

A custom role is a name, any of these permissions except the last, and the **highest access level** it can be
given. Ready-made roles allow up to Control and start; they can be duplicated, not edited.

| Access level | Allows |
|---|---|
| **View** | Read the terminal, files, changes and messages |
| **Control** | View, plus type, answer requests, edit files, use Git and stop. Anyone who can type in a terminal can already do the rest |
| **Control and start** | Control, plus start agents there and browse its folders to choose where (Network core §2.9). Machines only |
| **Also their agents** | An extra switch, off by default. That person's agents get the same level |

Machine settings and agent permissions belong to the machine's owner at every level.

### 2.2 Invite
1. **Invite** asks for a role (Guest by default) and, optionally, what to share. It makes a link, which can
   be copied or emailed. The link works once and expires after 7 days. An emailed invite works only for an
   account with that verified address. The inviter is told who joined. If a copied link includes Control, the
   inviter confirms the person's account before Control starts.
2. The invited person sees who invited them, to which network, as what, and what is shared. They sign in and
   choose **Join** or **Decline**.
3. After joining, someone whose role allows it is offered **Bring a machine**, listing their existing
   machines. None is added unless picked, and adding one shares nothing.
4. Pending invites show role, expiry, **Copy link** and **Cancel**.

### 2.3 Share
1. **Share** on a session, space or machine opens one dialog: people, level, "Also their agents", and who
   already has access. For a space the level is View only.
2. Before saving, it says what is included. A session: that session and its folder. A space: item 4. A machine:
   every session and folder on it.
3. Control needs a confirmation: "Sam can do anything you can on {machine}, and reach your other machines through this
   agent."
4. Sharing a **space** gives people View of my sessions and Library items in it, listed first, and of ones added
   later. Each person in the space can add their own sessions, which everyone there can then view. Nobody can
   add someone else's session. Library items whose readers I may not choose are named and left out.
5. Adding or starting a session in a shared space says "Everyone in shop can view this" before it happens. An
   owner can also give Control of their own sessions there, one or all. Being in the space never gives it.
6. Taking a session out of a space, or leaving the space, ends the View that came from it. Either the session's
   owner or the space's creator can take it out.
7. Whoever has access sees who else is attached.

### 2.4 Control and agents
1. Control of a session is full control. The person can do everything its owner can do there, and the agent keeps its own
   connections, tools and reach, whoever is typing. Nothing in the session is limited or marked because of it.
2. Every action taken there runs as the session's owner. Activity records who had control and when, never content.
3. An agent Sam starts on my machine acts for me, like every agent there. Letting someone start agents therefore gives them what
   I can do from that machine, and the confirmation says so. Two agents working on one task can always message and report to each
   other, whoever owns their machines.

### 2.5 People in Dashboard
1. **People** lists everyone in the network: picture, name, role, number of shared items, machines brought and last
   seen. **Roles** and **Activity** sit under it in the navigation; Activity shows only to people whose role allows it.
   The header's add button is **Invite**.
2. Picking a person shows both directions beside the list: **What they can reach** and **What they share with me**,
   each row with **Change** and **Stop sharing**. A shared space is one row.
3. **Roles** lists ready-made and custom roles with the number of people in each. Deleting a used role asks
   for a replacement first.
4. **Activity** records invites, joins, role and access changes, control changes, sessions started by others,
   and removals: who, what, when. It never records content.

### 2.6 Leaving
1. **Remove** and **Leave network** take the person's machines with them. Access ends both ways, open views
   close with "You no longer have access", and their waiting requests and messages are cancelled.
2. Sessions they started on my machine stay running, stop accepting them, and appear in Needs you with **Keep**
   and **Stop**.
3. A network has one owner. **Hand over** needs the new owner to accept; the old one becomes an Admin.
4. **Delete network** asks for its name. It removes memberships, access and the Library. Machines stay with
   their owners.
5. Everyone always owns a network. Handing over or deleting the only one gives them a new, empty one, where the
   spaces made on their own machines go from then on.
6. Taking a machine out of a network ends the access its people had to it through that network. Before it
   happens, the screen says how many people that is. Someone who shares another network with that machine in it
   keeps their access.

### 2.7 Current behavior

| Claim about today | How it was measured | Status |
|---|---|---|
| Other people connect through guest links with their own sharing screens | v0.77.0 changelog; inventory captures | Measured |
| `network/build` has one owner and no other people | Its spec, "multiple owners" listed as future; web captures | Measured |
| Remote file access refuses some credential files, but not `.npmrc`, `*.pem` or `.aws` | `packages/workspace/network/fs-deny.ts` | Source read; ASSUMED until run |

## 3. Data / interface contract

```ts
type Role = { id: RoleId; name: string /* 1–40 */; builtIn: boolean; permissions: Permission[]; maxLevel: Level };
type Level = 'view' | 'control' | 'control-start';
type Grant = { id: GrantId; to: PersonId; on: { kind: 'session' | 'space' | 'machine'; id: string };
  network: NetworkId; level: Level; agentsToo: boolean; by: PersonId; at: UtcTime };
```

**Invariants**
- A session belongs to the owner of the machine it runs on, whoever started it. It acts for that owner, so an agent never acts for one person on another person's machine.
- Only a machine's owner creates a grant for it or anything on it. Adding a session to a shared space is its owner
  granting View to the people there. A grant on a space is always View.
- A grant belongs to one network, is capped by the person's role there, and ends when either person leaves it.
  Of the grants that apply, the strongest counts.
- Lowering a role's highest level lowers existing grants at once.
- Session access reaches that session's folders only, never the refused files in Network core §3. It never lets
  anyone browse the machine's other folders.
- Someone who has only a worktree of a repository sees the review marks of its own branch and commits. Marks
  made on a patch name no branch or commit, so they never see those, not even their own.
- Network permissions are checked by Conduit Cloud, access by the engine.

**Errors:** no access · role can't have that level · not the machine's owner · invite used, expired or
cancelled · needs a person's own action.

| Data / state | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| Invites, memberships, roles | People screens | Conduit Cloud | Yes |
| Grants | Share dialog | Cloud, then the owning engine | Yes |
| Who has control now | Engine | Agent bar | Yes |
| Activity | Cloud and engines | People › Activity | Yes |

## 4. Edge cases & failure modes

| Condition | Expected behavior / recovery |
|---|---|
| Invite opened by someone already in the network | Says so and opens the network, and offers to add the items the invite shares |
| Invite used, expired or cancelled | Says which, and to ask for a new one |
| Invite opened under the wrong account | The page shows the account, with **Use another account** |
| Two people edit one role | The second save is refused and shows the newer version |
| Admin tries to change the owner or another admin | Not offered; refused by the cloud |
| Machine in two networks with different access | Strongest grant applies; its access page lists both |
| Access removed while typing | Typing stops, view closes; the agent keeps running |
| Machine offline when access is removed | Conduit Cloud stops routing at once; the machine applies it before accepting anything on return |
| Someone with Control asks the agent to reach my other machine | It works, as it would for me |
| Space shared, then a session leaves it | Access through the space ends |
| Person deletes their account | Networks they own must be handed over or deleted first |
| 200 people, 1,000 grants | First rows within 1 second; search responds within 100 ms |

## 5. Defaults vs. settings

| Decision | Default | Configurable? | Rationale |
|---|---|---|---|
| New invite's role | Guest | Per invite | Least access |
| Shared items on joining | None | Per invite | P-D2 |
| Level in Share | View | Per share | Least access |
| Also their agents | Off | Per share | Runs unattended |
| Limit while someone else controls | Always on | No | P-D5; a safety rule, not a preference |

## 6. Scope

One release with the other two specs. Nothing here is deferred. Out of scope: the non-goals in §1.
The design gate in Network core §6 applies.

## 7. Acceptance criteria

**EARS**
- When an invited person joins, the client shall show them only shared items and permitted people.
- When access is removed, the engine shall refuse that person and their agents within 5 seconds and close
  their open views.
- If someone other than a machine's owner tries to grant access to it, then the system shall refuse, whatever
  their role.
- When Control is about to be given to another person, the client shall show the warning in §2.3 first.
- While another person has control of a session, its agent shall keep the reach it has for its owner.
- When a level is above a role's highest level, the Share dialog shall disable it and say why.
- When a role changes, the change shall apply without anyone signing in again.
- The system shall record every change of role, access and control in Activity, without content.
- If an invite is used, expired, cancelled or opened by an account it wasn't emailed to, then nobody shall join with it.
- When a used role is deleted, its people shall first get a replacement role.
- When someone leaves or is removed, their machines, access, waiting requests and messages shall go with them.
- The network shall change owner only when the new owner accepts, and shall be deleted only by its owner.
- If a person with View or Control of a session, but not Control and start, asks to browse the machine's folders, then
  the machine shall refuse.
- When a session is added to a shared space, the people there shall be able to view it and not control it.
- If someone tries to add another person's session to a space, then the system shall refuse.

**Gherkin**
```gherkin
Feature: People and access
  Scenario: One space, two people's agents
    Given I share the space "shop" with Sam
    When Sam adds an agent from Sam's laptop to "shop"
    Then we both see one "shop" with my agents and Sam's
    And I can view Sam's agent but not type in it until Sam gives me Control

  Scenario: Sharing one session to watch
    Given I invite Sam as a Guest with View on one session
    When Sam joins with Google
    Then Sam sees that session marked with my picture and no other session or machine
    And Sam can read its terminal, files and changes but cannot type

  Scenario: Control is full control
    Given my agent on machine A can reach my machine B
    When I give Sam Control of that agent's session and accept the warning
    Then Sam can type there, and the agent still works on machine B
    And Sam's own Machines page shows neither machine
    When I stop sharing
    Then Sam's view closes and Sam can't type there again

  Scenario: A forwarded invite
    Given I email Sam an invite that includes Control
    When someone with another address opens it
    Then they can't join with it

  Scenario: A member's machine stays theirs
    Given Sam is a Member and brings a laptop to my network
    When I open Sam's laptop
    Then I see it in Machines, locked, and that Sam hasn't shared it
    And I can ask Sam for access

  Scenario: A custom role
    Given I create the role "Reviewer" with View as its highest level
    When I share a session with a Reviewer
    Then Control is not available and the reason is shown

  Scenario: A member leaves
    Given Sam started a session on my machine
    When Sam leaves the network
    Then Sam's machines disappear and Sam loses all access
    And I am asked whether to keep or stop that session

  Scenario: Two networks in one view
    Given I own a network and I'm a Member of Sam's
    Then Dashboard shows sessions from both
    And Sam's are marked and can be filtered out
```

## 8. State catalog (UI)

| Component | State | What the user sees | Action |
|---|---|---|---|
| People | Only me / populated | You alone, and the add button / list | Invite |
| | Pending | Role, expiry | Copy link, Cancel |
| Invite dialog | Editing / link ready / failed | Role and items / link / reason | Create link / Copy, Email / Retry |
| Invite page | Ready / signed out / used, expired, cancelled | §2.2 details / same, with sign-in / which one | Join, Decline / Continue / none |
| Bring a machine | Has machines / none | List, none ticked / how to add one | Add, Skip |
| New space | Editing / failed | Name, my agents to add / reason | Create / Retry |
| Share space dialog | Ready | What the person will be able to view, listed | Share space |
| Share dialog | Empty / has access / confirm Control | People search / current list / warning | Share / Change, Stop / Share, Back |
| Picked person | Nobody picked / nothing shared / populated | The list alone / empty list with its add button / two lists | Pick / Share / Change |
| Role editor | New / unsaved / in use | Permissions / save bar / who is affected | Save, Discard |
| Network settings | Owner / others / handing over | Name, hand over, delete / read-only, Leave / waiting for acceptance. Names the network when there are several | Save / Leave / Cancel |
| Machine, no access | Locked | Lock, name, owner's picture | Ask for access |
| Access request | Waiting / received / declined | "Asked" / under the bell / "Sam declined" | Cancel / Allow, Decline / none |
| Access removed | Shown once, in Editor | "You no longer have access" | Dashboard |
| Activity | Empty / populated / no match | "Nothing yet" / rows / "Nothing matches" | none / filter / Clear |

## 9. Interaction inventory (UI)

| Component | Actions | Pointer | Keyboard | Touch | Context menu | ARIA |
|---|---|---|---|---|---|---|
| Person row | Pick, change role, remove | Click | Arrows, Enter | Tap | Same actions | `row` |
| People search | Find, pick, remove | Click | Type, arrows, Enter, Backspace | Tap | none | `combobox`, multi-select |
| Level | Choose | Click | Arrows | Tap | none | `radiogroup`, disabled reason described |
| Also their agents | Toggle | Click | Space | Tap | none | `switch` |
| Role permission | Toggle | Click | Space | Tap | none | `checkbox` with description |
| Invite, Share | Save, copy, close | Click | Focus trapped, Esc | Tap | none | `dialog` |
| Remove, leave, hand over, delete | Confirm, naming the effect | Click | Enter, Esc | Tap | On the row | `alertdialog` |

## 10. Accessibility & i18n (UI)

Network core §10 applies. Also: access removed is announced assertively; level and role are words where they
are chosen; an eye icon named "View" may stand for the level in lists; people with the same name are told apart by email; names may be in any script and shorten with the
full name in a tooltip; role names a person types are never translated.

## 11. Design tokens (UI)

Existing tokens, plus `person-marker` from Network core. No other
new roles.

## 12. Assumptions

1. Asking for access to a locked machine goes to its owner's Needs you.
2. Control of one session doesn't list the owner's other machines in the other person's own Dashboard.
3. Files an agent already read before a share began can still be seen by a person given access. The Control
   confirmation says so.

## 13. Decisions Needed

| # | Severity | Decision | Default until answered |
|---|---|---|---|
| 1 | medium | What "below their own" means for a custom role | Fewer permissions, all of them ones the assigner has, and no higher level |
| 2 | medium | Where Network settings opens | A **Network** page in the full-screen Settings |
| 3 | medium | Which network People and Library show when a person is in several | The last one used; a network picker in the header appears only then |
