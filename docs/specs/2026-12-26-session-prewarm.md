---
status: proposed
date: 2026-12-26
---

# Feature Spec: Files and Changes ready when a session opens

**Tier:** FULL   **Feature type:** non-UI (what loads when; no new screens or controls)
**One-line request:** "Pre-warm the File Explorer and Git changes as soon as the user connects to that session. Obviously
non-blocking … the terminal window [is] more important … the mapping of the file tree (or perhaps some of the files that are
… modified more recently) … make sure that we don't end up having memory leaks."
**Builds on:** [Demand-driven resources](2026-11-03-demand-driven-resources.md) (hidden sessions hold no watch and run no
git) and [Network core](2026-12-22-network-core.md) §2.5 (nothing is asked of a machine before a session is opened).

## 1. Problem frame

- **Job:** when I open Files, a folder or a changed file in a session I'm already in, it is there. I don't wait for another
  trip to that machine.
- **Actors:** the person at a client (Desktop or browser); the engine of the session's machine, near or far.
- **Terms:** a session is **opened** when it is on screen in the Editor, to view or to control. To **warm** is to fetch
  quietly what the person will probably open next.
- **Priority:** the shape of the whole tree. The person can click through it without waiting; a file's content may take a moment.
- **Success:** §7's times are met on a 50 ms connection; the terminal appears no later than today; memory stays under the
  fixed limits in §5, however many sessions are opened in a day.
- **Non-goals:** warming sessions that aren't open, including on hover or in the Dashboard; new watches; search or
  code-intelligence indexes; images, PDFs and other binary files; keeping anything on disk; new settings.

## 2. Behavior

### 2.1 Order
1. **Terminal.** Opening a session asks for its terminal as today. Warming waits for the terminal's first output, or 1
   second, whichever is first. A session with no live terminal starts at once.
2. **Changes.** Sent as today: the last known list at once, then a fresh one.
3. **Tree.** For each folder of the session, the names of everything in it, all levels down, up to 20,000 entries. It comes
   level by level, so the top is there first and a large project is cut at its deepest folders, not at a side. Folders the
   person had expanded, and those on the way to the open file, come before the rest.
4. **Recent files.** Up to 5 changed text files, newest first: the diff, which is what a click in Changes opens.

What a person asks for always goes first. While such a request waits for its answer, no new warming request is sent. If they
ask for something that is being warmed, that request becomes theirs: it is not sent twice, and it may show errors again.

### 2.2 Beyond the limit
A folder the limit left out looks like any other. Expanding it loads it as a click does today, then warms what is below it, up
to 2,000 entries. So a very large project still stays ahead of the person.

### 2.3 Using what is warm
Opening something warm shows it at once and reads it again in the background. If it changed, the view updates in place, keeping
scroll and expansion. This holds for **every** folder a person expands, not only the top level: today a folder whose contents
are already known is not read again when it is expanded, so warm folders would stay old. Warm content is never saved from or
treated as current until that read has answered.

A folder that could not be read is never kept as an empty one. It stays unknown, and a click loads it as today.

### 2.4 Stopping
Warming for a session stops when it leaves the screen, closes, loses access, or its machine goes offline. Requests not yet
sent are dropped, and never sent again after a reconnect; an answer that still arrives is ignored. Warming alone never keeps a machine
connected or retried. Coming back lists the trees again and skips diffs that are still warm.

### 2.5 Current behavior

| Claim about today | How | Status |
|---|---|---|
| This whole repo, without ignored folders' contents: 441 folders, 5,728 entries, 7 levels. 138 KB, 32 KB compressed, 105 ms with one ignore check per level | Script on this Mac, twice, warm disk cache | Measured |
| The first 4 levels hold 3,947 of those entries, the first 5 hold 5,257 | Same | Measured |
| Each listing also runs `git check-ignore`: 13 folders one by one 90 ms, all in one run 9 ms | Script on this Mac, three runs | Measured |
| For another machine's client that check isn't cached, so each re-read repeats it | `host.ts` `createIgnoredNames` | Read, not run |
| The tree is asked for only once the Files panel shows it, then one request per folder as each is expanded | `folder-section.tsx` (mount effect, `toggleExpand`) | Read, not run |
| Changes are sent when a session is shown, whichever panel is open. Line counts are sent only while Changes or Review is open | `changes.ts` `show`, `app.tsx` `changes:subscribe` | Read, not run |
| A diff is read on the first click | `readDiff`; `content-cache.ts` | Read, not run |
| The kept trees (`treeCache`) have no limit and outlive their session, until the explorer is collapsed, which drops them all | `right-pane.tsx`, `app.tsx`: nothing evicts, and the pane unmounts | Read, not run |
| Terminal and workbench traffic to a machine share one connection | `connect-peer.ts` `open` | Read, not run |

The rows that were read were confirmed by a second reader. Slice 1 starts by measuring opening Files, a folder and a diff on a 50 ms link, so that the gain is known and not assumed.

## 3. Interface contract

- **Tree:** one new request per project folder: where to start, how many entries at most, and which folders to take first. The
  engine walks the levels in order, with one ignore check per level, and answers in parts of at most 32 KB. The client asks for
  each next part, so the terminal and the person's own requests go between parts. An entry is a name and its kind, never content.
  A folder that can't be read, or was left out, is marked so, which today's `readDir` hides as an empty list.
- **Recent files:** Changes entries carry the file's modified time, and a diff request may carry a size limit. The engine
  looks up both sizes first and answers "too large" without reading. It goes through the existing diff queue, one at a time,
  marked as sent by the app so that a failure is silent.
- **Older machines:** an engine says which of these it supports, and one that doesn't is never asked, because its strict
  schemas would refuse the message. There, everything loads on click as today.
