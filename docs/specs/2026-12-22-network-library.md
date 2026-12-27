---
status: active
date: 2026-12-22
---

# Feature Spec: Network Library (shared knowledge for every agent)

**Tier:** FULL   **Feature type:** UI, with engine and cloud work
**Architecture and terms:** [ADR 0008](../adr/0008-one-conduit-network.md)
**Ships together with:** [Network core](2026-12-22-network-core.md) ·
[People and access](2026-12-22-network-people-and-access.md).
**Builds on:** [Library](archive/2026-12-11-library.md) (shipped: collections, three read tools, exclusions)
and the Library in [conduit-network](2026-12-20-conduit-network.md) (built on `network/build`: history,
proposals, approval, friction log, applying to agent settings).

**Request (owner, 2026-12-22):** "It needs to ship. We need to have everything."

## 1. Problem frame

- **Job:** keep one approved set of instructions, skills and notes, and have every agent on every machine use
  it.
- **Actors:** people who approve; people and agents who propose; agents that read; each machine's engine.
- **Success outcomes:**
  1. An agent on a new machine finds the same skills as one on my laptop, with nothing copied by hand.
  2. An agent can suggest an improvement. It changes nothing until a person approves it.
  3. I can see what changed, who approved it, which machines use it, and go back.
- **Non-goals:** search by meaning; storing passwords or keys; editing by two people at once in one draft;
  replacing a project's own files in Git.

### Decisions

| ID | Decision | From |
|---|---|---|
| L-D1 | One Library. Folders added in Desktop become part of it. | Whiteboard, 2026-12-22 |
| L-D2 | Kept in Conduit Cloud with its version history. | Whiteboard, 2026-12-22 |
| L-D3 | A change is approved after reviewing its diff, with a passkey. | Whiteboard, 2026-12-22 |
| L-D4 | Agents read what their agent role's collections allow. | Owner, 2026-12-11 |
| L-D5 | Credentials are never served. | Owner, 2026-12-11 |
| L-D6 | Agents in a space can read the Library items assigned to it, in addition to L-D4. | Owner, 2026-12-22 |

**Reversed from 2026-12-11:** "own machines only" (people can now be given collections) and "agents only read"
(agents can now propose). Reading on demand stays the default. **Kept as shipped:** read activity (who, path,
when, never content), excludes the owner adds, **Locate** for a moved folder, and read and index limits.

## 2. Behavior & states

### 2.1 Structure
1. Each network has one Library, made of **collections** of folders and files. Items are skills,
   instructions or documents, recognised as they are today.
2. It has one current **version**. Every approved change makes a new one, with author, approver, time and
   note.
3. **Library** in Dashboard's navigation opens browsing: the tree, the item, and who can use it, side by side. Under
   it are **Changes** (with a count), **History**, **Machines** and **Friction**. The header's add button is **Add**.
   Nothing about the Library is in Editor.

### 2.2 Add content
1. **Add** takes a new file, an upload, or a folder on one of my machines.
2. A folder is previewed first: what will be added, what is left out and why, and total size. Nothing leaves
   the machine before **Add to Library**. If the person can approve, a passkey touch approves it in that step.
   Otherwise it becomes a pending change.
3. The folder stays connected. Later edits in it appear in Changes as one pending change per folder, updated
   as files change. Approved changes made elsewhere are written back to the folder if the file there is
   unchanged; otherwise it shows a conflict. Conduit never commits or pushes in that folder.
4. **Disconnect** keeps the content in the Library and leaves the folder alone.

### 2.3 Propose, review, approve
1. A person drafts an edit in the Library. An agent uses `submit_library_proposal` with files and a reason.
2. A change is **pending**, then **approved**, **declined** or **withdrawn**. If the files it touches have
   changed since, it is **out of date** and must be updated and reviewed again.
3. Review shows author, reason and the full diff, including deletions, renames and settings. Content is shown
   as text, never run.
4. **Approve** asks for a passkey touch and applies exactly what was shown. A person without a passkey is asked
   to add one there, which needs a fresh provider sign-in. **Decline** takes an optional reason, sent to the author.
5. Proposing needs the role permission and **Read and propose** on the collection. Approving needs its own role
   permission. An agent can never approve. One's own change can be approved by
   oneself, since many networks have one person.
