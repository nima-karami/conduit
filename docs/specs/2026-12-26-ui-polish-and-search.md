---

> The [approved Settings plan](../plans/2026-12-29-settings.plan.md#decided-on-2027-01-01) sets the current page layout, settings and motion behavior. The corresponding tables below record the earlier design.
status: proposed
date: 2026-12-26
---

# Feature Spec: UI polish and search

**Tier:** FULL   **Feature type:** UI, with engine work for search and messages
**Request (CON-188):** one session finishes the look and feel of the whole app. The owner approves every drawing in one go, then
it is built as one pull request.

This is the design inventory: what each piece is today, what changes, its states, and the engine work it needs. The drawings go
on the canvas "Conduit UI and Themes", page "UI polish", in the order of sections 3 to 8. Phone sizes and the signed-out
Library folders page are described here but not drawn. No product code before approval.

Facts about today come from reading the code of this branch on 2026-12-26; nothing was run. **ASSUMED** marks what needs a
check in the running app. Paths start at `packages/client/` unless they start with `apps/`, `packages/` or `docs/`.

## 1. Problem

- The same control looks and sits differently from panel to panel, and waiting has 23 different looks.
- Settings has ten tabs, two of them raw JSON files, and one setting that can only be changed from another machine.
- A new person sees an empty app and no way in.
- Messages can't be marked read together, and nothing in the bell can be set aside.
- Search knows the files of the open agent only. Text in files is searched in another place, and terminal text nowhere.

**Success:** a person finds any agent, file, line or terminal output from one bar without the mouse; one press leaves only what
still needs them; a quick load never flashes; every setting has one place.

**Not goals:** new themes; other pages of the canvas; roles and permissions as a product (they move, their content stays);
searching a whole disk; searching Library content or message text; a replacement for a message or search history.

## 2. Rules for every piece

- Drawn on captures of the real app and compared with it control by control. Nothing is dropped unless listed here as removed.
- What opens pours from its button and keeps the colour of the surface it came from. One soft accent tint marks what is
  selected, with no outline. Keyboard focus keeps its own visible ring.
- Icons with a tooltip and an accessible name; words for names, content and consequences that can't be undone.
- Motion follows `motion/allowed.ts`: full, reduced (no travel, no loops), off (still). Under 600 px panels don't move.
- Strings live in the strings files, with plurals and local dates. Layouts hold text 30% longer.

## 3. Shared parts, header controls, and the side panel

**Today**
- Header: `shell/dashboard-header.tsx` has search, filter, sort, group, add and more. Sidebar, panels and dashboard each
  arrange theirs. Boards exist: Components, Header controls, and Files, Changes, Review.
- Side: Files (`files/folder-section.tsx`), Changes (`source-control/changes-view.tsx`), Review (`review/review-view.tsx`),
  Messages, switched by a rail (`shell/panel-toggles.tsx`).

**Changes**
- **Header controls, version D:** what is used often stays; the rest folds into "…", which is always last on the right.
  Controls of a row show on hover and on keyboard focus. Funnel for filter, up and down arrows for sort. Several filters share
  one panel, and a filter in use tints the funnel.
- **Side, version A:** Files and Changes stay two panels with the same header and the same columns. Staged and Not staged stay
  groups. Review marks sit in the file rows while a review is open.
- The other versions stay on their own canvas pages. The owner has not chosen yet; D and A are recommendations.

**States:** below 250 px of panel width the header folds into "…"; on touch there is no hover, so each row shows "…";
an offline machine gets one line at the top, dims what was last read and hides what would write.

## 4. Loading

**Today:** 111 waiting places in 23 looks. The useful facts:

| Fact | Where |
|---|---|
| Shared grey lines wait 120 ms, then the content uncovers | `motion/loading.tsx`, `motion/loading.css:20` |
| Sidebar, folder browser, plan, HTML preview and Mermaid draw their own lines, some with no delay | `sessions/sidebar.tsx:1415`, `folder-browser/folder-browser.tsx:389`, `plans/plan-view.tsx:495`, `html/html-viewer.tsx:824`, `diagrams/mermaid-diagram.tsx:172` |
| Two spinners; the one in dialogs waits 600 ms and keeps turning with Reduce motion on | `components/spinner.tsx`, `components/loading-dialog.css:24` |
| The Desktop window and the web page are blank until the code and fonts are in | `apps/desktop/main/main.ts:509`, `apps/web/index.html:11` |
| A terminal on first launch says "Reconnecting — input paused", as the state starts as `connecting` | `app.tsx:872`, `terminal/terminal-link.ts:35` |
| Text as a loader: "Loading history…", "Loading diff…", "Searching…" and more | `source-control/`, `review/`, `search/` |

**Changes: one material, three sizes.** Everything that waits is under slow, dark water. Nothing thin, fast or bright.

| Size | Used for | What shows |
|---|---|---|
| Page | app start, a page, a dialog, a terminal that connects, a preview | the real logo, whose own pixels bend and swing back; it is never swapped for another shape |
| Content | lists, files, diffs, history, messages | a rough skeleton of its kind, never of the content itself; how it moves depends on the ending, below |
| Inline | a button at work, a menu row, "Resolving…" | a drop in the place of the control's icon; the label stays |

**Timing, the same everywhere**
1. For the first 150 ms nothing new is drawn. What was there stays. Most loads end here.
2. Then the look fades in. It never blocks: the content can be used from the moment it is there.
3. A look that was seen gives way to the content. One that wasn't seen leaves no trace. Two endings are drawn and the owner chooses:
   - **Still water (chosen by the owner):** the skeleton lies under slow water that bends it, with soft light passing over. When the content is
     there, the bars melt into plain dark water (320 ms). Only then the content surfaces, bent and soft, and sharpens as the
     water comes to rest. 1.1 s, readable after about 0.6 s.
   - **Bubble (not chosen, don't build it):** a plain skeleton whose bars breathe in brightness over 2 s, no water. Then the content grows over it as a drop,
     from the middle or from the click, with the springs of `motion/body.ts`.
4. After 10 s one line says what it waits for, with Cancel or Try again where the place has one.

**What a skeleton knows:** the kind of content, the size of the panel and one usual row height per kind. Bar lengths come from a
fixed list. The content may be shorter, longer or laid out differently, so bars and content are never seen over each other.
Kinds: code, review, rows, history, changes, folders, text, picture, page, settings.

**App start** is the exception to step 1: the logo is there from the first frame, still, and starts to move after 150 ms, with
"Control your agents from anywhere" under it. When loading ends, one thing leads to the
next. In ms after loading ends:

| | Starts | Calm |
|---|---|---|
| The logo finishes its swing, the tagline dissolves | 0 | 170 |
| The logo glides to its place on a gentle arc | 225 | 580 |
| The app bar spreads from where it lands | 585 | 1050 |
| The left panel grows down out of the bar | 705 | 1130 |
| The middle panel grows out of the left one | 925 | 1400 |
| The right panel grows out of the middle one | 1160 | 1585 |
| The bottom bar | 1270 | 1620 |

The text of a panel surfaces when the panel is almost calm, row after row, 20 to 25 ms apart. All is still after 1.7 s.
Easing: the goal of each spring moves from a standstill and spends the
longer half slowing down, and the spring follows it (stiffness 610, damping ratio 0.9). No body overshoots.
The entrance never delays a person: clicks and typing work as soon as the app can take them, also while it plays. It plays only
when the app really starts, not on a reload or a reconnect.
Progress that is known (an update) is a level of the same water and keeps its percentage.

**Technique**
- Waiting under water: one 2D canvas per place at a third of its size, drawn on the CPU 30 times a second. No WebGL context. Bubble waits in plain CSS.
- Arriving: an SVG filter (`feDisplacementMap`, then a blur) on the real DOM content. It is taken off at rest, so text is sharp
  and can be selected. Chrome moves whole pixels only, so the content is bent twice, half a pixel apart, and averaged.
- App start: the panels are drawn by one WebGL2 shader for the length of the entrance. Without WebGL2 it fades.
- The springs step at most 1/240 s. With larger steps the outline breaks into spikes on a slow computer.

Measured with the prototype in headless Chrome on a 745 × 808 panel, on a busy 12-core machine (GTX 1080, and SwiftShader as
"no graphics card"):

| | Drawing one waiting frame | Arrival, mean / p95 per frame |
|---|---|---|
| Still water, graphics card | 2.4 to 2.7 ms | 3.5 / 8 ms |
| Still water, no graphics card | 1.9 ms | 7.8 / 21 ms |
| Bubble, graphics card | none | 5.5 / 16 ms |
| Bubble, no graphics card | none | 11 / 26 ms |

So without a graphics card the arrival is a 200 ms fade, as `motionAllowed()` already decides for other motion. ASSUMED: Safari
and Firefox, for the browser version, can run the filter; where not, they get the fade.

**Removed:** the two spinners, the five private line styles, the "Loading…" texts (kept as names for screen readers), and the
unreachable "Loading…" state (`files/folder-section.tsx:1014`).
**Kept:** old content with "Updating" while a refresh runs; the "Closing…" scrim; Stop in place of Reload in a web tab.

**Edge cases:** ten panes loading together share one clock, so they move as one; reduced motion shows a still, blurred skeleton that
fades in 200 ms, and motion off shows it without the fade; a load that fails turns into the error of that place, never an
endless look; content that arrives in parts replaces its own lines only; where the size is known
before the content (an image, a PDF page), the skeleton has it.

## 5. Settings

**Today** (`settings/settings-page.tsx`): ten tabs and five more inside MCP; 34 plain settings, 43 shortcuts, a role editor with
33 tools. The machine picker stands above all tabs and changes four. General for this computer and for another machine are two
separate pages that differ. There is no search.

**New structure.** Full screen under the profile picture. Each page belongs to one of three groups, so it is clear what a
change touches. The machine picker is the heading of the third group.

| Group | Page | Holds |
|---|---|---|
| You | Account | sign-in ways, devices, sign out, delete |
| You | Network | name, owner, hand over, leave or delete |
| This app | General | sessions, notifications, opening files from the system |
| This app | Look | colour, fonts, sizes, density, file icons, motion |
| This app | Editor | wrap, minimap, change markers, auto save, HTML files, code surface |
| This app | Shortcuts | 43 actions |
| This app | About | version, updates, release notes, logs, reset |
| Machine ▾ | Machine | name, default terminal, restore, scrollback, working directory |
| Machine ▾ | Agents | launchers, set-up of each agent program, `agents.json` |
| Machine ▾ | Usage limits | what to do after a limit, `limit-rules.json` |
| Machine ▾ | Permissions | messaging on or off, roles, agents, grants, activity |
| Machine ▾ | Library folders | only while signed out |

A search field on top finds a setting by its name, its description or its old name, and goes to it. It is also reachable from the
main search with `>`. On the phone the groups are a list, then one page at a time, as today.

**Every setting.** Keep means the same setting in its new place.

| Setting today | Verdict | New place and why |
|---|---|---|
| Default terminal; Restore sessions; Relaunch unfinished sessions; Track live working directory | Keep | Machine. They are stored on the machine; the local page hid that |
| Save terminal scrollback | Keep, show for every machine | Machine. Today only another device can change it (`:1023`) |
| Machine name | Merge, show for every machine | Machine. Today two names: this field writes `networkSelfName`, Rename on the Machines page writes the machine's own `name` (`apps/engine/network/session/machine-settings.ts:91`). One stays: `name`, filled once from `networkSelfName` where it is empty |
| Start with the computer; Remote access | Keep, show here too | Machine, same control as the Machines page (`dashboard/machines/machine-settings.tsx`). Remote access can be turned off from another device but on only at the machine itself, as today |
| Auto-switch to new session; Confirm before closing; Ask how to open files from the system; Open from the file manager | Keep | General |
| System notifications; Show in menu bar | Keep | General, under Notifications |
| Resume after a usage limit | Move | Usage limits. Today under Notifications here and Usage limits remotely |
| Changes view | Remove from Settings | The Changes filter sets the same thing |
| Suggest set-up when an agent can't connect | Merge | Agents, one place; today two |
| Agent set-up, set-up for a project | Move | Agents. It sets up programs; it isn't about messages |
| Messaging on or off; Roles; Agents; Grants; Activity | Keep | Permissions. The inner tab "Settings" goes; its toggle heads the page |
| Launchers; `agents.json`; `limit-rules.json` | Keep | Files fold under "Edit as file", closed at first |
| Colour; Interface font; Monospace font; Interface size; Density; File icons; Animations; Reduce motion | Keep | Look. "Reset to theme" becomes "Reset", as there is one theme |
| Editor size; Terminal size | Add | Look. Today keys only, and the terminal on a Mac only (`terminal/terminal-pane.tsx:1789`) |
| Word wrap; Minimap; Change markers; Auto save and its delay; HTML files open as | Keep | Editor. The delay shows only with "After delay" |
| Code surface; Code opacity | Keep | Editor, named "Code and terminal background", as they colour both |
| Session cards | Remove | A preview with no control |
| Enable logging; Log level | Merge | About: one choice, Off to Trace. Off is already a level |
| Reveal logs; Copy diagnostics; Recent log | Merge | About, one Logs group |
| Reset layout; Reset all | Keep | About. The text says what stays: agents, roles and machine files |
| Workspace Trust | Add | Machine. Today only in the command palette (`app.tsx:6535`) |
| Open Library | Remove from Settings | A button that only leaves Settings; Library is on the Dashboard |
| Side by side; Ignore whitespace; Show hidden folders; Library Sync; auto-resume and paused notices of one agent; view and layout choices | Stay where they are | In the diff, Review, folder browser, Library, agent menu and panels: they are changed while looking at the thing |
| Runtime versions | Keep | About, with Copy diagnostics |
| Shortcuts | Keep | Plus a filter and Reset all; Alt+Z and the zoom keys join the list |

Stored keys nothing reads are deleted: `cardTitle`, `cardSubtitle`, `cardDetail`, `sessionSort`, `sessionGroupByProject`,
`collapsedProjects`. `networkBindHost` and `networkPort` stay while released Desktops send them. The palette's theme commands,
which never show with one theme, go too. The four hidden tuning values of auto-resume and the old
`mcpToolPolicy` and `mcpToolPolicyByCli` values stay without a control.

**States and edge cases:** a machine that is offline shows its last values dimmed, not editable; an old one says "Update Conduit
on X to manage it here." with Open; a change made elsewhere at the same time keeps today's "Apply mine" and "Use theirs"; signed
out, You holds Sign in only; the browser with no machine shows no Machine group; a search with no match shows one line; old links
to a tab (`mcp`, `appearance`, `limits`, `library`) open its new page.

## 6. First run

**Today** there is none. The centre shows "Start an agent" (`components/empty-state.tsx:52`), the sidebar "No agents yet", the
Dashboard "Add your first machine". Sign-in (`sign-in/desktop-sign-in.tsx`, `pages/sign-in.tsx`) and Add machine
(`dashboard/machines/add-machine.tsx`) work and are reused. `docs/UX.md` says there is no onboarding (owner, 2026-11-14); this
request is newer, so UX.md changes with the build.

**Changes:** one page in the centre, with the real app around it. Three steps, one open at a time; done ones fold to a check mark.

| Step | Desktop | Browser |
|---|---|---|
| 1. Sign in | opens the browser, waits, takes the code; Skip | already done |
| 2. Your machines | this machine is ticked once signed in (ASSUMED: sign-in connects it); add another | the one install command for the chosen system; waits for the machine |
| 3. First agent | programs found here, a folder, Start; what is missing shows Set up | the same, on the machine just added |

Then the page pours into the terminal of the new agent. The three places worth knowing (search, bell, side panel) each glow once
when first needed. There is no tour.

**Who sees it:** a Desktop or an account with no session ever, no other machine and no "seen" mark. An update never shows it to
someone who already uses Conduit. Skip, or the first agent, sets the mark, on this device while signed out and on the account once signed
in. "Set up Conduit" in the search bar opens it again.

**Edge cases:** closed halfway: it opens at the first step not done; sign-in refused or expired: the line in the step, Try again;
offline: step 1 can be skipped and step 3 works; no agent program found: a plain shell can start and the install page of each
program is linked; an invited person sees the invite first, then step 3 with what is shared with them; the machine never
arrives: the command stays, with Copy and what to check, after 60 s; two windows: the second follows the first.

## 7. Messages, chats and notifications

**Before this change**
- The bell counts questions, access requests, Library approvals, messages and agents that are blocked, stuck or rang
  (`attention/needs-you.tsx:138`). Agents that finished aren't in it (`packages/workspace/attention.ts:177`). Nothing can be
  marked read or dismissed. An agent leaves when its terminal is seen, unless it is stuck.
- A question sent as a message is open only while that message is unread. Marking it read closes the question
  (`apps/engine/conduit-mcp/requests/request-sources.ts:111`), so a plain "mark all" would lose questions.
- Messages: a thread is read by opening it, or by right-click (`messages/messages-pane.tsx:506`), which loads it first. There is
  no "mark all". The list holds at most 500 threads, so the client can't do it alone.
- Toasts go after 5 s and leave no trace (`overlays/toast-store.ts`).

**One model for every list.** Each item is one of two kinds:

| Kind | Items | Goes away by |
|---|---|---|
| **Needs me** | questions, permission and access requests, Library approvals, an agent that is blocked or stuck, a paused thread, an unread urgent message | an answer, its own Skip or Decline, opening it (a stuck agent: when it goes on) |
| **News** | an agent that finished and wasn't seen, one that rang its bell, a message to me, an unread message an agent was told about twice, a notice that wasn't sent, a failed action | seeing it, Mark read, or Mark all read |

- The bell shows Needs me first, News below. History is a toggle in its header that adds what was read or answered. Its
  number counts Needs me; News alone gives a dot without a number.
- History uses the read conversations and ended requests the machine still lists. A seen finish is shown while the
  machine still reports that run. History opens with the current Needs me and News rows still in place.
- **Mark all read** is a check icon in the header of the bell and of Messages. It clears News only, so what is left is exactly
  what still needs me. Undo shows for 5 s. The rows go at once and the change is sent when the 5 s are over or the window
  closes, so Undo needs no way back in the message log. If Conduit stops before that, the items are simply still there.
- Each row has the same menu everywhere: Open, Mark read, Snooze 10 minutes, Mute this thread or agent. On hover the
  check shows in the row. Needs me rows offer no Mark read.
- Failed actions that showed as a toast stay in News until read. Toasts that only confirm something leave no trace, as today.
- The filter of Messages has Unread, Urgent and This agent, each with its number.
- Messages gets its header controls on top (New, filter, mark all, "…") in place of the bar at the bottom.

**Data**

| Data | Produced by | Read by | Change |
|---|---|---|---|
| `mcp:markAllRead {upTo, sessionId?}` | bell, Messages | `apps/engine/conduit-mcp/host.ts` next to `mcp:markRead` | new. The engine leaves out open questions and urgent messages, and answers with the ids it changed. `upTo` is the newest message the window showed |
| `attention:seen {episodes}` | bell, row menu | `apps/engine/attention/index.ts` | new. Each finish or ring gets a number; only those numbers are cleared. Blocked and stuck are refused |
| `mcp:dismissItems {itemIds}` | bell, row menu | `apps/engine/conduit-mcp/attention-items.ts` | new. Clears a notice that wasn't sent and a message an agent didn't read; both stay as they are for the agent. Other reasons are refused |
| finished and not seen | engine, and the directory for other machines | bell | new in the bell. The directory sends only "needs you" today (`packages/workspace/network/agent-alerts.ts:59`) |
| snooze and mute | row menu | every window and device of the person | today in one window's memory (`sessions/use-snooze.ts`); moves to the engine |
| `trayCounts` (`packages/workspace/tray/tray-counts.ts`) | engine | tray, Dock, bell | must split Needs me and News the same way, or the numbers disagree |

**Edge cases:** a message that arrives while Mark all read runs is newer than `upTo` and stays unread; an offline machine keeps
its items, dimmed, and the mark is sent when it is back; several machines: each answers for itself, and a failure leaves only its
own items; a question answered elsewhere leaves with "Answered"; more than 99 shows 99+; only the owner of a machine
marks, snoozes and mutes, as marks are one state per machine (`mcp:markRead` needs `machine.settings`). A guest sees no such
control and the engine refuses it.

## 8. Search

**Today**

| What | Where it is searched | Limit |
|---|---|---|
| Agents, commands (`>`), files by name | top bar, `navigation/command-palette.tsx`, Ctrl+P and Ctrl+Shift+P | files of the open agent's folders only (`app.tsx:3868`) |
| Text in files | Files panel, `search/search-pane.tsx`, Ctrl+Shift+F | one agent's folders; 200 matches a file, 2,000 in all, 2 s; one reply at the end |
| Text in a terminal | find bar, `terminal/term-search-bar.tsx` | the open terminal only |

### 8.1 The bar

It stays where it is and still says where I am. Ctrl+P or a click opens it. With nothing typed it lists the kinds,
  each with its sign at the right like a shortcut in a menu, then Recent. Choosing a row and typing its sign do the same, so
  the signs teach themselves without a helper text.

| Sign | Finds | Example |
|---|---|---|
| none | agents, file names, commands, best first | `checkout` |
| `@` | agents | `@payment` |
| `/` | files by name | `/app.tsx` |
| `#` | text in files | `#retryLimit` |
| `$` | text in terminals | `$ECONNREFUSED` |
| `>` | commands and settings | `>word wrap` |
| `~` before any of them | only this machine | `~/app.tsx`, `~@`, `~$error` |

- A sign counts only as the first character (`~` first, then one other). It turns into a chip; Backspace on an empty field
  takes the chip away. A backslash first searches for the sign itself.
- **This machine** is the machine of the open agent; without one, the machine Conduit runs on. The chip shows its name and can be
  switched to another. In a browser with no agent open, `~` asks which machine.
- `/` and `#` look in the folders of the open agent. With `~` they look in the folders of every agent on that machine that I may
  read. They never look at the rest of the disk.
- Match case, whole word and regular expression sit in the field for `#`, and case for `$`. Alt+C, Alt+W and Alt+R switch them. Include and exclude stay in the
  Files panel; "Open in Files" takes the search there. Ctrl+Shift+F keeps opening that panel.
- Results are grouped by kind, then by machine if there is more than one. A line of text shows its match in the middle, with the
  file or the agent's name. Tab goes to the next group.
- **Opening** a file goes to the line. Opening a terminal match shows the agent with its find bar open on the same words, at the
  same line. Of several equal lines it is the one that was chosen. The pane may hold less than the engine (2,000 lines on a Desktop,
  `packages/workspace/contracts/terminal-link.ts:9`). If the line isn't there, the find bar opens on
  the words and says "Line not found".

### 8.2 Engine

Both file searches need a session and one of its folders (`apps/engine/workbench/search/window-search.ts:365`), and answer once.
New is one call, `find` (`packages/workspace/contracts/find.ts`), that runs over many places. The window starts a search and asks for
each next part, so a slow connection never gets results nobody wants. Why it is a call: `docs/plans/2026-12-28-search.plan.md`.

| Work | How |
|---|---|
| **Permission** | the engine lists the sessions the asker may use, for each search: `files.read` for files and text, `view` for terminals. It asks again for every hit as a part is made, as access can end meanwhile. It never answers for the others; `skipped` counts only places the asker may read but that failed. A new shape in `packages/workspace/contracts/host-rules.ts`, so it gets a security review |
| **Files and text on a machine** | the folders of those sessions, each folder once. A file found through two folders shows once. (A folder inside another can't be left out: the outer one may ignore it in git.) At most two folders at a time |
| **Order** | the matching and score of the palette (`fuzzyScore`) move to shared code, so the engine sends the best names first and the client merges by `score`. Text and terminal hits come in the order found |
| **Terminal text** | new. The engine keeps the last 256 KiB of raw output of each session (`apps/engine/sessions/scrollback-persistence.ts:39`). A search covers what the asker is shown of it: all of it, or from elsewhere the current launch of a running agent (the plan, "Access"). The saved file records that launch in `launchGeneration`; after going back to a version without it, earlier text of a running agent isn't searched from elsewhere until the agent is started again (not run with a real older version). A worker replays that into `@xterm/headless` at the recorded sizes and reads the lines, joining wrapped ones. The lines are cached per session until new output comes. Nothing is written to disk |
| **Limits** | 200 hits a place, 1,000 in all, 3 s; terminals newest first, each at most 100,000 lines and 4,000,000 cells, and 2 s of the worker; one that takes longer counts as skipped until its output changes or a minute has passed, twice as long each time it fails again, at most 15 minutes. File names are matched against the first 256 characters of the words. Every folder is gone through for file names, and the best 1,000 are kept. A new request of the same window stops the last one. A regular expression over a machine is one job in the worker pool, over all folders, with its own 3 s; as one job per folder it would wait out the pool's 2.5 s deadline (`packages/workspace/workbench/content-search-runner.ts:35`). The pool has three workers. All who search from elsewhere share two of them, one each, so the person at this computer never waits for them |
| **Several machines** | the client asks each machine and merges the parts. Machines don't ask each other |
| **Old machines** | a machine says in its `state` that it has `finds`; the client gives up after 5 s without an answer. One without `find` is named as "Update Conduit on X to search it". "Open in Files" still searches there, for the open agent |

**What terminal search can't find:** output older than the 256 KiB; what I cleared from a terminal, which others still
find; from elsewhere, what earlier launches of a running agent wrote; and in a full-screen program, only the screen as it is
now. A session that ended is searched only if "Save terminal scrollback" is on, as
opening it shows no history otherwise. Terminal text can hold secrets: terms and hits are never
logged, and never pass a machine or person without `view`.

**Measured:** see the plan.

### 8.3 States

| State | What shows |
|---|---|
| Nothing typed | the kinds with their signs, Recent |
| Only a sign | `@` and `>` show the latest used, `/` the recent files; `#` and `$` nothing until two characters |
| Waiting | old results stay for 150 ms, then a skeleton under water, per group |
| Partly there | results as they come; the selected row stays selected and doesn't move. Only a row the person chose is held so: until then the first row is the selected one, whichever that is by now |
| No match | one line, and the same words with another kind or without `~` as rows |
| Limit reached | the last row says how many are shown, and opens the search in Files for `#` |
| Machine offline | its name with the offline icon at the end of the list; no error |
| Not a valid expression | the field says so; the old results stay |
| No agent open | `/` and `#` without `~` offer `~` |

## 9. Keyboard, touch and screen readers

| Part | Pointer | Keyboard | Touch | Role |
|---|---|---|---|---|
| Search bar | click; rows | Ctrl+P, arrows, Tab for groups, Enter opens, Ctrl+Enter opens behind, Esc clears then closes | full-screen sheet | `combobox` with `listbox`, `aria-activedescendant`; today rows have no roles |
| Bell and Messages rows | click opens, hover shows the check | j, k, o as today; e marks read; Shift+E marks all | "…" in the row | `list` with buttons; "8 marked read" is announced |
| Header controls | click, hover for rows | arrows inside the group, Enter, Esc closes and gives focus back | 44 px targets | `toolbar`, `menu`; a filter in use says how many |
| Settings | click | Ctrl+comma, `/` goes to its search, arrows in the list | list, then page | `navigation`, headings per group |
| First run | click | Tab, Enter; focus moves to the step that opens | same page, one column | a list of steps with `aria-current="step"` |
| Loading | none | focus stays where it was | none | `aria-busy`, one name for each place, announced only after 1 s |

Colour is never the only sign: a dot, a number or an icon goes with it. Text has a contrast of at least 4.5:1 on the panels.
Right-to-left layout isn't offered today and isn't added. New colours come from the existing accent, surface and border tokens;
the liquid takes the accent.

## 10. Slices for the build

1. Parts and header controls, then the side panel on them.
2. Loading, as it touches every place and the later pieces use it.
3. Settings: structure first, then moved, merged and added settings.
4. Search: the bar with signs over what is searched today; then `find` on a machine; then terminal text.
5. Messages: engine marks, then the bell and Messages.
6. First run, which uses all of the above.

**Could follow later:** search in messages and the Library, saved searches, a longer terminal history, news by mail.

## 11. Acceptance criteria

**Shared and side**
- Every header has the order of version D, with "…" last. Every control of the control-by-control list exists or is listed as removed.
- With a real mouse and a real keyboard, each menu opens visible, inside the window, at its button.

**Loading**
- WHEN content is ready within 150 ms, THE app SHALL draw no loading look.
- WHILE Reduce motion is on, THE look SHALL NOT travel or loop.
- WHEN the first window opens, THE Conduit mark SHALL be in the first painted frame.
- WHILE the start entrance plays, THE app SHALL take clicks and typing as soon as it can handle them.
- WHEN the page reloads or a connection comes back, THE app SHALL NOT play the start entrance.
- WHEN Conduit starts, a terminal SHALL NOT say "Reconnecting" before it was connected once.
- A search of the code finds one loading component family and no `Spinner`.

**Settings**
- Each setting of the table in section 5 is in the one place named there; a settings file written by the last release loads with the same values.
- WHEN a person types "scrollback" in the Settings search, THE row "Save terminal scrollback" SHALL be found and get the focus.

**First run**
- GIVEN a profile with sessions from the last release, WHEN Conduit is updated, THEN the first run does not show.
- GIVEN a new profile, WHEN Skip is pressed and Conduit restarts, THEN the first run does not show.
- GIVEN no network, WHEN step 1 is skipped, THEN an agent can be started on this machine.

**Messages**
- GIVEN 600 threads of unread news, one question sent as a message, one from a tool and one urgent message, WHEN Mark all read is
  pressed and 5 s pass, THEN those three are still open and unread, the bell shows 3, and no other thread is unread.
- GIVEN Undo within 5 s, THEN every row is back and nothing was sent.
- GIVEN an agent that blocks during the press, THEN it is in the bell afterwards.
- GIVEN a guest on a shared agent, THEN `mcp:markAllRead`, `mcp:dismissItems` and `attention:seen` are refused.
- GIVEN a message that arrives after the press, THEN it is unread.
- The bell, tray and Dock show the same number for the same state.

**Search**
- GIVEN agents A and B on one machine with different folders, WHEN A is open and `~/` and a file name of B are typed, THEN the file is found and opens.
- GIVEN text printed by an agent that isn't open, WHEN `$` and that text are typed, THEN the agent is found, and Enter shows it with the match selected.
- GIVEN a match older than the pane's history, WHEN it is opened, THEN the find bar says it isn't there and nothing else is selected.
- GIVEN access to agent B that is taken away during a search, THEN no later part holds a hit of B.
- GIVEN a person who may not see agent B, WHEN they search the machine for text in B's terminal or files, THEN no hit, count or name of B is sent.
- WHILE a search of 30 terminals runs, THE typing delay in an open terminal SHALL stay within 10% of its value without a search.
- WHEN a new term is typed, THE engine SHALL stop the search before it.

## 12. Decisions Needed

Each is drawn as recommended, with the alternative named on the board. None stops the design.

- [high] Header controls — default: version D. Others: A, B, C on the page "Header controls".
- [high] Side panel — default: A, two panels. Others: B, one tree; C, Changes as the contents list of the review.
- Decided by the owner on 2026-12-26: loaded content arrives as "Still water", not as "Bubble".
- Decided by the owner on 2026-12-26: the start entrance takes 1.7 s ("Brisk"), not 2.5 s.
- [high] The bell's number counts only what needs me — default: yes; news is a dot. Today messages count too.
- [normal] Agents that finished come back into the bell, as News — default: yes. They were taken out of the count on purpose; as a
  dot they don't add to it.
- [high] Terminal search covers every agent I may view — default: yes. Other: only my own agents.
- [normal] Signs `@ / # $ >` and `~` for this machine — default: these. Other: words such as `in:terminal`.
- [normal] First run asks for sign-in first, with Skip — default: yes. Other: first agent first, sign-in later.
- [normal] Usage limits as its own page — default: yes. Other: a part of Agents.
- [normal] "Changes view" and "Open Library" leave Settings — default: yes, as each has its place elsewhere.
