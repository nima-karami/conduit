---
status: active
date: 2026-12-26
---

# Feature Spec: Files and Changes ready when a session opens

**Tier:** FULL   **Feature type:** non-UI (what loads when; no new screens or controls)
**One-line request:** "Pre-warm the File Explorer and Git changes as soon as the user connects to that session. Obviously
non-blocking … the terminal window [is] more important … the mapping of the file tree (or perhaps some of the files that are
… modified more recently) … make sure that we don't end up having memory leaks."
**Builds on:** [Demand-driven resources](2026-11-03-demand-driven-resources.md) (hidden sessions hold no watch and run no
git) and [Network core](archive/2026-12-22-network-core.md) §2.5 (nothing is asked of a machine before a session is opened).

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
3. **Tree.** For each folder of the session, the names of everything in it, all levels down, up to the budget in §5. It comes
   level by level, so the top is there first and a large project is cut at its deepest folders, not at a side. Folders the
   person had expanded, and those on the way to the open file, come before the rest.
4. **Recent files.** Up to 5 changed text files, newest first: the diff, which is what a click in Changes opens.

What a person asks for always goes first. While such a request waits for its answer, no new warming request is sent. If they
ask for something that is being warmed, that request becomes theirs: it is not sent twice, and it may show errors again.

### 2.2 Beyond the limit
A folder the budget left out looks like any other. Expanding it loads it as a click does today, then warms what is below it, up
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

The rows that were read were confirmed by a second reader. They describe the code before slice 1.

Slice 1 started by measuring what a click waits for, between two real engines and the test Cloud, on a project of 5,770
entries. The delay is what the test relay adds to each message, so a request and its answer take it twice. The relay itself
takes about 55 ms a round trip, also without a delay. Middle of six or seven runs:

| Click | No delay | 25 ms each way | 50 ms each way |
|---|---|---|---|
| Files, the top level | 56 ms | 111 ms | 169 ms |
| A folder | 53 ms | 111 ms | 170 ms |
| A changed file's diff | 54 ms | 113 ms | 170 ms |

Each level opened is another such wait. None of the budgets in §5 had to change.

After slice 2, on the same project and link. A warm tree needs no request to show, so those clicks wait for nothing:

| From | No delay | 25 ms each way | 50 ms each way |
|---|---|---|---|
| Session on screen to the whole tree warm, with the 300 ms of §4 | 366 ms | 531 ms | 689 ms |
| New file on disk to its place in a tree that isn't expanded there | 576 ms | 661 ms | 794 ms |

It took 3 requests, 230 KB as the cache counts it, and nothing was sent while nothing happened.

After slice 3, with 5 recent diffs: all of it was warm 2.1 s after the session showed, at 50 ms each way. Opening its terminal
20 times each way took 1,122 ms in the middle and 1,129 ms at the 95th percentile with nothing being warmed, and 1,112 ms and
1,115 ms while the tree was.

## 3. Interface contract

- **Tree:** one new request per project folder: where to start, how many bytes at most, and which folders to take first. The
  engine walks the levels in order, with one ignore check per level, and answers in parts of at most 32 KB. The client asks for
  each next part, so the terminal and the person's own requests go between parts. An entry is a name and its kind, never content.
  A folder that can't be read, or was left out, is marked so, which `readDir` hid as an empty list. Its answer now says
  `unread`. An older engine doesn't, and there the folder still looks empty.
- **Recent files:** Changes entries carry the file's modified time, and a diff request may carry a size limit. The engine
  looks up both sizes first and answers "too large" without reading. It waits in the warming queue, one at a time,
  marked as sent by the app so that a failure is silent. The diff tabs' own queue can't carry it: there it would hold back a
  click on the same file until its answer came. A click meanwhile is sent at once, as the read again that a warm diff gets
  anyway, and whichever answer comes first shows.
- **Older machines:** an engine says which of these it supports, and one that doesn't is never asked, because its strict
  schemas would refuse the message. There, everything loads on click as today. Diffs are asked for only where a tree was
  answered, which also covers an older engine on this computer.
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
| Folder with more than 1,000 entries | Marked as left out, so it can't use up the budget. A click lists it as today |
| Linked folders | Shown, never followed, so a loop can't form |
| Very large or network folder | Each part is answered after 2 seconds at most and the next one goes on from there, so only the memory limit ends the walk. A level that takes 10 seconds ends it too |
| Several folders, or two sessions in a split | One queue and one set of limits for the window; the focused session goes first |
| Two sessions on the same folder | Warmed once, shared. Dropped when neither is open or listed |
| Agent keeps writing | The changed folders are read again, together (§5.4). Diffs wait for a click |
| Ignored folders (`node_modules`, build output) | Shown in the tree as today, never warmed inside |
| View-only or partly shared session | Only what that person may list or read. The rest is skipped silently |
| Access removed | Everything warm from that machine or session is erased at once |
| Phone, or a browser that asks to save data | Tree only, no file contents |
| Slow first connection, or a reconnect after a drop | Open panels re-read as today; the trees are listed when the machine answers |
| The machine's git gives no answer | The walk stops there, since what is ignored isn't known |
| Person has unsaved text in a warmed file | Their text wins. Warm content never replaces a tab's |

## 5. The cache

One in-memory cache per window, limited by **bytes**, never saved to disk. The numbers are fixed, not settings.

### 5.1 Budgets