6. Pending changes appear under the Needs you bell for people who can approve.

### 2.4 Read
1. `browse_library`, `search_library` and `read_library` work on every machine. They return the current version
   for the collections the agent may read: those its person may read and its agent role allows, plus the items
   assigned to its space (2.4.5). A person can't widen this with an agent role on their own machine.
2. Conduit Cloud sends an engine only what its owner may read. The engine keeps a sealed copy, so reading
   works offline, marked **Last updated {time}**. The copy stops opening after 7 days without contact.
3. An agent that works in more than one network names which Library it means; its own network is the default.
4. A collection is available to agent roles, as today, and can be shared with people at **Read** or **Read and
   propose**. Their agents get it only with "Also their agents", except through a space.
5. Items and collections can be **assigned to spaces**, any number of them. Every agent in the space can read
   them, whatever its agent role, and people in a shared space can view them. Only someone who may choose an
   item's readers can assign it to a shared space. Taking it out, or moving the agent, ends that reading.
6. Who and which spaces can use an item is managed **only in Library**, no longer in
   Settings › MCP › Roles. A space's page lists its items and
   opens them there; it has no control to add, remove or share them.

### 2.5 Apply to agent settings
1. **Machines** can also write chosen instructions, skills and settings into the Claude Code and Codex setup on
   that machine, so agents have them from the start.
2. It is off until the machine's owner turns it on, per machine, after a preview of every file to change. This
   is never done by anyone else, because these files direct what agents run.
3. Later versions apply by themselves, except one that adds or changes a hook, MCP server, permission or command.
   That waits for the machine's owner to confirm, unless they approved that version themselves.
4. Conduit changes only what it wrote. Other text and settings are kept. Removing an item from the Library
   removes what Conduit wrote for it.
5. If someone edited a part Conduit wrote, it stops for that file and offers **Keep mine**, **Use Library
   version** and **Compare**.
6. Each machine shows, per harness: version in use, **Waiting for you**, **Applying**, **Up to date**, **Conflict**, **Not
   installed** or **Offline**. The session menu shows the version it started with, and "Restart to use version {n}"
   when newer.
7. Confirmation covers changes that arrive through the Library. It is not a limit on programs that already run
   on the machine under its owner's account.

### 2.6 History
1. Choosing a version opens its changes, and any two can be compared. **Restore** makes a change that brings an old version back, and goes
   through review like any other.
2. History is kept for as long as the network. **Erase from history** removes a file from every version, for
   something added by mistake. It needs the network owner and a passkey, and leaves a marker.
   All the names the file has had go with it, and the screen lists them, along with other files that hold the same
   content. Someone else's pending change that touches the file loses that file and becomes out of date.

### 2.7 Friction log
1. An agent or person records what went wrong with `record_friction` or **Add entry**: what happened, project,
   session, and possible causes.
2. Entries are listed by time, can't be edited, and can be marked **Handled** with a link to a change.
3. Friction is evidence for people. Agents get it only when asked to read it; it is never an instruction and
   never applied to settings.

### 2.8 Moving over
1. After the update, folders already in Settings › Library keep working on that machine. Library in
   Dashboard offers **Add them to your network's Library**, using 2.2, with collections and agent roles carried over.
2. Settings › Library is replaced by a link to Library in Dashboard. Signed out, the folders stay available to
   agents on that machine only.

### 2.9 Current behavior

| Claim about today | How it was measured | Status |
|---|---|---|
| The shipped Library has collections, agent-role access and three read tools | Its spec and this session's `browse_library` tool | Measured |
| `network/build` has browse, drafts, review, approval, history and friction in its web app | UX inventory captures at b64e7614 | Measured |
| Its approval uses a second passphrase and a signing key | Same captures | Measured |
| It applies settings to Claude Code and Codex | Its spec and engine source | Source: ASSUMED |

## 3. Data / interface contract

```ts
type Version = { n: number; parent: number; author: Actor; approvedBy: PersonId; at: UtcTime; note: string };
type Change = { id: ChangeId; base: number; author: Actor; reason: string; files: FileChange[];
  state: 'pending' | 'out_of_date' | 'approved' | 'declined' | 'withdrawn' };
```