- **Where it is kept:** one store for the window, outside the explorer panel, which is unmounted while collapsed. The panel
  reads its trees from there. Warm diffs have their own part, apart from the cache Review uses, so that neither pushes the
  other out. Each entry knows its size and the sessions it belongs to.
- **Access:** every warming request passes the same checks as a click, for the same person. It grants nothing: a file read
  this way is not added to the files this window may save.
- **Invariants:** no toast, error or loading state ever comes from warming. No watch is opened. Git
  runs only for the ignore check and for those diffs. Warming never marks a file as read or reviewed, and never appears in Activity as the
  person's own action.

| Data | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| Opened, left | Client's shown sessions | Warming queue | Yes |
| Terminal's first output | Terminal channel | Warming queue | Yes, read only |
| Folder lists | Engine, new request | Warm store, Files panel | Yes |
| Kept trees | Warm store, Files panel | Files panel, reveal in tree | Yes. The panel's own cache goes away |
| Modified time, size limit | Engine's Changes and diff reads | Warming queue | Yes |
| Warm diffs | Warming queue | Diff tabs, Review | Yes |

## 4. Edge cases

| Condition | Expected behavior |
|---|---|
| Quick switching through sessions | Warming starts only after a session has been open for 300 ms, so passing through costs nothing |
| Folder with more than 1,000 entries | Marked as left out, so it can't use up the limit. A click lists it as today |
| Linked folders | Shown, never followed, so a loop can't form |
| Very large or network folder | The engine stops walking after 2 seconds and marks the rest as left out |
| Several folders, or two sessions in a split | One queue and one set of limits for the window; the focused session goes first |
| Two sessions on the same folder | Warmed once, shared. Dropped when neither is open or listed |
| Agent keeps writing | Nothing is warmed again because of a change. §2.3 catches up on opening |
| Ignored folders (`node_modules`, build output) | Shown in the tree as today, never warmed inside |
| View-only or partly shared session | Only what that person may list or read. The rest is skipped silently |
| Access removed | Everything warm from that machine or session is erased at once |
| Phone, or a browser that asks to save data | Tree only, no file contents |
| Reconnect after a drop | Open panels re-read as today; warming resumes after them |
| Person has unsaved text in a warmed file | Their text wins. Warm content never replaces a tab's |

## 5. Limits

Fixed, not settings. Each is per window.

| Resource | Limit | When full |
|---|---|---|
| Tree entries warmed per project folder | 20,000, any depth | Deeper folders load on click (§2.2) |
| Size of one part | 32 KB | The next part is asked for |
| Trees kept | 20 project folders, 100,000 entries in all | The one unused longest goes. One on screen never does |
| Warm diffs | 20 files, 8 MB in all, 256 KB each side | The oldest goes |
| Requests in flight | 1, for a tree part or a file | Wait in the queue |
| Time kept after a session leaves the screen | 10 minutes for diffs. Trees follow the limit above | Erased |

A closed session's trees and diffs go at once, unless another listed session has the same folder. The tree limit also covers
trees the person opened, which fixes today's growth.

## 6. Scope slicing

- **Slice 1:** measure; the store with its limits; re-reading a folder on every expand. Useful without any warming.
- **Slice 2:** warm the whole tree.
- **Slice 3:** recent diffs.
- **Later, if the numbers ask for it:** line counts with the first Changes list.
- **Out of scope:** everything in §1's non-goals.

## 7. Acceptance criteria

On a 50 ms connection, in a session that has been open for 3 seconds:

- When the person opens Files, the first rows shall show within 100 ms, with no loading state.
- When the person expands any folder within the entry limit, at any depth, its contents shall show within 100 ms.
- In a project of 6,000 entries, the whole tree shall be warm within 1 second after the terminal's first output.
- When the person opens one of the 5 newest changed files within the size limit, its diff shall show within 150 ms.
- The time from click to the terminal's first output shall not grow by more than 50 ms at the 95th percentile, also when the session before it was still being warmed.
- If the session leaves the screen, then no further warming request shall be sent for it.
- If a warming request fails, then the person shall see nothing, and a click shall load as it does today.
- When a person expands a warm folder that changed since, the change shall show without a refresh.
- While nobody opens or changes anything, warming shall send nothing.
- After opening and closing 100 sessions, kept trees and diffs shall be within §5, and the store shall list no entry,
  byte or owner of a closed session.
- When access is removed, warm content from that session shall be gone before the "no access" message shows.

```gherkin
Scenario: Files opens ready
  Given I opened a session on another machine and its terminal is showing
  When I open Files for the first time
  Then I see its folders at once
  And the machine is asked for the top level again in the background

Scenario: The agent changed the folder meanwhile
  Given the tree was warmed and the agent then added a file
  When I open Files
  Then the warm tree shows at once, and the new file joins it without moving my scroll

Scenario: Passing through
  When I switch through five sessions within a second
  Then only the one I stay on is warmed
```

**Tests:** unit tests for the queue (order, limits, stopping) and for what is dropped; an e2e on a delayed link beside
`remote-workbench.e2e`; a 100-session run beside the tests in `workspace-resources`.

## 8. Assumptions

- "Connected" means the session is on screen in the Editor, to view or to control. Selecting it in the Dashboard isn't enough.
- "Recent" means changed in Git and newest on disk. Git already lists those, so nothing needs to scan the project.
- Local sessions use the same path. Their gain is small, but one behavior is simpler to keep right.
- The numbers in §5 are starting points from the measurement in §2.5. Slice 1 may change them, and records why.

## 9. Decisions

Decided by the owner on 2026-12-26: the shape of the whole tree is warmed, not one level. File contents may load on click.

### Needed

None that change the build. Pre-warming covers sessions on screen only; say so if hovering or the Dashboard should count.