| Budget | Desktop, browser | Phone | When full |
|---|---|---|---|
| Trees, all projects together | 24 MB | 6 MB | The tree unused longest goes |
| Diffs, all sessions together | 8 MB, at most 256 KB a side | None warmed | The diff unused longest goes |
| One project's tree, when warmed | 2 MB, about 65,000 entries | 0.5 MB | Deeper folders load on click (§2.2) |

- Trees and diffs have separate budgets, so one large diff can't push out trees.
- **Trees on screen count toward the budget but are never evicted.** If they alone exceed it, nothing else is kept and warming stops.
- One request at a time, for a tree part of at most 32 KB or for one file.

### 5.2 What an entry costs
A folder is kept as one text of its names; paths are put together only for the rows on screen. Measured for 20,000 entries,
ten copies each in its own process: **0.6 MB**, 31 bytes an entry, against 4.1 MB, 217 bytes an entry, for today's object with a
full path per entry.

JavaScript can't report the size of a value, so the cache counts it: two bytes a character plus a fixed amount per folder.
That is on the high side for plain names, so real use stays under the budget. A test compares the count with the real heap.
Which folders are open is kept with the tree, so both outlive the panel.

### 5.3 What leaves, and when

| Event | What goes |
|---|---|
| Budget full | The least recently used one that isn't on screen, until it fits |
| Session closed | Its diffs, and its tree unless another listed session has that folder |
| Access removed | Everything from that session or machine, at once |
| Off screen for 10 minutes | Its diffs |
| Off screen for 1 hour | Its tree |
| Window closed or reloaded | Everything |

"Used" means shown or clicked. Warming and background updates don't count, or they would keep old things alive.

### 5.4 Keeping it right

| Situation | What happens |
|---|---|
| On screen, something is added, removed or renamed | The engine names the changed folders, and only those are read again, 250 ms after the last change and at the latest after 700 ms, so an agent that never pauses can't hold them back |
| More than 200 folders changed, or the watch lost track | The tree is read again once, after 2 quiet seconds, or after 10 seconds if it never gets quiet |
| A file's content changes | The tree stays. A warm diff of that file is dropped |
| Off screen | Nothing. It is marked old |
| Back on screen | Shown at once, then read again in the background |
| A folder is expanded | Read again as well, in case a change was missed |

No new watch is needed: the engine already watches sessions on screen. Its `fsChanged` message names only the project today; it
gains the changed folders. A changed `.gitignore` counts as losing track, since it decides how everything below it is drawn. What a
person has on screen is read again also while they wait for something else: it did so before there was any warming.

### 5.5 Library
**`lru-cache`** does the counting and eviction: a byte budget (`maxSize`), a size function, an expiry time, and a callback on
removal. It has no dependencies, its browser build is 5.6 KB compressed, and it is already installed through other packages.
Checked by running 11.6.6: it evicts by size in order of use, and refuses an item larger than the whole budget.

It can't protect an entry, so what is on screen is held outside it and its size is taken off the budget. Data libraries such as
TanStack Query were not chosen: they expire by time, not by size. Conduit's own `evictOldest` counts entries, not bytes. The
other small caches in the client stay as they are.

## 6. Scope slicing

- **Slice 1:** measure; the cache with its budgets (§5); re-reading a folder on every expand. Useful without any warming.
- **Slice 2:** warm the whole tree, and keep it current by changed folder.
- **Slice 3:** recent diffs.
- **Later, if the numbers ask for it:** line counts with the first Changes list.
- **Out of scope:** everything in §1's non-goals.

## 7. Acceptance criteria

On a 50 ms connection, in a session that has been open for 3 seconds:

- When the person opens Files, the first rows shall show within 100 ms, with no loading state.
- When the person expands any folder within the budget, at any depth, its contents shall show within 100 ms.
- In a project of 6,000 entries, the whole tree shall be warm within 1 second after the terminal's first output.
- When the person opens one of the 5 newest changed files within the size limit, its diff shall show within 150 ms.
- The time from click to the terminal's first output shall not grow by more than 50 ms at the 95th percentile, also when the session before it was still being warmed.
- If the session leaves the screen, then no further warming request shall be sent for it.
- If a warming request fails, then the person shall see nothing, and a click shall load as it does today.
- When a person expands a warm folder that changed since, the change shall show without a refresh.
- While a session is on screen, a new file shall be in its warm tree within 1 second, also in a folder that isn't expanded.
- The cache's count shall never exceed its budget except by what is on screen, and never be below the measured heap size.
- When a tree is evicted while its session is open off screen, coming back shall load it again as on first opening.
- While nobody opens anything and no file changes, warming shall send nothing.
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
`remote-workbench.e2e`; the 100-session run is a unit test of the queue and
of both stores, because a window doesn't show what they hold.

## 8. Assumptions

- "Connected" means the session is on screen in the Editor, to view or to control. Selecting it in the Dashboard isn't enough.
- "Recent" means changed in Git and newest on disk. Git already lists those, so nothing needs to scan the project.
- Local sessions use the same path. Their gain is small, but one behavior is simpler to keep right.
- The numbers in §5 are starting points from the measurement in §2.5. Slice 1 may change them, and records why.

## 9. Decisions

Decided by the owner on 2026-12-26: the shape of the whole tree is warmed, not one level. File contents may load on click.
The cache is limited by memory, not by a number of entries.

### Needed

None that change the build. Pre-warming covers sessions on screen only; say so if hovering or the Dashboard should count.