| Tool | Arguments | Returns |
|---|---|---|
| `browse_library`, `search_library`, `read_library` | As shipped, plus `network?` | As shipped, plus `version` |
| `submit_library_proposal` (exists) | `files`, `reason` (1–500), `requestId` | `changeId`, `pending` |
| `record_friction` | `what`, `project?`, `causes?`, `requestId` | `entryId` |

**Limits:** 1 MB per file, 16 MB per change, 500 MB per Library. Text can be edited; other files are replaced
whole.

**Never added:** everything the shipped Library refuses, and any file matching a known secret format. The
preview names each one left out. A match inside a proposed file blocks the change.

**Invariants**
- One approval wins at a time; the version number never skips or forks.
- The approval covers the exact files and base version the person saw.
- An engine keeps its last good copy if a new version fails its integrity check, and says so.
- Conduit Cloud can read the Library. Library says this when content is first added.

| Data / state | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| Folder content and edits | Engine watching the folder | Add preview, Changes | Yes |
| Proposals | Agents, people | Review, Needs you | Yes |
| Approval | Person with a passkey | Conduit Cloud, then every engine | Yes |
| Space assignments | People who may choose readers | Conduit Cloud, then read tools and the space page | Yes |
| Current version | Conduit Cloud | Engines' copies, read tools, Browse | Yes |
| Settings written on a machine | That engine | Claude Code, Codex | Yes |
| Applied state | That engine | Library › Machines, session menu | Yes |
| Friction entries | Agents, people | Library › Friction | Yes |

## 4. Edge cases & failure modes

| Condition | Expected behavior / recovery |
|---|---|
| Two people approve different changes at once | First wins; the other is out of date only if the same files changed |
| Agent proposes while offline | Kept by its engine and sent once on return |
| Same proposal sent twice | One change |
| Folder missing or its machine offline | Library content stays; the folder shows **Not available** |
| Folder deleted | One pending change that removes its files; never automatic |
| Secret found after approval | **Erase from history**; the screen says to replace the secret too |
| Machine stops halfway through applying | Finishes or undoes on restart; never reports up to date early |
| Library full | Adding is refused with the size; reading continues |
| Collection access removed | The engine refuses the next read and deletes its copy; an offline one does so on return, or stops opening after 7 days |
| Person who approved leaves | Their approvals stay valid |
| Text that tells an agent to approve or reveal something | Shown as text; agents have no approve tool |

## 5. Defaults vs. settings

| Decision | Default | Configurable? | Rationale |
|---|---|---|---|
| Edits in a connected folder | Wait for approval | No | The engine can't tell a person's edit from an agent's |
| New collection's readers | Nobody | Per agent role and person | Opt in, as shipped |
| Applying to agent settings | Off | Per machine | Changes files Conduit doesn't own |
| Members can approve | No | Custom role | Approved text directs everyone's agents |
| Restore | Goes through review | No | One path for every change |

## 6. Scope

One release with the other two specs. Nothing here is deferred. Out of scope: the non-goals in §1.
The design gate in Network core §6 applies.

## 7. Acceptance criteria

**EARS**
- When a change is approved, every online machine shall serve the new version within 10 seconds.
- While a machine is offline, its agents shall read its last copy, marked with its time.
- If the files a change touches have changed since, then the system shall refuse approval until it is updated.
- The cloud shall refuse any approval without a valid passkey confirmation for that exact change.
- If a version changes a command that runs on a machine, then it shall not apply there until that machine's owner
  confirms or has approved that version.
- When an item is removed, each machine applying it shall remove only what Conduit wrote.
- If a file matches an exclusion or a secret format, then it shall not leave the machine.
- When a collection is not available to an agent, results shall not reveal that it exists.
- When an item is assigned to a space, agents in that space shall be able to read it, and agents outside it shall
  gain nothing.
- When an old version is restored, it shall go through review and become a new version.
- When a file is erased from history, no version shall hold it and a marker shall remain.
- When a connected folder's file changed on both sides, Conduit shall show a conflict and overwrite neither.
- While a machine has had no contact for 7 days, its Library copy shall not open.
- If someone edited a part Conduit wrote, then Conduit shall stop applying to that file until a person chooses.
- Recording friction shall never change a version or an agent's settings.

**Gherkin**
```gherkin
Feature: Network Library
  Scenario: The same skill on a new machine
    Given my Library has the skill "code-review"
    When I add a server and start Codex there with an agent role that can read it
    Then Codex finds and reads "code-review" with nothing copied by hand

  Scenario: An agent improves a skill
    Given an agent proposes a change to "code-review"
    Then I see it under the Needs you bell, and no agent reads it yet
    When I review the diff and approve it with my passkey
    Then a new version exists and my other machines serve it

  Scenario: My own notes survive
    Given a machine applies the Library to Claude Code
    And I added my own lines to CLAUDE.md
    When a Library instruction is removed
    Then Conduit's part is gone and my lines remain

  Scenario: A member can't change instructions alone
    Given Sam is a Member with Read and propose on "Skills"
    When Sam edits a skill
    Then it waits for someone who can approve

  Scenario: Folders I already had
    Given two folders in Settings › Library before the update
    When I choose to add them to my network's Library
    Then I see what is included and left out before anything is sent
    And their collections and agent roles are kept
```

## 8. State catalog (UI)

| Component | State | What the user sees | Action |
|---|---|---|---|
| Library | Empty | "No items yet" | Add a folder, New file |
| | Existing folders found | "2 folders on {machine} aren't in your network yet" | Review and add |
| Browse | Loading / failed / no match / nothing picked | Skeleton / reason / "Nothing matches" / tree alone | none / Retry / Clear / Pick |
| | Offline copy | "Last updated {time}" | Retry |
| Item | Reading / editing / conflict on save | Text, kind, spaces and readers, with an edit icon / draft / newer version | Edit / Propose, Discard / Compare |
| Add folder | Checking / preview / secrets found | Progress / included, left out, size / named files | Cancel / Add to Library / Back |
| Changes | None / pending / out of date | "Nothing to review" / list / reason | none / Review / Update |
| Review | Ready / no permission / no passkey | Diff, reason / "Waiting for someone who can approve" / prompt | Approve, Decline / none / Add passkey |
| | Approving / approved / failed | Busy / "Version {n} is live" / reason | none / View / Retry |
| History | List / compare | Versions / diff | Compare, Restore |
| Machines | Per §2.5.6 | A check when up to date, otherwise the button that resolves it; state and version in the tooltip | Turn on, Resolve |
| Apply preview | Ready / conflict | Files and exact changes / both sides | Turn on / Keep mine, Use Library version |
| Friction | Empty / list | "Nothing recorded" / entries | Add entry / Mark handled |

## 9. Interaction inventory (UI)

| Component | Actions | Pointer | Keyboard | Touch | Context menu | ARIA |
|---|---|---|---|---|---|---|
| Library sections | Switch | As Dashboard navigation, Network core §9 | Same | Same | none | Same |
| Item tree | Open, rename, move, delete (all as changes) | Click | Arrows, Enter, F2, Delete | Tap; long press | Same actions | `tree` |
| Diff | Next and previous file, expand | Click | Existing review shortcuts | Tap | none | As Review today |
| Approve | Approve, decline | Click | Tab, Enter, then device passkey | Tap | none | `button`; result announced |
| Collection readers | Add, change, remove | Click | Type, arrows, Enter | Tap | none | `combobox` |
| Turn on applying | Preview, confirm | Click | Enter, Esc | Tap | none | `dialog` |
| Erase, disconnect | Confirm, naming the effect | Click | Enter, Esc | Tap | On the row | `alertdialog` |

## 10. Accessibility & i18n (UI)

Network core §10 applies. Also: added and removed lines carry a sign and a label, not only colour; approval,
new versions and conflicts are announced politely; Library content is shown as written and never translated;
file names sort by locale.

## 11. Design tokens (UI)

Existing tokens, including the diff colours from Review. No new roles.

## 12. Assumptions

1. Agent settings are written for Claude Code and Codex in this release, the two harnesses `network/build`
   supports. Every harness with Conduit's tools can read the Library.
2. The history format and what to reuse from `network/build` are decided in the plan.

## 13. Decisions Needed

None.
